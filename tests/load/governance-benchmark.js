// Synthetic provider and local HTTP transport; use only with a disposable database.
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { once } from 'node:events';
import { entityStore, admissionLedger, tokenLedger, auditLedger, initializeDatabase, pool } from '../../server/db.js';
import { sha256Hex } from '../../governor/shared/agentKeys.ts';
import { processRequest } from '../../governor/functions/processWithSonnet/entry.ts';
import { processBatch } from '../../governor/functions/processWithSonnetBatch/entry.ts';

if (process.env.MATHMESH_DISPOSABLE_BENCHMARK_DB !== 'yes') {
  throw new Error('Set MATHMESH_DISPOSABLE_BENCHMARK_DB=yes only for a disposable database.');
}

await initializeDatabase();
const entities = new Proxy({}, { get: (_target, name) => entityStore(name) });
let simulatedPrefillMs = 0;
const svc = {
  entities, admissionLedger, tokenLedger, auditLedger,
  integrations: { Core: { InvokeLLMWithUsage: async ({ prompt }) => {
    const input = Math.ceil(prompt.length / 4);
    const delay = input / 156.366 * 1000;
    simulatedPrefillMs += delay;
    await new Promise((resolve) => setTimeout(resolve, delay));
    return { response: 'Synthetic result.', usage: { input, output: 4, total: input + 4 } };
  } } },
};

const server = createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const response = req.url === '/batch'
      ? Response.json({ results: await processBatch(svc, body.items) })
      : await processRequest(svc, body);
    res.writeHead(response.status, { 'content-type': 'application/json' });
    res.end(await response.text());
  } catch (error) {
    console.error(error);
    res.writeHead(500);
    res.end();
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const url = `http://127.0.0.1:${server.address().port}`;
const text = 'Retrieval evidence segment: the measured value is supported by this source. ';

try {
  for (const payloadTokens of [175, 1750]) {
    for (const mode of ['single', 'batch']) {
      const agentId = `synthetic-bench-${randomUUID()}`;
      const agentKey = `synthetic-key-${randomUUID()}`;
      await entities.AgentIdentity.create({
        agent_id: agentId, key_hash: await sha256Hex(agentKey), role: 'reader',
        status: 'active', allowed_actions: [],
      });
      const item = {
        agentId, agentKey, action: 'Fetch_Database_Record',
        payload: text.repeat(Math.ceil(payloadTokens * 4 / text.length)).slice(0, payloadTokens * 4),
      };
      const items = Array.from({ length: 3 }, () => ({ ...item }));
      simulatedPrefillMs = 0;
      const start = performance.now();
      const post = async (path, data) => {
        const response = await fetch(url + path, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
        });
        if (!response.ok) throw new Error(`Benchmark HTTP ${response.status}`);
        return await response.json();
      };
      if (mode === 'single') {
        for (const request of items) await post('/single', request);
      } else {
        const result = await post('/batch', { items });
        if (result.results.some((item) => item.status !== 200)) {
          throw new Error(`Batch failed: ${JSON.stringify(result.results.map((item) => item.status))}`);
        }
      }
      const elapsedMs = performance.now() - start;
      console.log(JSON.stringify({
        mode, blocks: items.length, payloadEstimatedTokensPerBlock: payloadTokens,
        elapsedMs: Math.round(elapsedMs), simulatedPrefillMs: Math.round(simulatedPrefillMs),
        overheadMs: Math.round(elapsedMs - simulatedPrefillMs),
        payloadEstimatedTokensPerSecond: Number((items.length * payloadTokens / elapsedMs * 1000).toFixed(2)),
      }));
    }
  }
} finally {
  server.close();
  await pool.end();
}
