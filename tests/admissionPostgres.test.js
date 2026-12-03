import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

test('PostgreSQL admission lookup and authenticated batch endpoint', {
  skip: !process.env.TOKEN_LEDGER_TEST_DATABASE_URL && 'TOKEN_LEDGER_TEST_DATABASE_URL is not set',
}, async () => {
  process.env.DATABASE_URL = process.env.TOKEN_LEDGER_TEST_DATABASE_URL;
  process.env.AUTH_SECRET = 'test-only-auth-secret-at-least-32-bytes';
  const { admissionLedger, initializeDatabase, pool, entityStore } = await import('../server/db.js');
  const { hashPassword, login } = await import('../server/auth.js');
  const { invokeFunction } = await import('../server/runtime.js');
  const { sha256Hex } = await import('../governor/shared/agentKeys.ts');
  const agentId = `admission-test-${randomUUID()}`;
  const email = `${agentId}@example.invalid`;
  try {
    await initializeDatabase();
    await pool.query(`
      INSERT INTO app_records (entity, data)
      SELECT 'AdmissionTicket', jsonb_build_object('agent_id', $1::text, 'rejected', false)
      FROM generate_series(1, 205)
    `, [agentId]);
    await pool.query(`
      INSERT INTO app_records (entity, data)
      SELECT 'AdmissionTicket', jsonb_build_object('agent_id', $1::text, 'rejected', true)
      FROM generate_series(1, 250)
    `, [agentId]);
    await pool.query(`
      INSERT INTO app_records (entity, data, created_at)
      VALUES ('AdmissionTicket', jsonb_build_object('agent_id', $1::text), now() - interval '1 hour'),
             ('AdmissionTicket', jsonb_build_object('agent_id', $1::text), now())
    `, [agentId]);
    const rows = await admissionLedger.recent(agentId, new Date(Date.now() - 60_000).toISOString());
    assert.equal(rows.length, 206);
    assert.ok(rows.every((row) => row.rejected !== true));
    assert.equal(rows.filter((row) => row.rejected === undefined).length, 1);

    await pool.query('INSERT INTO app_users (email, password_hash, role) VALUES ($1, $2, $3)', [
      email, await hashPassword('test-password-only'), 'admin',
    ]);
    const agentKey = 'test-agent-key-only';
    await entityStore('AgentIdentity').create({
      agent_id: agentId, key_hash: await sha256Hex(agentKey),
      role: 'reader', status: 'active', allowed_actions: [],
    });
    const { access_token } = await login(email, 'test-password-only');
    const source = new Request('http://localhost', { headers: { authorization: `Bearer ${access_token}` } });
    const badBatch = await invokeFunction('processWithSonnetBatch', { items: [] }, source);
    assert.equal(badBatch.status, 400);
    const response = await invokeFunction('processWithSonnetBatch', {
      items: [
        { agentId, agentKey: 'wrong', action: 'Fetch_Database_Record', payload: 'test payload' },
        { agentId, agentKey, action: 'Delete_All', payload: 'test payload' },
      ],
    }, source);
    assert.equal(response.status, 200);
    const { results } = await response.json();
    assert.deepEqual(results.map((result) => result.status), [403, 403]);
    assert.deepEqual(results.map((result) => result.body.haltedAt), ['Identity', 'Tool Gate']);
  } finally {
    await pool.query("DELETE FROM app_records WHERE entity = 'AdmissionTicket' AND data->>'agent_id' = $1", [agentId]);
    await pool.query("DELETE FROM app_records WHERE entity = 'AgentIdentity' AND data->>'agent_id' = $1", [agentId]);
    await pool.query('DELETE FROM app_users WHERE email = $1', [email]);
    await pool.end();
  }
});
