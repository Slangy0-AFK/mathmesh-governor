/**
 * External anchoring for the audit chain.
 * 
 * The audit chain itself is tamper-EVIDENT but not immutable. External anchoring
 * provides a way to periodically record the state of the chain to an external,
 * independently controlled system. This makes retrospective modification harder:
 * an attacker would need to compromise both the internal database AND the external
 * anchor store.
 *
 */

import { randomUUID } from 'node:crypto';
import { GetObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';

export interface AuditAnchor {
  seq: number;
  hash: string;
  timestamp: string;
  externalReference: string;
  anchorType: 'git' | 'service' | 'ledger' | 'manual';
  verified: boolean;
}

export async function storeAuditSnapshot(client: S3Client, bucket: string, snapshot: string) {
  const key = `audit-snapshots/${randomUUID()}.json`;
  const written = await client.send(new PutObjectCommand({
    Bucket: bucket, Key: key, Body: snapshot, ContentType: 'application/json',
  }));
  const stored = await client.send(new GetObjectCommand({
    Bucket: bucket, Key: key, VersionId: written.VersionId,
  }));
  if (!stored.Body) throw new Error('External audit snapshot readback returned no body.');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stored.Body as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > 65536) throw new Error('External audit snapshot readback exceeded the size limit.');
    chunks.push(Buffer.from(chunk));
  }
  if (!Buffer.concat(chunks).equals(Buffer.from(snapshot))) throw new Error('External audit snapshot readback did not match.');
  return { bucket, key, versionId: written.VersionId || null };
}

/**
 * Verify that an anchor point matches the chain head at that sequence.
 * This allows operators to confirm that the external record has not been
 * retroactively altered since the anchor was made.
 */
export async function verifyAuditAnchor(
  svc: any,
  anchor: AuditAnchor,
): Promise<{ verified: boolean; matches: boolean; detail: string }> {
  // Fetch the record at anchor.seq from the chain
  const rows = await svc.entities.AuditLog.list('-seq', 2000);
  const ordered = [...rows].reverse();
  const recordAtSeq = ordered.find((r: any) => r.seq === anchor.seq);

  if (!recordAtSeq) {
    return {
      verified: false,
      matches: false,
      detail: `No record found at sequence ${anchor.seq}. Record may have been deleted.`,
    };
  }

  const matches = recordAtSeq.row_hash === anchor.hash;
  if (!matches) {
    return {
      verified: false,
      matches: false,
      detail: `Hash mismatch at sequence ${anchor.seq}. Expected ${anchor.hash}, got ${recordAtSeq.row_hash}. Record has been altered.`,
    };
  }

  // Verify the chain from this point forward is unbroken
  let valid = true;
  let expectedPrev = recordAtSeq.row_hash;
  for (let i = ordered.indexOf(recordAtSeq) + 1; i < ordered.length; i++) {
    const r = ordered[i];
    if (r.prev_hash !== expectedPrev) {
      valid = false;
      break;
    }
    expectedPrev = r.row_hash;
  }

  return {
    verified: valid,
    matches: true,
    detail: valid
      ? `Anchor at sequence ${anchor.seq} matches, and the chain from that point is unbroken.`
      : `Anchor matches at sequence ${anchor.seq}, but the chain after that point is broken.`,
  };
}

/**
 * Generate an audit snapshot suitable for external storage.
 * This includes enough information for an external verifier to independently
 * confirm that the chain state at this snapshot is unchanged.
 */
export function generateAuditSnapshot(
  chainHead: { seq: number; hash: string },
  timestamp: string,
  harnessBuild: string,
): string {
  return JSON.stringify({
    version: '1.0',
    timestamp,
    harnessBuild,
    chainHead: {
      seq: chainHead.seq,
      hash: chainHead.hash,
    },
  }, null, 2);
}
