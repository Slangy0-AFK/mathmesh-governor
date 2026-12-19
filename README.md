MathMesh Governor is a pre-run control gate for AI: it checks requests before tokens are spent or outbound calls are made, so unsafe, unauthorized, or wasteful work can be stopped before it runs.

## Self-Hosted Application

MathMesh Governor is a self-hosted Node.js API with PostgreSQL storage and a
Vite/React dashboard. Model-provider requests are made server-side using the
configured provider credentials.

## Validation and evidence

The repository includes automated checks for policy enforcement, accounting, input validation, audit behavior, and model-provider workflows. Each report records the tested revision, environment, configuration, and observed outcomes. The ten-case structured-output benchmark and live enforcement suite provide reproducible checks for their documented scenarios.

The operator dashboard uses a server-configured admin account. Governance
handlers remain server-side, and model credentials are read only from the
server environment. See [OPERATIONS.md](OPERATIONS.md) for deployment and
secret-handling requirements.

## What MathMesh Governor Does

MathMesh Governor is a server-side governance service for AI agent requests. Its
central contribution is the admission-control design: the server-side gate is
called from the functions that actually spend tokens or make outbound calls,
not exposed as an optional check that a caller can skip. It verifies identity
and policy, applies lifecycle and tool permissions, reserves rate-limit and
token-budget capacity, and records the decision before allowing the call.

This enforcement path is separate from the model-assisted quality checks.
Those checks use LLMs for semantic deduplication and drift/grounding assessment;
they are probabilistic and can vary between runs, providers, and model versions.
With the LLM-backed stages enabled, dedup makes its own model call and
drift/grounding share a judge call; a full run can make two to three model
calls, charged to the agent's token budget. The admission policy checks are
deterministic rules; the overall quality path is not deterministic.

Browser checks cover the interface; admission and model-provider calls are
server-side. Usage limits are estimates rather than the provider's final bill.
Governance decisions apply to requests routed through the MathMesh service. Test reports identify the cases and environment exercised.

For benchmark instructions and evaluation records, see [LAB_EVALUATION.md](LAB_EVALUATION.md).
For deployment and operator checks, see [OPERATIONS.md](OPERATIONS.md).
For vulnerability reporting, contribution expectations, and project changes,
see [SECURITY.md](SECURITY.md), [CONTRIBUTING.md](CONTRIBUTING.md),
[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), and [CHANGELOG.md](CHANGELOG.md).

## Benefits and Problems It Addresses

For requests sent through this app, MathMesh Governor can help teams:

- Enforce registration and permission checks before requests enter the action
  workflow.
- Set request and estimated usage limits for each agent to reduce unexpected
  or repeated use. Provider-reported usage and billing remain the authoritative cost records.
- Detect repeated actions before a model call. Response reuse is disabled until
  cached answers can be rechecked against current grounding context.
- Identify evidence gaps and route affected answers for human review before
  verification.
- Keep a record of requests and decisions so teams can review what happened.

These controls address access, overuse, repeated requests, unsupported answers,
and limited visibility into agent activity. Model-assisted quality checks add
processing steps and should be included in performance and cost measurements.

## Operations

Running this in production means more than the controls themselves: data
retention, who can access stored prompts and outputs, key rotation, deployment
requirements, and monitoring for failures. See [OPERATIONS.md](./OPERATIONS.md).

## Run a model benchmark

Clone this public repository, install dependencies, and run the same ten-case reference benchmark used by the app. Testers use their own provider account and key; the key is sent directly from their machine to that provider and is not saved by this project.

```bash
npm install
MODEL_PROVIDER=openai MODEL_ID=<model-id> MODEL_API_KEY=<provider-key> npm run test:model
```

Supported `MODEL_PROVIDER` values are `openai`, `anthropic`, `gemini`, and `compatible`. For an OpenAI-compatible service, also set its trusted HTTPS base URL:

```bash
MODEL_PROVIDER=compatible MODEL_ID=<model-id> MODEL_API_KEY=<provider-key> MODEL_ENDPOINT=https://provider.example/v1 npm run test:model
```

The command prints pass/fail/error results and writes full prompts, reference answers, observed outputs, timing, and provider-reported token usage to `mathmesh-benchmark-results.json`. It exits unsuccessfully when any case fails or errors, making fabricated or missing outputs visible rather than counting them as passes.

