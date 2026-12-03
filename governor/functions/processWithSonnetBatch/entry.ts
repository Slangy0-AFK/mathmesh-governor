import { createAppClientFromRequest } from '../../../server/runtime.js';
import { reportFunctionError } from '../../shared/observability.ts';
import { processRequest } from '../processWithSonnet/entry.ts';

const MAX_BATCH_SIZE = 20;

export async function processBatch(
  svc: any,
  items: unknown[],
  processItem: (svc: any, item: any) => Promise<Response> = processRequest,
): Promise<{ index: number; status: number; body: any }[]> {
  const results = [];
  for (const [index, item] of items.entries()) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      results.push({ index, status: 400, body: { error: 'Each item must be an object.' } });
      continue;
    }
    if ('admissionTicket' in item) {
      results.push({ index, status: 400, body: { error: 'Batch items must use inline admission, not admission tickets.' } });
      continue;
    }
    try {
      const response = await processItem(svc, item);
      results.push({ index, status: response.status, body: await response.json() });
    } catch (error) {
      await reportFunctionError('processWithSonnetBatch item', error);
      results.push({ index, status: 500, body: { error: 'Item processing failed; inspect server logs and accounting before retrying.' } });
    }
  }
  return results;
}

export default async function (req: Request): Promise<Response> {
  try {
    const appClient = createAppClientFromRequest(req);
    const user = await appClient.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin') return Response.json({ error: 'Admin only — model processing uses the app account.' }, { status: 403 });
    const body = await req.json();
    if (!Array.isArray(body?.items) || body.items.length < 1 || body.items.length > MAX_BATCH_SIZE) {
      return Response.json({ error: `items must be an array of 1 to ${MAX_BATCH_SIZE} requests.` }, { status: 400 });
    }
    return Response.json({ results: await processBatch(appClient.asServiceRole, body.items) });
  } catch (error) {
    await reportFunctionError('processWithSonnetBatch', error);
    return Response.json({ error: 'Batch processing failed.' }, { status: 500 });
  }
}
