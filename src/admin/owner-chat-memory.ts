import type { MomentsRuntime } from '../runtime.js';

/**
   * 所有者视图脱敏：服务层记录含原始 talker / accountId，管理 API 只回传页面需要的字段。
   * 真实昵称（displayName）仍返回，因为管理页需要让所有者辨认会话；但它只在本机回环 + 令牌下可见。
   */
export function ownerChatMemoryView(runtime: MomentsRuntime): {
  enabled: boolean;
  settings: ReturnType<MomentsRuntime['chatMemoryView']>['settings'];
  stats: ReturnType<MomentsRuntime['chatMemoryView']>['stats'];
  conversations: {
    conversation: {
      conversationKey: string;
      kind: 'group' | 'private';
      label: string;
      displayName: string;
      enabled: boolean;
      lastSyncedAt: string | null;
      lastMessageAt: string | null;
      createdAt: string;
      updatedAt: string;
    };
    members: ReturnType<MomentsRuntime['chatMemoryView']>['conversations'][number]['members'];
  }[];
} {
  const view = runtime.chatMemoryView();
  return {
    enabled: view.enabled,
    settings: view.settings,
    stats: view.stats,
    conversations: view.conversations.map(({ conversation, members }) => ({
      conversation: {
        conversationKey: conversation.conversationKey,
        kind: conversation.kind,
        label: conversation.label,
        displayName: conversation.displayName,
        enabled: conversation.enabled,
        lastSyncedAt: conversation.lastSyncedAt,
        lastMessageAt: conversation.lastMessageAt,
        createdAt: conversation.createdAt,
        updatedAt: conversation.updatedAt,
      },
      members,
    })),
  };
}
