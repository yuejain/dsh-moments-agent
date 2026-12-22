import type {
  ApprovalChannel,
  ApprovalRecord,
  ApprovalStatus,
  AuditEventRecord,
  ChatConversationKind,
  ChatConversationRecord,
  ChatMessageRecord,
  DraftRecord,
  IdeaRecord,
  ImageReviewRecord,
  ImageReviewReport,
  ImageTaskRecord,
  ImageTaskStatus,
  MediaAssetRecord,
  MemberImpressionRecord,
  MemberImpressionSource,
  MemberImpressionStatus,
  MomentState,
  PublishAttemptRecord,
  PublishAttemptState,
  PublishedPostRecord,
  PublishMode,
  PublishVerification,
  RiskFlag,
  SourceType,
  TaskRecord,
  Visibility,
} from '../../domain/types.js';

export function str(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  return typeof value === 'string' ? value : String(value ?? '');
}

export function nstr(row: Record<string, unknown>, key: string): string | null {
  const value = row[key];
  return typeof value === 'string' ? value : null;
}

export function nnum(row: Record<string, unknown>, key: string): number | null {
  const value = row[key];
  return typeof value === 'number' ? value : null;
}

export function num(row: Record<string, unknown>, key: string): number {
  return nnum(row, key) ?? 0;
}

export function bool(row: Record<string, unknown>, key: string): boolean {
  return num(row, key) !== 0;
}

export function json<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string') return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function mapTask(row: Record<string, unknown>): TaskRecord {
  return {
    taskId: str(row, 'task_id'),
    state: str(row, 'state') as MomentState,
    ideaId: nstr(row, 'idea_id'),
    draftId: nstr(row, 'draft_id'),
    visibility: (nstr(row, 'visibility') ?? 'PUBLIC') as Visibility,
    contentHash: nstr(row, 'content_hash'),
    assetManifestHash: nstr(row, 'asset_manifest_hash'),
    accountId: nstr(row, 'account_id'),
    approvalId: nstr(row, 'approval_id'),
    errorCode: nstr(row, 'error_code'),
    errorMessage: nstr(row, 'error_message'),
    createdAt: str(row, 'created_at'),
    updatedAt: str(row, 'updated_at'),
  };
}

export function mapIdea(row: Record<string, unknown>): IdeaRecord {
  return {
    ideaId: str(row, 'idea_id'),
    taskId: str(row, 'task_id'),
    topic: str(row, 'topic'),
    motivation: str(row, 'motivation'),
    sourceType: str(row, 'source_type') as SourceType,
    sourceEvidence: str(row, 'source_evidence'),
    noveltyScore: num(row, 'novelty_score'),
    personaScore: num(row, 'persona_score'),
    relevanceScore: num(row, 'relevance_score'),
    riskFlags: json<RiskFlag[]>(row.risk_flags, []),
    createdAt: str(row, 'created_at'),
  };
}

export function mapDraft(row: Record<string, unknown>): DraftRecord {
  return {
    draftId: str(row, 'draft_id'),
    taskId: str(row, 'task_id'),
    ideaId: str(row, 'idea_id'),
    version: num(row, 'version'),
    text: str(row, 'text'),
    tone: str(row, 'tone'),
    createdAt: str(row, 'created_at'),
    updatedAt: str(row, 'updated_at'),
  };
}

export function mapImageTask(row: Record<string, unknown>): ImageTaskRecord {
  return {
    imageTaskId: str(row, 'image_task_id'),
    draftId: str(row, 'draft_id'),
    taskId: str(row, 'task_id'),
    prompt: str(row, 'prompt'),
    negativePrompt: str(row, 'negative_prompt'),
    aspectRatio: str(row, 'aspect_ratio'),
    resolution: str(row, 'resolution'),
    styleProfile: str(row, 'style_profile'),
    provider: str(row, 'provider') as ImageTaskRecord['provider'],
    status: str(row, 'status') as ImageTaskStatus,
    requiresUserAction: bool(row, 'requires_user_action'),
    attempts: num(row, 'attempts'),
    lastError: nstr(row, 'last_error'),
    createdAt: str(row, 'created_at'),
    updatedAt: str(row, 'updated_at'),
    expiresAt: str(row, 'expires_at'),
  };
}

export function mapAsset(row: Record<string, unknown>): MediaAssetRecord {
  return {
    assetId: str(row, 'asset_id'),
    sha256: str(row, 'sha256'),
    path: str(row, 'path'),
    mime: str(row, 'mime'),
    width: num(row, 'width'),
    height: num(row, 'height'),
    bytes: num(row, 'bytes'),
    source: str(row, 'source') as MediaAssetRecord['source'],
    license: str(row, 'license'),
    prompt: str(row, 'prompt'),
    provider: str(row, 'provider'),
    model: str(row, 'model'),
    imageTaskId: nstr(row, 'image_task_id'),
    perceptualHash: nstr(row, 'perceptual_hash'),
    createdAt: str(row, 'created_at'),
  };
}