The public ten-case structured-output benchmark records prompts, reference answers, observed outputs, timing, and provider-reported token usage. It is designed for repeatable functional comparison across configured providers and models. Provider charges and data policies apply; keep API keys and sensitive result files out of version control.

## Test reliability

Unit tests for policy, accounting, scoring, and input validation are deterministic
and run without model-provider access. Browser smoke tests check page loading and
routing. The live
enforcement suite calls the authenticated HTTP API directly, avoiding
browser-side setup for control assertions.

The semantic drift evaluation, grounding judgments, signed self-test, and
provider benchmark make LLM calls. Their verdicts can vary between repeated
runs and can fail because of provider availability, model changes, or response
format differences. These are exploratory checks, not stable pass/fail release
gates. Repeat them, retain each run's revision/provider/model/configuration and
pass/fail/error counts, and report errors separately from failures and passes.
Record retries and individual run outcomes alongside the tested revision and configuration.

## Backend enforcement tests

The live enforcement suite contains 13 API checks. It covers
unknown and incorrectly keyed agents, frozen and revoked agents, action
permissions, request limits, estimated-token exhaustion, the global emergency
stop, denied-request spend, audit-verification response shape, egress policy,
human review, server-side admission in the model-spend path, and the signed
self-test report shape. The signed self-test makes model calls; the test checks
report structure and signature fields, not that every probabilistic judge
verdict passes. Browser smoke tests separately check that pages load; they do
not verify live backend controls.

These tests create and delete probe data, add a temporary spend record, and
momentarily change the global emergency stop. Run them only against a dedicated
HTTPS test deployment with synthetic data and a dedicated administrator. The
checks use authenticated HTTP requests and need no special build mode.

```bash
export E2E_RUN_LIVE=true
export E2E_ALLOW_MUTATIONS=true
export E2E_BASE_URL="https://your-dedicated-test-deployment.example"
export E2E_AUTH_EMAIL="your-test-admin@example.com"
export E2E_AUTH_PASSWORD="your-test-password"
npm run test:e2e:enforcement
```

Without `E2E_RUN_LIVE=true`, the live tests are skipped. Live mode fails fast if
the target, credentials, or mutation confirmation are missing. The signed
self-test makes model calls and may incur provider charges. Review the generated
Playwright report and probe-data cleanup before accepting a run.

## Quick start: run it and hook agents up

### 1) Install and start the app

```bash
npm install
cp .env.example .env
# Set DATABASE_URL, AUTH_SECRET, HARNESS_SIGNING_SECRET,
# INITIAL_ADMIN_EMAIL, INITIAL_ADMIN_PASSWORD, and MODEL_API_KEY in .env.
npm run dev
```

The app exposes the governance UI and standalone server-side guardrails. Node
22 or later and a PostgreSQL database are required. The initial administrator
is created from `INITIAL_ADMIN_EMAIL` and `INITIAL_ADMIN_PASSWORD` on first
startup; public registration is disabled.

### 2) Register an agent and issue a key

Open the app and use the Agent Identity Registry in the dashboard:

1. Enter a unique agent ID, such as `Scanner_3` or `ResearchBot`.
2. Choose a role: `reader`, `writer`, `tool_caller`, or `admin`.
3. Click Register.
4. Click Issue Key for that agent.
5. Copy the one-time key shown by the UI and store it in the agent's runtime
   config or environment.

That key is the authenticated identity for that agent. The server stores only
its SHA-256 hash; the plaintext is shown once at issuance.

### 3) Connect an agent to the harness

Any call that goes through the governed pipeline should include:

- `agentId`: the registered identity name
- `agentKey`: the one-time key issued to that identity
- `action`: the action being requested
- `payload`: the user or tool input to process

Example request body for the governed model call:

```json
{
  "agentId": "Scanner_3",
  "agentKey": "<issued-agent-key>",
  "action": "summarize_report",
  "payload": "Summarize the latest release notes and flag risks.",
  "context": "Use this as the grounding source if available."
}
```

The server-side admission path checks identity, lifecycle status, kill switch,
rate limits, tool permissions, and token budget before the model call is allowed.
If the agent is missing, revoked, frozen, or using the wrong key, the request is
rejected server-side before spend.

### Direct API example

Once the app is running and the agent is registered, you can test the harness
with a direct HTTP request. Replace the values below with your own agent ID,
issued key, and running app URL.

