import type { TaskPatch } from './records.js';

export const TASK_STATES_OPEN = [
  'IDEA_CREATED',
  'DRAFTING',
  'DRAFT_READY',
  'IMAGE_REQUIRED',
  'IMAGE_PENDING',
  'IMAGE_READY',
  'REVIEWING',
  'READY_FOR_APPROVAL',
  'READY_TO_PUBLISH',
  'APPROVED',
  'QUEUED',
  'PREPARING',
  'PREPARED',
  'PUBLISHING',
  'UNCERTAIN',
] as const;

export const TASK_PATCH_FIELDS: Record<keyof TaskPatch, string> = {
  ideaId: 'idea_id',
  draftId: 'draft_id',
  visibility: 'visibility',
  contentHash: 'content_hash',
  assetManifestHash: 'asset_manifest_hash',
  accountId: 'account_id',
  approvalId: 'approval_id',
  errorCode: 'error_code',
  errorMessage: 'error_message',
};
