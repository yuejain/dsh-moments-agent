import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LocalGenerationProvider } from '../../dist/image/providers/local-generation.js';
import { blockedPreflight, comfyMock, generationRequest } from '../helpers/image-fixtures.mjs';

test('LocalGeneration：预检拒绝缺失节点、资源未知、内存不足及繁忙/异常队列且不提交', async () => {
  const scenarios = [
    [{ missingNode: 'VAEDecode' }, /VAEDecode/],
    [{ stats: {} }, /内存/],
    [{ stats: { system: { ram_free: 100 } } }, /512 MiB/],
    [{ stats: { system: { ram_free: 8 * 1024 ** 3 }, devices: [] } }, /设备/],
    [{ queue: {} }, /队列状态未知/],
    [{ queue: { queue_running: [{}], queue_pending: Array(7).fill({}) } }, /队列繁忙/],
    [{ queueDown: true }, /HTTP 503/],
  ];
  for (const [options, reason] of scenarios) {
    const mock = comfyMock(options);
    const provider = new LocalGenerationProvider({ fetch: mock.fetch });
    const result = await provider.generate(generationRequest());
    assert.equal(result.status, 'unavailable');
    assert.match(result.message, reason);
    assert.ok(!mock.calls.some(call => call.method === 'POST'), '预检失败不能提交任务');
  }
});

test('LocalGeneration：非回环地址直接不可用', async () => {
  const mock = comfyMock();
  const provider = new LocalGenerationProvider({ baseUrl: 'http://10.0.0.5:8188', fetch: mock.fetch });
  const capabilities = await provider.checkCapabilities();
  assert.equal(capabilities.available, false);
  assert.ok(capabilities.reasons.some((reason) => reason.includes('回环')));
  const result = await provider.generate(generationRequest());
  assert.equal(result.status, 'unavailable');
  assert.equal(result.errorCode, 'IMAGE_PROVIDER_UNAVAILABLE');
});

test('LocalGeneration：DSH_MOMENTS_COMFYUI_URL 覆盖默认地址，且只允许回环', async () => {
  const mock = comfyMock();
  const provider = new LocalGenerationProvider({
    env: { DSH_MOMENTS_COMFYUI_URL: 'http://127.0.0.1:9999' },
    fetch: mock.fetch,
  });
  const capabilities = await provider.checkCapabilities();
  assert.equal(capabilities.available, true);
  assert.ok(mock.calls.every((call) => call.url.startsWith('http://127.0.0.1:9999')), '请求必须发往覆盖后的回环地址');

  const bad = new LocalGenerationProvider({ env: { DSH_MOMENTS_COMFYUI_URL: 'http://192.168.1.2:8188' }, fetch: mock.fetch });
  assert.equal((await bad.checkCapabilities()).available, false);
});

test('LocalGeneration：模型不可用时返回 unavailable，不提交生成', async () => {
  const mock = comfyMock({ checkpoints: [] });
  const provider = new LocalGenerationProvider({ baseUrl: 'http://127.0.0.1:8188', fetch: mock.fetch });
  const capabilities = await provider.checkCapabilities();
  assert.equal(capabilities.available, false);
  const result = await provider.generate(generationRequest());
  assert.equal(result.status, 'unavailable');
  assert.ok(!mock.calls.some((call) => call.url.endsWith('/prompt')), '模型不可用时不得提交工作流');
});

test('LocalGeneration：ComfyUI 连接失败时返回 unavailable', async () => {
  const mock = comfyMock({ systemStatsDown: true });
  const provider = new LocalGenerationProvider({ baseUrl: 'http://127.0.0.1:8188', fetch: mock.fetch });
  const result = await provider.generate(generationRequest());
  assert.equal(result.status, 'unavailable');
  assert.match(result.message, /ComfyUI/);
});

test('LocalGeneration：submit + 轮询 /history + 下载 /view 的最小生成路径', async () => {
  const mock = comfyMock();
  const provider = new LocalGenerationProvider({
    baseUrl: 'http://127.0.0.1:8188',
    fetch: mock.fetch,
    sleep: async () => {},
    pollIntervalMs: 10,
    timeoutMs: 2_000,
  });
  const result = await provider.generate(generationRequest());
  assert.equal(result.status, 'ready');
  assert.equal(result.errorCode, null);
  assert.equal(result.model, 'sd15.safetensors');
  assert.equal(result.images.length, 1);
  assert.equal(result.images[0].mime, 'image/png');
  assert.equal(result.images[0].license, 'generated-local');
  assert.ok(mock.calls.some((call) => call.url.endsWith('/prompt') && call.method === 'POST'));
  assert.ok(mock.calls.some((call) => call.url.includes('/history/')));
  assert.ok(mock.calls.some((call) => call.url.includes('/view?filename=out-1.png')));
  assert.equal((await provider.getStatus('task_image_1'))?.status, 'ready');
});