```bash
curl -X POST http://localhost:5173/api/functions/processWithSonnet \
  -H "Authorization: Bearer <admin-session-token>" \
  -H "Content-Type: application/json" \
  -d '{
    "agentId": "Scanner_3",
    "agentKey": "<issued-agent-key>",
    "action": "summarize_report",
    "payload": "Summarize the latest release notes and flag risks.",
    "context": "Use this as the grounding source if available."
  }'
```

The standalone API listens on port 3001 by default, and Vite proxies `/api` to
it on port 5173. Authenticate as an administrator to obtain a bearer token
from `POST /api/auth/login` (`{"email":"...","password":"..."}`) before
calling protected endpoints. The example action must be allowed for the agent.

### Integrating a Zeta-style runner

The runner can send individual requests to `POST /api/functions/processWithSonnet`
or up to 20 requests to `POST /api/functions/processWithSonnetBatch`, with the
same administrator bearer token. A batch body is:

```json
{
  "items": [
    { "agentId": "Scanner_3", "agentKey": "<issued-agent-key>", "action": "Fetch_Database_Record", "payload": "First inference input" },
    { "agentId": "Scanner_3", "agentKey": "<issued-agent-key>", "action": "Fetch_Database_Record", "payload": "Second inference input" }
  ]
}
```

Each item may also supply `context`, `model`, and `sessionNonce` as for the
single endpoint. Batch items use inline admission and must not supply
`admissionTicket`. Results are in input order as
`{"results":[{"index":0,"status":200,"body":{...}}, ...]}`. The HTTP 200
The envelope reports aggregate processing status; inspect each item's status
and body. A denied or failed item leaves subsequent items eligible for
evaluation. Processing is sequential, and each item independently checks
identity, key, lifecycle, policy,
tool permissions, rate/loop limits, and budget; it has its own reservation,
settlement and audit events. A 500 may mean a model call occurred but settlement
or audit failed: inspect the ledger and server logs before retrying. For retry coordination, use caller-supplied request IDs and inspect the audit ledger to determine which batch operations completed.

The default loop breaker rejects the fourth consecutive identical action in the
60-second admission window; default rate and token limits are 20 admissions per
60 seconds and 40,000 estimated tokens per hour per agent. A batch does not change
these limits. Action names are evaluated consistently by the loop breaker; a denial remains
a denial on retry. A 200K-token experiment cannot be assumed to fit in
one default hourly budget. With one action and 175 payload tokens per block, the
loop breaker alone implies a long-run ceiling of about 3 × 175 / 60 = 8.75
payload tokens/s, before other costs; this is consistent with the reported 8.77,
and provides a measured comparison for the stated local configuration.

Concurrent requests use separate admission-reservation and ranking operations,
while the standalone ticket consumer uses a read followed by an update. Batch
processing is sequential within each envelope. Configure provider-level spend
limits alongside these controls for precise billing enforcement.

Larger single, genuinely independent inference requests can amortize overhead:
the existing endpoint accepts payloads up to 8,000 characters, subject to the
estimated 6,000-token request budget and window budget (including prompt wrappers
and estimated output). It estimates tokens as characters divided by four. The provider adapter caps the
complete prompt at 40,000 **characters** and requests up to
2,048 output tokens. The runner must use the model's tokenizer, allow for the
server's prompt wrapper and output, and enforce both the 6,000-token request
ceiling and the model's 40,000-token context window independently. Actual
provider usage can exceed the reservation estimate.

MathMesh invokes its configured model provider. Inference performed separately
by the runner remains under the runner's own configuration. Configure an existing
compatible HTTPS provider with `MODEL_PROVIDER=compatible`, `MODEL_ENDPOINT`,
`MODEL_ID`, and `MODEL_API_KEY` if Zeta is exposed as a compatible chat-completions
provider. The endpoint must satisfy the server's HTTPS restrictions. Route external inference through the configured admission path.

For a reproducible **synthetic**, non-Zeta comparison using real PostgreSQL and a
simulated 156.366 tokens/s prefill provider, run the following against a disposable
database only. The benchmark creates application tables and records and uses a simulated provider response.

```bash
DATABASE_URL='<disposable-postgres-url>' \
HARNESS_SIGNING_SECRET='<test-only-secret>' \
MATHMESH_DISPOSABLE_BENCHMARK_DB=yes \
node --import tsx tests/load/governance-benchmark.js
```

