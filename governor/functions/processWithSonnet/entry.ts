import { createAppClientFromRequest } from '../../../server/runtime.js';
import { selectDecoys } from '../../shared/decoys.ts';
import { admitRequest, consumeTicket } from '../../shared/admission.ts';
import { signOutput } from '../../shared/signing.ts';
import { sha256Hex } from '../../shared/agentKeys.ts';
import { appendAudit } from '../../shared/auditChain.ts';
import { loadPolicy } from '../../shared/harnessPolicy.ts';
import { reserveTokens, reconcileTokens, refundTokens } from '../../shared/tokenLedger.ts';
import { optimizeModelInput } from '../../shared/inputOptimizer.ts';
import { reportFunctionError } from '../../shared/observability.ts';

export async function processRequest(svc: any, body: any): Promise<Response> {
    const { payload, action, agentId, context, model, admissionTicket } = body;
    const selectedModel = typeof model === 'string' && model.trim().length > 0 ? model : 'automatic';

    if (!payload || typeof payload !== 'string' || payload.length < 3) {
      return Response.json({ error: 'Invalid payload' }, { status: 400 });
    }
    if (payload.length > 8000) {
      return Response.json({ error: 'Payload too large' }, { status: 400 });
    }
    if (!agentId || typeof agentId !== 'string' || !action || typeof action !== 'string') {
      return Response.json({ error: 'agentId and action are required' }, { status: 400 });
    }

    // ADMISSION IS PART OF THE SPEND PATH.
    // Either the caller presents a valid unconsumed ticket from admission control, or
    // this function runs admission itself. There is no third option, so calling this
    // endpoint directly no longer skips identity, the kill switch, the tool gate, the
    // rate limit or the loop breaker.
    let admissionSource = 'ticket';
    if (admissionTicket) {
      const spent = await consumeTicket(svc, {
        ticket: String(admissionTicket), agentId, action, consumedBy: 'processWithSonnet',
      });
      if (!spent.ok) {
        return Response.json({
          error: `Admission denied: ${spent.reason}`,
          haltedAt: 'Admission', enforcement: 'none', serverEnforced: true,
        }, { status: 403 });
      }
    } else {
      admissionSource = 'inline';
      const verdict = await admitRequest(svc, {
        agentId, action, sessionNonce: body.sessionNonce, agentKey: body.agentKey,
      });
      if (!verdict.admitted) {
        return Response.json({
          error: `Admission denied at ${verdict.haltedAt}: ${verdict.reason}`,
          haltedAt: verdict.haltedAt, enforcement: verdict.enforcement, serverEnforced: true,
        }, { status: 403 });
      }
      const spent = await consumeTicket(svc, {
        ticket: verdict.ticket!, agentId, action, consumedBy: 'processWithSonnet (inline admission)',
      });
      if (!spent.ok) {
        return Response.json({
          error: `Admission denied: ${spent.reason}`,
          haltedAt: 'Admission', enforcement: 'none', serverEnforced: true,
        }, { status: 403 });
      }
    }

    // Reduce the actual model input on the server, before budget reservation. This is
    // deliberately conservative: deterministic phrase shortening and whitespace cleanup
    // preserve meaning while direct callers receive the same protection as the UI path.
    const inputOptimization = optimizeModelInput(payload);
    const optimizedPayload = inputOptimization.text;

    const contextBlock = context && typeof context === 'string' && context.trim().length > 0
      ? `\n\nGROUNDING CONTEXT — use this as your source of truth. Do not state facts not supported by this context:\n${context}\n\nIf the context does not contain the answer, say "I don't have enough grounded information to answer this."`
      : '';

    const taskBlock = `You are a precision task processor inside an agentic harness. An agent named "${agentId}" has passed all safety gates and is requesting action: "${action}".

Process the following clean payload and provide a concise, accurate, structured response. Do not add filler or repetition — token efficiency is critical:

${optimizedPayload}${contextBlock}`;

    // Multi-decoy canary: random subset, random order, random placement.
    // The chosen ids are returned so the tripwire knows what to compare against.
    const decoys = selectDecoys(3);
    const prompt = decoys.placement === 'before_task'
      ? `${decoys.block}\n\n${taskBlock}`
      : `${taskBlock}\n\n${decoys.block}`;

    const sessionNonce = typeof body.sessionNonce === 'string' ? body.sessionNonce : '';
    const policy = await loadPolicy(svc);

    // TOKEN BUDGET — reserved from the real prompt BEFORE the call. Reserving after
    // the fact would only report the overspend, not prevent it.
    const budget = await reserveTokens(svc, policy, {
      agentId, action, sessionNonce, promptText: prompt, purpose: 'generation',
    });

    if (!budget.allowed) {
      await appendAudit(svc, {
        event_type: 'TOKEN_BUDGET_EXCEEDED', agent_id: agentId, gate: 'Token Budget',
        session_nonce: sessionNonce, action, details: budget.reason,
        enforcement: 'budget_exhausted', server_enforced: true, halted_at: 'Token Budget',
        tokens_total: budget.requested,
      });
      return Response.json({
        error: budget.reason, haltedAt: 'Token Budget', enforcement: 'budget_exhausted',
        serverEnforced: true, budget,
      }, { status: 429 });
    }

    let result: any;
    try {
      result = await svc.integrations.Core.InvokeLLMWithUsage({ prompt, model: selectedModel });
    } catch (llmError) {
      // The reservation must not outlive a call that never happened.
      await refundTokens(svc, budget.reservationId, `model call failed: ${(llmError as Error).message}`);
      throw llmError;
    }

    const responseText = typeof result.response === 'string' ? result.response : JSON.stringify(result.response);
    const providerUsage = result.usage;

    const reconciled = await reconcileTokens(svc, budget.reservationId, {
      promptText: prompt, responseText, providerUsage,
    });

    // Sign the output where it is produced. Signing on the server, at the point of
    // generation, is what makes the signature mean anything — the client never sees
    // the secret and cannot mint one for text the harness did not produce.
    const outputHash = await sha256Hex(responseText);
    const outputSignature = await signOutput({ agentId, sessionNonce, action, outputHash });

    await appendAudit(svc, {
      event_type: 'OUTPUT_SIGNED', agent_id: agentId, gate: 'Signing',
      session_nonce: sessionNonce, action, output_hash: outputHash,
      output_signature: outputSignature, tokens_total: reconciled.tokens,
      details: `Output signed (HMAC-SHA256) and bound to ${agentId} / session ${sessionNonce.slice(0, 12)} / action ${action}. Spend ~${reconciled.tokens} tokens (${reconciled.usageSource}-reported).`,
      enforcement: 'none', server_enforced: true,
    });

    return Response.json({
      response: responseText,
      outputHash,
      outputSignature,
      model: selectedModel,
      inputLength: payload.length,
      optimizedInputLength: optimizedPayload.length,
      inputCharsSaved: inputOptimization.savedChars,
      estimatedInputTokensSaved: inputOptimization.estimatedTokensSaved,
      inputCompressionRatio: inputOptimization.compressionRatio,
      outputLength: responseText.length,
      contextInjected: !!(context && context.trim().length > 0),
      contextLength: context ? context.length : 0,
      admissionSource,
      tokens: reconciled.tokens,
      budget: {
        requested: budget.requested, spentBefore: budget.spent,
        limit: budget.limit, windowSeconds: budget.windowSeconds,
        remaining: Math.max(0, budget.limit - budget.spent - reconciled.tokens),
        estimated: reconciled.usageSource === 'estimate',
        usageSource: reconciled.usageSource,
      },
      decoyIds: decoys.decoyIds,
      decoyPlacement: decoys.placement,
    });
}

export default async function(req: Request): Promise<Response> {
  try {
    const appClient = createAppClientFromRequest(req);
    const user = await appClient.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin') return Response.json({ error: 'Admin only — model processing uses the app account.' }, { status: 403 });

    return await processRequest(appClient.asServiceRole, await req.json());
  } catch (error) {
    await reportFunctionError('processWithSonnet', error);
    return Response.json({ error: (error as Error).message }, { status: 500 });
  }
}