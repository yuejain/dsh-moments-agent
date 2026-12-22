import { sha256Hex } from '../../domain/ids.js';

/** `conversation_key`：sha256("chat:" + accountId + ":" + talker) 前 24 位。 */
export function chatConversationKey(accountId: string, talker: string): string {
  return sha256Hex(`chat:${accountId}:${talker}`).slice(0, 24);
}

/** `member_ref`：sha256("member:" + talker + ":" + senderWxid) 前 20 位。 */
export function chatMemberRef(talker: string, senderWxid: string): string {
  return sha256Hex(`member:${talker}:${senderWxid}`).slice(0, 20);
}

/** `message_id`：sha256(conversationKey + ":" + 适配器消息 ID) 前 32 位，用于幂等去重。 */
export function chatMessageId(conversationKey: string, adapterMessageId: string): string {
  return sha256Hex(`${conversationKey}:${adapterMessageId}`).slice(0, 32);
}
