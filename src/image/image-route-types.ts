import type { ImageProvider, Logger } from '../adapters/types.js';
import type { ImagesConfig } from '../config.js';
import type { ImageProviderKind, ImageTaskStatus, MediaAssetRecord } from '../domain/types.js';
import type { MomentsStore } from '../storage/store.js';
import type { AssetStore } from './asset-store.js';
import type { ImageHttpFetch } from './providers/index.js';

export interface ImageRouterOptions {
  readonly store: MomentsStore;
  readonly assetStore: AssetStore;
  readonly images: ImagesConfig;
  /** 可注入的 Provider 集合（测试 / 高级集成）；省略时按工厂创建全量 Provider。 */
  readonly providers?: ReadonlyMap<string, ImageProvider>;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetch?: ImageHttpFetch;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly officialMaxUsd?: number;
  readonly officialBudgetUsd?: number;
  readonly localGenerationBaseUrl?: string;
  readonly localGenerationTimeoutMs?: number;
  readonly localGenerationPollIntervalMs?: number;
  readonly localGenerationCheckpoint?: string;
  readonly now?: () => Date;
  readonly logger?: Logger;
  /** image task 过期时间（分钟），默认 120。 */
  readonly imageTaskTtlMinutes?: number;
}

export interface ImageRouteRequest {
  readonly operation?: 'generate' | 'edit';
  readonly taskId: string;
  readonly imageTaskId?: string;
  readonly draftId?: string;
  readonly prompt: string;
  readonly negativePrompt?: string;
  readonly aspectRatio?: string;
  readonly resolution?: string;
  readonly styleProfile?: string;
  readonly referenceImages?: readonly string[];
  readonly privacyLevel?: 'public' | 'private';
  readonly maxAttempts?: number;
  /** 官方付费通道必须显式给出单次预算。 */
  readonly maxUsd?: number;
  readonly targetProvider?: ImageProviderKind;
  readonly signal?: AbortSignal;
}

export type ImageRouteStatus = 'ready' | 'awaiting_user' | 'unavailable' | 'failed' | 'cancelled';

export interface ImageRouteAttempt {
  readonly name: string;
  readonly kind: ImageProviderKind | null;
  readonly status: 'skipped' | 'unavailable' | 'awaiting_user' | 'ready' | 'failed' | 'cancelled';
  readonly errorCode: string | null;
  readonly message: string;
}

export interface ImageRouteResult {
  readonly status: ImageRouteStatus;
  readonly taskId: string;
  readonly imageTaskId: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly assetIds: readonly string[];
  readonly records: readonly MediaAssetRecord[];
  readonly requiresUserAction: boolean;
  readonly errorCode: string | null;
  readonly message: string;
  readonly attempts: readonly ImageRouteAttempt[];
  readonly usageMetadata?: Record<string, unknown>;
}

export interface ImageProviderHealth {
  readonly name: string;
  readonly kind: ImageProviderKind | null;
  readonly available: boolean;
  readonly requiresUserAction: boolean;
  readonly supportsGeneration: boolean;
  readonly supportsEdit: boolean;
  readonly reasons: readonly string[];
  readonly error: string | null;
  readonly checkedAt: string;
}

export interface UpsertPatch {
  readonly status: ImageTaskStatus;
  readonly requiresUserAction: boolean;
  readonly lastError: string | null;
}
