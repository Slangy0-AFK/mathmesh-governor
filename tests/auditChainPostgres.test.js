import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { appendAudit, verifyChain } from '../governor/shared/auditChain.ts';

test('PostgreSQL serializes and rolls back audit appends', {
  skip: !process.env.TOKEN_LEDGER_TEST_DATABASE_URL && 'TOKEN_LEDGER_TEST_DATABASE_URL is not set',
}, async () => {
  process.env.DATABASE_URL = process.env.TOKEN_LEDGER_TEST_DATABASE_URL;
  const { auditLedger, entityStore, initializeDatabase, pool } = await import('../server/db.js');
  const agentId = `audit-test-${randomUUID()}`;
  const svc = { auditLedger, entities: { AuditLog: entityStore('AuditLog') } };
  try {
    await initializeDatabase();
    const first = await appendAudit(svc, { event_type: 'TEST', agent_id: agentId });
    await svc.entities.AuditLog.create({ agent_id: agentId });
    assert.equal((await svc.entities.AuditLog.list('-seq', 1))[0].id, first.id);
    const rows = await Promise.all(Array.from({ length: 40 }, (_, i) =>
      appendAudit(svc, { event_type: 'TEST', agent_id: agentId, details: String(i) })
    ));
    const ordered = rows.sort((a, b) => a.seq - b.seq);
    assert.equal(ordered[0].seq, first.seq + 1);
    assert.equal(ordered[0].prev_hash, first.row_hash);
    for (let i = 1; i < ordered.length; i++) {
      assert.equal(ordered[i].seq, ordered[i - 1].seq + 1);
      assert.equal(ordered[i].prev_hash, ordered[i - 1].row_hash);
    }
    assert.equal((await verifyChain(svc, 40)).ok, true);
    await assert.rejects(auditLedger.withAppendLock(async (ledger) => {
      await ledger.create({ agent_id: agentId });
      throw new Error('test rollback');
    }), /test rollback/);
    assert.equal((await svc.entities.AuditLog.filter({ agent_id: agentId }, '-seq', 100)).length, 42);
  } finally {
    await pool.query("DELETE FROM app_records WHERE entity = 'AuditLog' AND data->>'agent_id' = $1", [agentId]);
    await pool.end();
  }
});
