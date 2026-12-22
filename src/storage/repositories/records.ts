import type {
  ChatConversationKind,
  MemberImpressionSource,
  MemberImpressionStatus,
  MomentState,
  PublishMode,
  TaskRecord,
  Visibility,
} from '../../domain/types.js';

export interface TaskPatch {
  ideaId?: string | null;
  draftId?: string | null;
  visibility?: Visibility;
  contentHash?: string | null;
  assetManifestHash?: string | null;
  accountId?: string | null;
  approvalId?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
}

export interface TransitionInput {
  readonly nextState: MomentState;
  readonly actor: string;
  readonly reason: string;
  readonly metadata?: Record<string, unknown>;
  readonly patch?: TaskPatch;
}

export interface TransitionResult {
  readonly task: TaskRecord;
  readonly previousState: MomentState;
}

export interface CreateAttemptInput {
  readonly attemptId: string;
  readonly taskId: string;
  readonly approvalId: string | null;
  readonly idempotencyKey: string;
  readonly contentHash: string;
  readonly assetManifestHash: string;
  readonly accountId: string;
  readonly mode: PublishMode;
  readonly now: Date;
}

export interface AuditFilter {
  readonly taskId?: string;
  readonly action?: string;
  readonly limit?: number;
}

export interface ChatConversationInput {
  readonly conversationKey: string;
  readonly kind: ChatConversationKind;
  readonly label: string;
  readonly displayName: string;
  readonly talker: string;
  readonly accountId: string;
  readonly enabled?: boolean;
}

export interface ChatMessageInput {
  readonly messageId: string;
  readonly conversationKey: string;
  readonly memberRef: string;
  readonly senderName: string;
  readonly text: string;
  readonly sentAt: string;
  readonly isSelf: boolean;
  readonly ingestedAt: string;
  readonly expiresAt: string;
}

export interface MemberImpressionInput {
  readonly impressionId: string;
  readonly conversationKey: string;
  readonly memberRef: string;
  readonly alias: string;
  readonly displayName: string;
  readonly summary: string;
  readonly traits: readonly string[];
  readonly topics: readonly string[];
  readonly style: string;
  readonly confidence: number;
  readonly evidenceCount: number;
  readonly status: MemberImpressionStatus;
  readonly source: MemberImpressionSource;
  readonly firstSeenAt: string;
  readonly lastSeenAt: string | null;
  readonly updatedAt: string;
  readonly expiresAt: string;
}