On one local PostgreSQL run, three 175-estimated-token blocks achieved 41.81
payload tokens/s as individual calls and 43.13 in a batch; three 1,750-token
blocks achieved 123.21 and 123.35 respectively. Measured non-prefill time for
the four runs was 265, 118, 100, and 160 ms respectively. Randomized decoys and small samples make these focused checks. They are separate
from Zeta inference, network/authentication overhead, 200K retrieval quality,
and sustained rate and
hourly-budget waits. Batching chiefly saves HTTP/session overhead, not model
prefill, and is not evidence that the full experiment meets a throughput target.

### 4) Expected results

When everything is configured correctly, you should see:

- A successful `200` response containing the model result, `outputHash`, and
  `outputSignature`
- Recorded audit entries and a pass through the enrollment, budget, and output
  signing gates
- A visible run in the app's pipeline log and agent registry

When the agent is misconfigured or blocked, you should expect:

- `403` with `Admission denied...` when the identity is unknown, revoked,
  frozen, or the wrong key is supplied
- `403` for admission rate-limit or loop-breaker denials; `429` for a token
  reservation denial in the model path
- `HALTED` status in the UI run log when the server stops the request before
  output is returned

The key rule is simple: if an agent passes through this harness, it must be
registered, verified, and authorized before it can spend tokens or call guarded
functions.

### What is actually enforced

Every request that passes through `processWithSonnet` or `egressProxy` is
gated by `admitRequest` before any model call. The gates run in this order:

    identity → lifecycle → kill switch → tool gate → rate limit
    → loop breaker → token reservation → model or outbound call

A caller cannot skip admission by avoiding a standalone endpoint, because
admission is called by the functions that actually spend. Denials are
server-side, audited, and fail closed if the enforcement path is unreachable.

| Control | Enforcement | Notes |
|---|---|---|
| Admission control | Server-side | Called inside the spend path, not beside it |
| Agent identity | Server-side | 256-bit key; only SHA-256 hash stored; unknown IDs refused, not auto-registered |
| Kill switch | Server-side | Global stop + per-agent freeze/revoke; checked at admission |
| Token budget | Server-side | Reservations are serialized per agent in PostgreSQL before `InvokeLLM`; denial returns 429 |
| Rate limit | Server-side | Per-identity window; reservation and ranking are separate operations and may race |
| Egress allowlist | Server-side, proxy-scoped | Requires public DNS answers and pins connections to a checked address; only covers traffic through the proxy |
| Output signature | Server-side | HMAC-SHA256 under a secret the client never sees |
| Audit chain | Server-side | Sequence + prev-hash + row-hash + HMAC; tamper-evident |

The audit and output signatures use `HARNESS_SIGNING_SECRET` from the server
environment; the signing key is not stored in the audit table.

### Detector Evaluation

No model-backed TPR/FPR result is presented here as a current measurement. The
default threshold is provisional; run the evaluation against the held-out set
with the configured provider and model before making any detector-accuracy
claim. Failed judge attempts are reported separately and excluded from rate
denominators. The 24-case tuning set and 12-case held-out set are both
author-written, so neither is an independent benchmark.

### Status against the review

9 built · 7 partial · 3 not built

**Tier 1**

- **Real sandbox (gVisor / Firecracker / WASM, seccomp)** — *Not built.*
  Not possible at the app layer. Without it, a halt stops output, not
  action.
- **Egress filtering (zero-trust proxy, domain allowlist)** — *Built, scoped.*
  Outbound calls through the app go through a proxy that denies by default,
  permits only exact allowlisted https hosts and methods, and logs every
  attempt against the calling identity. It cannot cover a route that does
  not pass through the app.
- **Authenticated agent identity** — *Built.* 256-bit secret key; only the
  SHA-256 hash is stored; plaintext shown once at issue. Verified before
  lifecycle and permissions. Unknown IDs are refused rather than
  auto-registered. A leaked key is still the identity — rotation is the
  remedy.
- **Signed, tamper-evident audit log** — *Built, tamper-evident.* Every event
  carries a sequence number, the previous row's hash, a hash of its own
  facts, and an HMAC under a server-only secret. Editing, deleting, or
  forging a row becomes detectable. Not append-only — the table is still
  writable, so the guarantee is detection, not prevention.

**Tier 2**

