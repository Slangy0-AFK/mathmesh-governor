import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { generateAuditSnapshot, storeAuditSnapshot } from '../governor/shared/auditAnchoring.ts';

test('stores a snapshot and reads back the exact S3 version', async () => {
  const snapshot = generateAuditSnapshot({ seq: 3, hash: 'abc' }, '2026-01-01', 'test');
  let written;
  const client = {
    async send(command) {
      if (command instanceof PutObjectCommand) {
        written = command.input;
        return { VersionId: 'version-1' };
      }
      assert.ok(command instanceof GetObjectCommand);
      assert.deepEqual(command.input, { Bucket: 'external-bucket', Key: written.Key, VersionId: 'version-1' });
      return { Body: Readable.from([Buffer.from(snapshot)]) };
    },
  };
  const location = await storeAuditSnapshot(client, 'external-bucket', snapshot);
  assert.equal(written.Body, snapshot);
  assert.match(location.key, /^audit-snapshots\/.+\.json$/);
  assert.deepEqual(location, { bucket: 'external-bucket', key: written.Key, versionId: 'version-1' });
});

test('rejects failed or mismatched external readback', async () => {
  const client = {
    async send(command) {
      if (command instanceof PutObjectCommand) return {};
      return { Body: Readable.from([Buffer.from('different')]) };
    },
  };
  await assert.rejects(storeAuditSnapshot(client, 'external-bucket', 'snapshot'), /readback did not match/);
  await assert.rejects(storeAuditSnapshot({ send: async () => { throw new Error('storage unavailable'); } },
    'external-bucket', 'snapshot'), /storage unavailable/);
});