test('LocalGeneration：工作流被拒绝时返回 unavailable', async () => {
  const mock = comfyMock({ rejectPrompt: true });
  const provider = new LocalGenerationProvider({
    baseUrl: 'http://127.0.0.1:8188',
    fetch: mock.fetch,
    sleep: async () => {},
    pollIntervalMs: 10,
  });
  const result = await provider.generate(generationRequest());
  assert.equal(result.status, 'unavailable');
  assert.equal(result.errorCode, 'COMFYUI_WORKFLOW_REJECTED');
});

test('LocalGeneration：轮询超时返回 failed + COMFYUI_TIMEOUT', async () => {
  const mock = comfyMock({ history: [{}] });
  const provider = new LocalGenerationProvider({
    baseUrl: 'http://127.0.0.1:8188',
    fetch: mock.fetch,
    sleep: async () => {},
    pollIntervalMs: 10,
    timeoutMs: 1_000,
  });
  const result = await provider.generate(generationRequest());
  assert.equal(result.status, 'failed');
  assert.equal(result.errorCode, 'COMFYUI_TIMEOUT');
});

test('LocalGeneration：AbortSignal 取消返回 cancelled', async () => {
  const mock = comfyMock({ history: [{}] });
  const provider = new LocalGenerationProvider({
    baseUrl: 'http://127.0.0.1:8188',
    fetch: mock.fetch,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    pollIntervalMs: 30,
    timeoutMs: 2_000,
  });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 80);
  const result = await provider.generate(generationRequest({ signal: controller.signal }));
  assert.equal(result.status, 'cancelled');
  assert.equal(result.errorCode, 'CANCELLED');
});

test('LocalGeneration：provider.cancel 可中止进行中的生成', async () => {
  const mock = comfyMock({ history: [{}] });
  const provider = new LocalGenerationProvider({
    baseUrl: 'http://127.0.0.1:8188',
    fetch: mock.fetch,
    pollIntervalMs: 30,
    timeoutMs: 2_000,
  });
  const pending = provider.generate(generationRequest({ taskId: 'task_cancel_me' }));
  setTimeout(() => {
    void provider.cancel('task_cancel_me');
  }, 100);
  const result = await pending;
  assert.equal(result.status, 'cancelled');
});

test('LocalGeneration：预检期间同任务并发只允许提交一次', async () => {
  const mock = blockedPreflight();
  const provider = new LocalGenerationProvider({ fetch: mock.fetch, sleep: async () => {} });
  const first = provider.generate(generationRequest());
  const second = provider.generate(generationRequest());
  mock.release();
  const results = await Promise.all([first, second]);
  assert.equal(results[0].status, 'ready');
  assert.equal(results[1].errorCode, 'CONFLICT');
  assert.equal(mock.calls.filter(call => call.method === 'POST').length, 1);
});

test('LocalGeneration：外部取消发生在预检期间也不能提交', async () => {
  const mock = blockedPreflight();
  const provider = new LocalGenerationProvider({ fetch: mock.fetch, sleep: async () => {} });
  const controller = new AbortController();
  const pending = provider.generate(generationRequest({ signal: controller.signal }));
  controller.abort();
  mock.release();
  assert.equal((await pending).status, 'cancelled');
  assert.equal(mock.calls.filter(call => call.method === 'POST').length, 0);
});

test('LocalGeneration：provider.cancel 覆盖预检且完成清理前仍禁止重入', async () => {
  const mock = blockedPreflight();
  const provider = new LocalGenerationProvider({ fetch: mock.fetch, sleep: async () => {} });
  const pending = provider.generate(generationRequest());
  const cancelled = await provider.cancel('task_image_1');
  const duplicate = provider.generate(generationRequest());
  mock.release();
  const results = await Promise.all([pending, duplicate]);
  assert.equal(cancelled, true);
  assert.equal(results[0].status, 'cancelled');
  assert.equal(results[1].errorCode, 'CONFLICT');
  assert.equal(mock.calls.filter(call => call.method === 'POST').length, 0);
});