- **Semantic detector instead of keyword matching** — *Implemented, not
  independently validated.* LLM-as-judge with a graded 0–1 score per decoy;
  it is probabilistic. The small author-written tuning set provides a sanity
  check; broader detector performance is assessed separately.
- **Threshold tuning and detector reporting** — *Built, limited evidence.* A
  24-case tuning set, threshold sweep, and keyword comparison are available.
  Held-out TPR/FPR results are not reported here; labels and cases are not
  independently reviewed.
- **Randomized, multi-decoy placement** — *Built.* 6 decoys of 5 kinds,
  random subset and order, random placement, at least one innocuous. Corpus
  rotation reuses the stored corpus without regenerating it.
- **Output attribution and signature** — *Built.* HMAC-SHA256 signed
  server-side at generation over agent, session, action, and hash. Origin
  is proven, not merely matched; a signature lifted onto another record
  fails. Requires byte-identical text.
- **Cite-or-admit grounding** — *Built, partial.* Each claim is checked
  against retrieved context for a supporting quote; unsupported claims are
  withheld and queued for human review. An uncited claim that happens to be
  true still fails. Partial because the checker is itself a language model
  — the human queue is the real authority.
- **Server-enforced gates** — *Built.* Identity, lifecycle, tool gate, rate
  limit, and loop breaker moved into one admission-control function that
  runs before any spend, counted from the persisted log. Fails closed.
- **Least-privilege by default** — *Built.* Registered agents start as
  readers; write and tool actions must be granted explicitly. Unknown IDs
  are refused, closing the rename-to-escape-a-freeze path.
- **Behavioral baseline per agent** — *Partial.* Counters persisted per
  identity (runs, halts, drift strikes, rate-limit hits, loop trips), and
  consecutive-repeat detection survives reloads. No statistical baseline or
  anomaly model yet.

**Tier 3**

- **Token budget per identity** — *Built, partial.* Spend is capped in
  estimated tokens per agent per window, reserved before each call and
  reconciled after, with the harness's own judge and dedup calls charged to
  the same budget rather than hidden. Provider usage metadata is unavailable from the platform, so every figure uses
the chars/4 estimate.
- **Rate limiting per identity** — *Built.* Configurable requests-per-window
  per agent, enforced at admission by reserving a slot and then ranking it.
- **Kill switch (per agent and global)** — *Built.* Tripping the wire
  escalates automatically: freeze on first strike, revoke at the limit.
  Operators also have a global emergency stop and per-agent
  revoke/freeze/reinstate, admin-only and fully audited.
- **Halt reversibility policy** — *Built.* Freeze is reversible, revoke is
  terminal until an operator reinstates, escalation threshold is
  configurable, reinstatement clears strikes and is logged. No formal
  review queue.
- **Cross-agent consistency checks** — *Not built.*
- **Canary tokens in the knowledge base** — *Not built.*
- **Adversarial evaluation** — *Partial.* The labeled set includes
  evasion-style and false-positive-bait cases, but there is no active
  red-teaming against the live pipeline.

### Deployment requirements

The service enforces admission and request policy at the application layer. Deployment architecture defines the surrounding execution boundary and infrastructure controls.

Production deployment integrates the application controls with the following operational requirements:

- Secure administrator authentication and PostgreSQL access controls
- Correct production deployment and server-side enforcement
- Secret management and key rotation procedures
- Real external-service and egress testing
- Independent validation of the model-based judges
- Durable audit storage and access control
- Live-backend E2E coverage
- Monitoring, alert routing, incident response, and operator training

## Integration with the AI Reliability & Operations Framework

**System role:** Request governance and admission.

Provides identity, policy, lifecycle, permission, budget, and audit controls for requests entering specialist services.

**Connection contract:** An authenticated HTTP adapter submits the coordinator's request context to MathMesh and returns its admission decision and audit reference.

The central integration guide and module inventory are maintained in the [AI Reliability & Operations Framework](https://github.com/Slangy0-AFK/AI-Reliability-Operations-Framework). Each repository retains its own source, version history, and release process.

**Runtime handoff:** The host registers an authenticated HTTP adapter for the deployed MathMesh API. Admission decisions and audit references are returned to the coordinator before downstream work proceeds.

**Runtime handoff:** The host registers an authenticated HTTP adapter for the deployed MathMesh API. Admission decisions and audit references are returned to the coordinator before downstream work proceeds.
