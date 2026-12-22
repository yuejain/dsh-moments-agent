import { createHash } from 'node:crypto';
import type { OwnerMessage } from '../adapters/types.js';
import { assertOwnerIdentity, parseOwnerCommand } from '../approval/owner-channels.js';
import { MomentsError } from '../domain/result.js';
import type { RuntimeContext } from './bootstrap.js';
import { iso } from './policy.js';


/** 处理一批消息（测试可直接调用）；返回处理摘要。 */
export async function processOwnerMessages(ctx: RuntimeContext, messages: readonly OwnerMessage[]): Promise<{ handled: number; ignored: number; }> {
  if (ctx.commandRunning) return { handled: 0, ignored: messages.length };
  ctx.commandRunning = true;
  try { return await runOwnerMessages(ctx, messages); }
  finally { ctx.commandRunning = false; }
}

export async function runOwnerMessages(ctx: RuntimeContext, messages: readonly OwnerMessage[]): Promise<{ handled: number; ignored: number; }> {
  const sorted = [...messages].sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
  let handled = 0;
  let ignored = 0;
  const expectedAccount = await ctx.api.resolveAccountId();
  // 暂停/恢复优先于其他命令。
  for (const message of sorted) {
    const parsed = parseOwnerCommand(message.text);
    if (parsed === null || (parsed.command !== 'pause' && parsed.command !== 'resume')) continue;
    const key = `${message.messageId}:${message.receivedAt}`;
    if (ctx.seenCommandIds.has(key)) continue;
    try {
      assertOwnerIdentity(message, { ownerWxid: ctx.deps.config.wechatAgent.ownerWxid, accountId: expectedAccount }, ctx.deps.logger);
      if (!ctx.deps.store.claimOwnerCommand(createHash('sha256').update(`${message.accountId}:${key}`).digest('hex'))) continue;
      ctx.api.controlAction(parsed.command === 'pause' ? 'pause' : 'resume', '所有者微信命令');
      ctx.seenCommandIds.add(key);
      handled += 1;
    } catch {
      ignored += 1;
    }
  }
  for (const message of sorted) {
    const key = `${message.messageId}:${message.receivedAt}`;
    if (ctx.seenCommandIds.has(key)) continue;
    const parsed = parseOwnerCommand(message.text);
    if (parsed === null) {
      ignored += 1;
      continue;
    }
    if (parsed.command === 'pause' || parsed.command === 'resume') {
      // 已由第一轮优先处理；此处不重复执行，避免身份校验失败后二次尝试。
      ignored += 1;
      continue;
    }
    try {
      assertOwnerIdentity(message, { ownerWxid: ctx.deps.config.wechatAgent.ownerWxid, accountId: expectedAccount }, ctx.deps.logger);
      if (!ctx.deps.store.claimOwnerCommand(createHash('sha256').update(`${message.accountId}:${key}`).digest('hex'))) continue;
      await executeOwnerCommand(ctx, parsed.command, parsed.args);
      ctx.seenCommandIds.add(key);
      ctx.lastCommandAt = message.receivedAt;
      handled += 1;
    } catch (error) {
      ctx.deps.store.appendAudit({
        at: iso(ctx),
        actor: 'owner',
        action: 'owner_command_failed',
        taskId: null,
        previousState: null,
        nextState: null,
        reason: `${parsed.command}: ${error instanceof Error ? error.message : 'unknown'}`,
        metadata: {},
      });
      ignored += 1;
    }
  }
  return { handled, ignored };
}

export async function executeOwnerCommand(ctx: RuntimeContext, command: string, args: readonly string[]): Promise<void> {
  const send = async (text: string): Promise<void> => {
    try {
      await ctx.deps.ownerChannel.sendText(text);
    } catch (error) {
      ctx.deps.logger.warn('所有者命令回复发送失败', { error: error instanceof Error ? error.message : 'unknown' });
    }
  };
  switch (command) {
    case 'status': {
      const status = await ctx.api.status();
      await send(
        [
          '【Moments 状态】',
          `暂停：${status.control.paused ? '是' : '否'}；Kill Switch：${status.control.killSwitch ? '是' : '否'}`,
          `发布模式：${status.control.effectivePublishMode}`,
          `未结束任务：${status.openTasks.length}；待审批：${status.pendingApprovals.length}`,
          status.accountId === null ? '账号：未确认' : `账号：${status.accountId}`,
        ].join('\n'),
      );
      return;
    }
    case 'preview': {
      const taskId = args[0];
      if (taskId === undefined) throw new MomentsError('INVALID_INPUT', '用法：/moments preview <taskId>');
      const preview = await ctx.api.preview(taskId);
      await send(
        [
          '【朋友圈预览】',
          `任务：${preview.taskId}`,
          `状态：${preview.state}`,
          `可见：${preview.visibility}`,
          `指纹：${preview.contentHash.slice(0, 16)}…`,
          `图片：${preview.assetsCount} 张`,
          preview.warnings.length === 0 ? '' : `提示：${preview.warnings.join('；')}`,
          '',
          preview.text.slice(0, 500),
        ]
          .filter((line) => line !== '')
          .join('\n'),
      );
      return;
    }
    case 'approve':
    case 'reject': {
      const approvalId = args[0];
      if (approvalId === undefined) throw new MomentsError('INVALID_INPUT', '缺少审批 ID');
      ctx.api.decideApproval(approvalId, command === 'approve' ? 'approve' : 'reject', 'wechat_owner');
      await send(command === 'approve' ? `已批准审批 ${approvalId}。请在管理页/工具中完成准备与发表授权。` : `已拒绝审批 ${approvalId}。`);
      return;
    }
    case 'pause':
      ctx.api.controlAction('pause', '所有者微信命令');
      await send('已暂停：不会创建新的发布任务，也不会执行新的 GUI 发表。');
      return;
    case 'resume':
      ctx.api.controlAction('resume', '所有者微信命令');
      await send('已恢复。');
      return;
    case 'cancel': {
      const taskId = args[0];
      if (taskId === undefined) throw new MomentsError('INVALID_INPUT', '用法：/moments cancel <taskId>');
      await ctx.api.cancelTask(taskId, '所有者微信命令', 'owner');
      await send(`已取消任务 ${taskId}。`);
      return;
    }
    case 'history': {
      const history = await ctx.api.history(5);
      await send(
        ['【最近发布】', ...history.published.map((post) => `- ${post.publishedAt.slice(0, 10)} ${post.text.slice(0, 40)}`)].join('\n'),
      );
      return;
    }
    case 'image':
      await send('图片导入请使用 moments_import_image 工具（本地路径或 base64），或把图片放进 data/imports 后由所有者确认导入。不会自动关联最近收到的任意图片。');
      return;
    case 'draft': {
      const result = await ctx.api.generateDraftWorkflow(args.length ? { topic: args.join(' ').slice(0, 120) } : {});
      await send(result.silent ? `本次选择沉默：${String(result.reason)}` : `草稿已生成并审核，任务：${String(result.taskId)}。请查看审批预览。`);
      return;
    }
    case 'help':
    default:
      await send('可用命令：status / preview <taskId> / approve <approvalId> / reject <approvalId> / pause / resume / cancel <taskId> / history / image');
  }
}
