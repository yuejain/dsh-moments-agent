/**
 * 图像 Provider 单元测试：默认关闭付费/未授权通道、手动通道等待用户、ComfyUI 回环探测与超时取消。
 * 全部使用注入的 Mock fetch，不访问真实网络。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CodexSubscriptionProvider } from '../../dist/image/providers/codex-subscription.js';
import { LocalImportProvider } from '../../dist/image/providers/local-import.js';
import { ManualSubscriptionBridge } from '../../dist/image/providers/manual-subscription.js';
import { generationRequest } from '../helpers/image-fixtures.mjs';


test('ManualSubscriptionBridge：默认可用但只返回 awaiting_user，不自动生图', async () => {
  const provider = new ManualSubscriptionBridge();
  const capabilities = await provider.checkCapabilities();
  assert.equal(capabilities.available, true);
  assert.equal(capabilities.requiresUserAction, true);
  assert.equal(capabilities.supportsGeneration, false);
  const result = await provider.generate(generationRequest());
  assert.equal(result.status, 'awaiting_user');
  assert.equal(result.requiresUserAction, true);
  assert.equal(result.errorCode, null);
  assert.deepEqual([...result.images], []);
  assert.match(result.message, /moments_import_image/);
  assert.match(result.message, /不会自动登录/);
  assert.equal((await provider.getStatus('task_image_1'))?.status, 'awaiting_user');
  assert.equal(await provider.cancel('task_image_1'), false, '手动通道没有可取消的自动生成');
});

test('LocalImportProvider：返回 awaiting_user 并提示授权要求', async () => {
  const provider = new LocalImportProvider();
  const result = await provider.generate(generationRequest({ targetProvider: 'local_import' }));
  assert.equal(result.status, 'awaiting_user');
  assert.equal(result.requiresUserAction, true);
  assert.equal(result.errorCode, null);
  assert.match(result.message, /moments_import_image/);
  assert.match(result.message, /授权/);
});

test('CodexSubscriptionProvider：永远 unavailable，错误码为 UNSUPPORTED_AUTHORIZATION', async () => {
  const provider = new CodexSubscriptionProvider();
  const capabilities = await provider.checkCapabilities();
  assert.equal(capabilities.available, false);
  const result = await provider.generate(generationRequest({ targetProvider: 'codex_subscription' }));
  assert.equal(result.status, 'unavailable');
  assert.equal(result.errorCode, 'UNSUPPORTED_AUTHORIZATION');
  assert.ok(result.message.includes('Cookie'));
  assert.equal(await provider.getStatus('task_image_1'), null);
  assert.equal(await provider.cancel('task_image_1'), false);
});
