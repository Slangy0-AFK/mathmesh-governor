import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendAudit, verifyChain } from '../governor/shared/auditChain.ts';

function createAuditService() {
  const rows = [];
  let nextId = 1;
  let pending = Promise.resolve();

  const service = {
    rows,
    entities: {
      AuditLog: {
        list: async (sort = '', limit = Infinity) => {
          const result = [...rows];
          if (sort) {
            const descending = sort.startsWith('-');
            const key = descending ? sort.slice(1) : sort;
            result.sort((a, b) => {
              if (a[key] === b[key]) return 0;
              const order = a[key] < b[key] ? -1 : 1;
              return descending ? -order : order;
            });
          }
          return result.slice(0, limit);
        },
        create: async (fields) => {
          const row = { id: `audit-${nextId++}`, ...fields };
          rows.push(row);
          return row;
        },
      },
    },
  };
  service.auditLedger = {
    withAppendLock: async (callback) => {
      const run = pending.then(() => callback(service.entities.AuditLog));
      pending = run.then(() => undefined, () => undefined);
      return await run;
    },
  };
  return service;
}

test('a correctly signed audit chain verifies', async () => {
  const service = createAuditService();
  await appendAudit(service, { event_type: 'TEST_EVENT', agent_id: 'agent-a', details: 'first' });
  await appendAudit(service, { event_type: 'TEST_EVENT', agent_id: 'agent-a', details: 'second' });

  const result = await verifyChain(service);
  assert.equal(result.ok, true);
  assert.equal(result.checked, 2);
  assert.deepEqual(result.problems, []);
});

test('concurrent appends form one consecutive chain', async () => {
  const service = createAuditService();
  await Promise.all(Array.from({ length: 40 }, (_, i) =>
    appendAudit(service, { event_type: 'TEST_EVENT', details: String(i) })
  ));
  assert.deepEqual(service.rows.map((row) => row.seq), Array.from({ length: 40 }, (_, i) => i + 1));
  assert.equal((await verifyChain(service)).ok, true);
});

test('editing recorded facts is detected', async () => {
  const service = createAuditService();
  const row = await appendAudit(service, { event_type: 'TEST_EVENT', agent_id: 'agent-a', details: 'original' });
  row.details = 'changed';

  const result = await verifyChain(service);
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.kind === 'altered'));
});

test('removing an event is detected as a broken link and sequence gap', async () => {
  const service = createAuditService();
  await appendAudit(service, { event_type: 'TEST_EVENT', agent_id: 'agent-a', details: 'first' });
  await appendAudit(service, { event_type: 'TEST_EVENT', agent_id: 'agent-a', details: 'second' });
  await appendAudit(service, { event_type: 'TEST_EVENT', agent_id: 'agent-a', details: 'third' });
  service.rows.splice(1, 1);

  const result = await verifyChain(service);
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.kind === 'broken_link'));
  assert.ok(result.problems.some((problem) => problem.kind === 'gap'));
});