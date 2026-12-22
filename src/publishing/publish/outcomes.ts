import type { MomentsErrorCode } from '../../domain/result.js';
import type { PublishAttemptRecord, TaskRecord } from '../../domain/types.js';

export interface PrepareOutcome {
  readonly attempt: PublishAttemptRecord;
  readonly task: TaskRecord;
  readonly prepared: boolean;
  readonly screenshotPath: string | null;
  readonly textMatched: boolean;
  readonly imageCount: number;
  readonly warnings: readonly string[];
  readonly idempotent: boolean;
}

export interface PublishOutcome {
  readonly attempt: PublishAttemptRecord;
  readonly task: TaskRecord;
  readonly submitted: boolean;
  readonly verified: boolean;
  readonly uncertain: boolean;
  readonly message: string;
}

export const RETRYABLE_DESKTOP_CODES = new Set([
  'INTERACTIVE_DESKTOP_UNAVAILABLE',
  'WECHAT_NOT_RUNNING',
  'WECHAT_NOT_LOGGED_IN',
  'WINDOW_NOT_FOUND',
  'WINDOW_BLOCKED',
  'UPLOAD_FAILED',
  'EXECUTOR_BUSY',
]);

export function mapDesktopErrorCode(code: string | null): MomentsErrorCode {
  switch (code) {
    case 'INTERACTIVE_DESKTOP_UNAVAILABLE':
    case 'WECHAT_NOT_RUNNING':
    case 'WECHAT_NOT_LOGGED_IN':
    case 'WINDOW_NOT_FOUND':
    case 'WINDOW_BLOCKED':
    case 'UPLOAD_FAILED':
    case 'EXECUTOR_BUSY':
    case 'PREVIEW_NOT_FOUND':
      return 'DESKTOP_PRECONDITION';
    case 'ACCOUNT_MISMATCH':
      return 'ACCOUNT_MISMATCH';
    case 'CONTENT_CHANGED':
      return 'CONTENT_CHANGED';
    case 'CLIENT_VERSION_UNSUPPORTED':
      return 'DESKTOP_UNSUPPORTED';
    case 'PUBLISH_MODE_DISABLED':
      return 'PUBLISH_MODE_DISABLED';
    case 'APPROVAL_REQUIRED':
      return 'APPROVAL_REQUIRED';
    case 'UNAUTHORIZED':
    case 'BAD_REQUEST':
    case 'INTERNAL_ERROR':
      return 'DESKTOP_UNAVAILABLE';
    case 'ALREADY_SUBMITTED':
      return 'UNCERTAIN_REQUIRES_MANUAL_CHECK';
    case 'UNCERTAIN':
      return 'UNCERTAIN_REQUIRES_MANUAL_CHECK';
    default:
      return 'DESKTOP_UNAVAILABLE';
  }
}
