import { newId } from '../../domain/ids.js';
import { MomentsError } from '../../domain/result.js';
import type { ApprovalRecord, ApprovalStatus } from '../../domain/types.js';
import { insertAuditInternal } from './audit.js';
import type { StoreContext } from './connection.js';
import { mapApproval } from './rows.js';
import { storeTimestamp } from './tasks.js';

export function insertApproval(ctx: StoreContext, approval: ApprovalRecord): void {
  ctx.driver
    .prepare(
      `INSERT INTO approvals (approval_id, task_id, owner_id, content_hash, asset_manifest_hash,
          visibility, account_id, nonce, status, channel, created_at, expires_at, decided_at, consumed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      approval.approvalId,
      approval.taskId,
      approval.ownerId,
      approval.contentHash,
      approval.assetManifestHash,
      approval.visibility,
      approval.accountId,
      approval.nonce,
      approval.status,
      approval.channel,
      approval.createdAt,
      approval.expiresAt,
      approval.decidedAt,
      approval.consumedAt,
    );
}

export function getApproval(ctx: StoreContext, approvalId: string): ApprovalRecord | undefined {
  const row = ctx.driver.prepare('SELECT * FROM approvals WHERE approval_id = ?').get(approvalId);
  return row === undefined ? undefined : mapApproval(row);
}

export function requireApproval(ctx: StoreContext, approvalId: string): ApprovalRecord {
  const approval = ctx.api.getApproval(approvalId);
  if (approval === undefined) throw new MomentsError('APPROVAL_INVALID', `审批不存在：${approvalId}`);
  return approval;
}

export function listPendingApprovals(ctx: StoreContext, limit = 50): ApprovalRecord[] {
  return ctx.driver
    .prepare("SELECT * FROM approvals WHERE status = 'pending' ORDER BY created_at DESC LIMIT ?")
    .all(Math.min(Math.max(limit, 1), 200))
    .map(mapApproval);
}

/** CAS 更新审批状态；只有当前状态在 allowedFrom 中才成功。 */
export function decideApproval(ctx: StoreContext,
  approvalId: string,
  next: ApprovalStatus,
  allowedFrom: readonly ApprovalStatus[],
  at = storeTimestamp(ctx),
): ApprovalRecord | undefined {
  return ctx.tx.run(() => {
    const current = ctx.api.getApproval(approvalId);
    if (current === undefined) return undefined;
    if (!allowedFrom.includes(current.status)) return current;
    const decidedAt = next === 'approved' || next === 'rejected' ? at : current.decidedAt;
    const changes = ctx.driver
      .prepare('UPDATE approvals SET status = ?, decided_at = ? WHERE approval_id = ? AND status = ?')
      .run(next, decidedAt, approvalId, current.status).changes;
    if (changes !== 1) return ctx.api.getApproval(approvalId);
    insertAuditInternal(ctx, {
      eventId: newId('evt'),
      at,
      actor: 'owner',
      action: `approval_${next}`,
      taskId: current.taskId,
      previousState: null,
      nextState: null,
      reason: `审批 ${approvalId} -> ${next}`,
      metadata: { approvalId, from: current.status },
    });
    return ctx.api.getApproval(approvalId);
  });
}

export function supersedePendingApprovals(ctx: StoreContext, taskId: string, at = storeTimestamp(ctx)): number {
  return ctx.driver
    .prepare("UPDATE approvals SET status = 'superseded', decided_at = ? WHERE task_id = ? AND status = 'pending'")
    .run(at, taskId).changes;
}