export function mapReview(row: Record<string, unknown>): ImageReviewRecord {
  return {
    assetId: str(row, 'asset_id'),
    passed: bool(row, 'passed'),
    flags: json<RiskFlag[]>(row.flags, []),
    report: json<ImageReviewReport>(row.report, {
      exists: false,
      signatureMime: null,
      declaredMime: '',
      mimeMatched: false,
      width: 0,
      height: 0,
      aspectRatio: 0,
      bytes: 0,
      sha256: '',
      perceptualHash: null,
      nearDuplicateOf: null,
      relevantToText: null,
      qualityScore: 0,
      notes: [],
    }),
    reviewedAt: str(row, 'reviewed_at'),
  };
}

export function mapApproval(row: Record<string, unknown>): ApprovalRecord {
  return {
    approvalId: str(row, 'approval_id'),
    taskId: str(row, 'task_id'),
    ownerId: str(row, 'owner_id'),
    contentHash: str(row, 'content_hash'),
    assetManifestHash: str(row, 'asset_manifest_hash'),
    visibility: str(row, 'visibility') as Visibility,
    accountId: str(row, 'account_id'),
    nonce: str(row, 'nonce'),
    status: str(row, 'status') as ApprovalStatus,
    channel: str(row, 'channel') as ApprovalChannel,
    createdAt: str(row, 'created_at'),
    expiresAt: str(row, 'expires_at'),
    decidedAt: nstr(row, 'decided_at'),
    consumedAt: nstr(row, 'consumed_at'),
  };
}

export function mapAttempt(row: Record<string, unknown>): PublishAttemptRecord {
  return {
    attemptId: str(row, 'attempt_id'),
    taskId: str(row, 'task_id'),
    approvalId: nstr(row, 'approval_id'),
    idempotencyKey: str(row, 'idempotency_key'),
    contentHash: str(row, 'content_hash'),
    assetManifestHash: str(row, 'asset_manifest_hash'),
    accountId: str(row, 'account_id'),
    state: str(row, 'state') as PublishAttemptState,
    mode: str(row, 'mode') as PublishMode,
    createdAt: str(row, 'created_at'),
    updatedAt: str(row, 'updated_at'),
    screenshotPath: nstr(row, 'screenshot_path'),
    verification: json<PublishVerification | null>(row.verification, null),
    errorCode: nstr(row, 'error_code'),
  };
}

export function mapPublished(row: Record<string, unknown>): PublishedPostRecord {
  return {
    postId: str(row, 'post_id'),
    taskId: str(row, 'task_id'),
    attemptId: str(row, 'attempt_id'),
    text: str(row, 'text'),
    visibility: str(row, 'visibility') as Visibility,
    accountId: str(row, 'account_id'),
    contentHash: str(row, 'content_hash'),
    publishedAt: str(row, 'published_at'),
    verified: bool(row, 'verified'),
  };
}

export function mapAudit(row: Record<string, unknown>): AuditEventRecord {
  return {
    eventId: str(row, 'event_id'),
    at: str(row, 'at'),
    actor: str(row, 'actor'),
    action: str(row, 'action'),
    taskId: nstr(row, 'task_id'),
    previousState: nstr(row, 'previous_state'),
    nextState: nstr(row, 'next_state'),
    reason: str(row, 'reason'),
    metadata: json<Record<string, unknown>>(row.metadata, {}),
  };
}

export function mapChatConversation(row: Record<string, unknown>): ChatConversationRecord {
  return {
    conversationKey: str(row, 'conversation_key'),
    kind: str(row, 'kind') as ChatConversationKind,
    label: str(row, 'label'),
    displayName: str(row, 'display_name'),
    talker: str(row, 'talker'),
    accountId: str(row, 'account_id'),
    enabled: bool(row, 'enabled'),
    lastSyncedAt: nstr(row, 'last_synced_at'),
    lastMessageAt: nstr(row, 'last_message_at'),
    createdAt: str(row, 'created_at'),
    updatedAt: str(row, 'updated_at'),
  };
}

export function mapChatMessage(row: Record<string, unknown>): ChatMessageRecord {
  return {
    messageId: str(row, 'message_id'),
    conversationKey: str(row, 'conversation_key'),
    memberRef: str(row, 'member_ref'),
    senderName: str(row, 'sender_name'),
    text: str(row, 'text'),
    sentAt: str(row, 'sent_at'),
    isSelf: bool(row, 'is_self'),
    ingestedAt: str(row, 'ingested_at'),
    expiresAt: str(row, 'expires_at'),
  };
}

export function mapMemberImpression(row: Record<string, unknown>): MemberImpressionRecord {
  return {
    impressionId: str(row, 'impression_id'),
    conversationKey: str(row, 'conversation_key'),
    memberRef: str(row, 'member_ref'),
    alias: str(row, 'alias'),
    displayName: str(row, 'display_name'),
    summary: str(row, 'summary'),
    traits: json<string[]>(row.traits, []),
    topics: json<string[]>(row.topics, []),
    style: str(row, 'style'),
    confidence: num(row, 'confidence'),
    evidenceCount: num(row, 'evidence_count'),
    status: str(row, 'status') as MemberImpressionStatus,
    source: str(row, 'source') as MemberImpressionSource,
    firstSeenAt: str(row, 'first_seen_at'),
    lastSeenAt: nstr(row, 'last_seen_at'),
    updatedAt: str(row, 'updated_at'),
    expiresAt: str(row, 'expires_at'),
  };
}
