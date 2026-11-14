import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.DATABASE_URL = 'postgresql://unused:unused@localhost/unused';
process.env.MODEL_API_KEY = 'test-key';
process.env.MODEL_ID = 'test-model';
const { createAppClientFromRequest } = await import('../server/runtime.js');
const { pool } = await import('../server/db.js');
const core = createAppClientFromRequest(new Request('http://localhost')).asServiceRole.integrations.Core;

test('model wrapper preserves provider usage for text while keeping the legacy response shape', async (t) => {
  process.env.MODEL_PROVIDER = 'openai';
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    choices: [{ message: { content: 'answer' } }],
    usage: { prompt_tokens: 14, completion_tokens: 6, total_tokens: 22 },
  }));
  const result = await core.InvokeLLMWithUsage({ prompt: 'hello' });
  assert.deepEqual(result, { response: 'answer', usage: { input: 14, output: 6, total: 22 } });
  assert.equal(await core.InvokeLLM({ prompt: 'hello' }), 'answer');
});

test('structured wrapper preserves the verdict and provider usage', async (t) => {
  process.env.MODEL_PROVIDER = 'anthropic';
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    content: [{ type: 'tool_use', name: 'structured_verdict', input: { ok: true } }],
    usage: { input_tokens: 8, output_tokens: 3 },
  }));
  const result = await core.InvokeLLM({ prompt: 'hello', response_json_schema: { type: 'object' } });
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(result.__usage__, { input: 8, output: 3, total: 11 });
  assert.deepEqual((await core.InvokeLLMWithUsage({ prompt: 'hello', response_json_schema: { type: 'object' } })).usage,
    { input: 8, output: 3, total: 11 });
});

test.after(async () => { await pool.end(); });
