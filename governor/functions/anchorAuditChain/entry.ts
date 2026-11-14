/**
 * Periodic audit anchor maintenance function.
 *
 * This function should be called regularly (e.g., daily via a cron job or scheduled task)
 * to create external anchors of the audit chain head. External anchoring makes it harder
 * for an attacker to retroactively tamper with the audit log.
 *
 * Storage independence and retention depend on the operator's S3 account and policy.
 */

import { createAppClientFromRequest } from '../../../server/runtime.js';
import { S3Client } from '@aws-sdk/client-s3';
import { storeAuditSnapshot, generateAuditSnapshot } from '../../shared/auditAnchoring.ts';

export default async function(req: Request): Promise<Response> {
  try {
    const appClient = createAppClientFromRequest(req);
    const user = await appClient.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin') return Response.json({ error: 'Admin only' }, { status: 403 });

    const svc = appClient.asServiceRole;

    // Get the current chain head
    const rows = await svc.entities.AuditLog.list('-seq', 1);
    const head = rows && rows.length > 0 ? rows[0] : null;

    if (!head || typeof head.seq !== 'number' || !head.row_hash) {
      return Response.json({
        ok: false,
        message: 'No audit records yet; nothing to anchor.',
      });
    }

    const body = await req.json().catch(() => ({}));
    const bucket = process.env.AUDIT_SNAPSHOT_S3_BUCKET;
    const region = process.env.AWS_REGION;
    if (!bucket || !region) throw new Error('AUDIT_SNAPSHOT_S3_BUCKET and AWS_REGION must be configured.');

    // Generate a snapshot suitable for external storage
    const snapshot = generateAuditSnapshot(
      { seq: head.seq, hash: head.row_hash },
      new Date().toISOString(),
      process.env.npm_package_version || 'unknown'
    );

    const client = new S3Client({ region });
    let location;
    try {
      location = await storeAuditSnapshot(client, bucket, snapshot);
    } finally {
      client.destroy();
    }

    return Response.json({
      ok: true,
      message: 'Audit snapshot stored and read back from S3.',
      anchor: { seq: head.seq, hash: head.row_hash, ...location },
      snapshot: body?.includeSnapshot ? snapshot : undefined,
      note: 'Independent control and immutability depend on the S3 account and its retention policies.',
    });
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 500 });
  }
}
