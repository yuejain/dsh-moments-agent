import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OfficialApiImageProvider } from '../../dist/image/providers/official-api.js';
import { generationRequest, officialMock } from '../helpers/image-fixtures.mjs';

test('OfficialApi：默认关闭，永远返回 OFFICIAL_API_DISABLED 且不发网络请求', async () => {
  const mock = officialMock();
  const provider = new OfficialApiImageProvider({
    config: { officialApiEnabled: false },
    env: {},
    fetch: mock.fetch,
  });
  const capabilities = await provider.checkCapabilities();
  assert.equal(capabilities.available, false);
  const result = await provider.generate(generationRequest({ targetProvider: 'official_api' }));
  assert.equal(result.status, 'unavailable');
  assert.equal(result.errorCode, 'OFFICIAL_API_DISABLED');
  assert.equal(mock.calls.length, 0, '默认关闭时不得发出任何网络请求');
});

test('OfficialApi：缺少密钥 / 总预算 / 显式 maxUsd 时逐级拒绝', async () => {
  const mock = officialMock();
  const noKey = new OfficialApiImageProvider({
    config: { officialApiEnabled: true },
    env: {},
    fetch: mock.fetch,
    maxUsd: 1,
  });
  assert.match((await noKey.generate(generationRequest())).errorCode ?? '', /OFFICIAL_API_KEY_MISSING/);

  const noBudget = new OfficialApiImageProvider({
    config: { officialApiEnabled: true },
    env: { DSH_MOMENTS_OFFICIAL_IMAGE_API_KEY: 'test-key' },
    fetch: mock.fetch,
    maxUsd: 1,
  });
  assert.equal((await noBudget.generate(generationRequest())).errorCode, 'OFFICIAL_API_BUDGET_REQUIRED');

  const noMaxUsd = new OfficialApiImageProvider({
    config: { officialApiEnabled: true },
    env: { DSH_MOMENTS_OFFICIAL_IMAGE_API_KEY: 'test-key', DSH_MOMENTS_IMAGE_BUDGET_USD: '5' },
    fetch: mock.fetch,
  });
  assert.equal((await noMaxUsd.checkCapabilities()).available, false);
  assert.equal((await noMaxUsd.generate(generationRequest())).errorCode, 'OFFICIAL_API_BUDGET_REQUIRED');
  assert.equal(mock.calls.length, 0, '未显式授权预算时不得产生付费调用');
});

test('OfficialApi：显式启用且预算合法时才生成，并携带 Authorization', async () => {
  const mock = officialMock();
  const provider = new OfficialApiImageProvider({
    config: { officialApiEnabled: true },
    env: { DSH_MOMENTS_OFFICIAL_IMAGE_API_KEY: 'test-key', DSH_MOMENTS_IMAGE_BUDGET_USD: '5' },
    fetch: mock.fetch,
    maxUsd: 0.5,
    model: 'test-image-model',
  });
  const capabilities = await provider.checkCapabilities();
  assert.equal(capabilities.available, true);
  const result = await provider.generate(generationRequest({ targetProvider: 'official_api' }));
  assert.equal(result.status, 'ready');
  assert.equal(result.errorCode, null);
  assert.equal(result.images.length, 1);
  assert.equal(result.images[0].mime, 'image/png');
  assert.equal(result.images[0].license, 'official-api-paid');
  assert.equal(mock.calls.length, 1);
  assert.equal(mock.calls[0].url, 'https://api.openai.com/v1/images/generations');
  assert.equal(mock.calls[0].init.headers.Authorization, 'Bearer test-key');
  const body = JSON.parse(mock.calls[0].init.body);
  assert.equal(body.model, 'test-image-model');
  assert.equal(body.output_format, 'png');
});

test('OfficialApi：预算耗尽后拒绝继续付费调用', async () => {
  const mock = officialMock();
  const provider = new OfficialApiImageProvider({
    config: { officialApiEnabled: true },
    env: { DSH_MOMENTS_OFFICIAL_IMAGE_API_KEY: 'test-key', DSH_MOMENTS_IMAGE_BUDGET_USD: '1' },
    fetch: mock.fetch,
    maxUsd: 0.6,
    estimatedCostPerImageUsd: 0.6,
  });
  const first = await provider.generate(generationRequest());
  assert.equal(first.status, 'ready');
  const second = await provider.generate(generationRequest({ taskId: 'task_image_2' }));
  assert.equal(second.status, 'unavailable');
  assert.equal(second.errorCode, 'OFFICIAL_API_BUDGET_EXHAUSTED');
  assert.equal(mock.calls.length, 1);
});

test('OfficialApi：HTTP 错误与非法响应都明确失败，不伪造成功', async () => {
  const errorMock = officialMock({}, { ok: false, status: 429 });
  const provider = new OfficialApiImageProvider({
    config: { officialApiEnabled: true },
    env: { DSH_MOMENTS_OFFICIAL_IMAGE_API_KEY: 'test-key', DSH_MOMENTS_IMAGE_BUDGET_USD: '5' },
    fetch: errorMock.fetch,
    maxUsd: 0.5,
  });
  const failed = await provider.generate(generationRequest());
  assert.equal(failed.status, 'failed');
  assert.equal(failed.errorCode, 'OFFICIAL_API_REQUEST_FAILED');
  assert.deepEqual([...failed.images], []);

  const invalidMock = officialMock({ data: [{ url: 'https://example.com/x.png' }] });
  const invalid = new OfficialApiImageProvider({
    config: { officialApiEnabled: true },
    env: { DSH_MOMENTS_OFFICIAL_IMAGE_API_KEY: 'test-key', DSH_MOMENTS_IMAGE_BUDGET_USD: '5' },
    fetch: invalidMock.fetch,
    maxUsd: 0.5,
  });
  const invalidResult = await invalid.generate(generationRequest());
  assert.equal(invalidResult.status, 'failed');
  assert.equal(invalidResult.errorCode, 'OFFICIAL_API_INVALID_RESPONSE', '不接受 url 响应，避免二次请求任意主机');
});

test('OfficialApi：非 https 且非回环的端点被拒绝', async () => {
  const mock = officialMock();
  const provider = new OfficialApiImageProvider({
    config: { officialApiEnabled: true },
    env: { DSH_MOMENTS_OFFICIAL_IMAGE_API_KEY: 'test-key', DSH_MOMENTS_IMAGE_BUDGET_USD: '5' },
    fetch: mock.fetch,
    maxUsd: 0.5,
    apiBaseUrl: 'http://example.com/v1/images',
  });
  assert.equal((await provider.checkCapabilities()).available, false);
  assert.equal((await provider.generate(generationRequest())).status, 'unavailable');
  assert.equal(mock.calls.length, 0);
});

test('official edit posts the selected PNG to the edits route and enforces the request budget', async (t) => {
  const { createServer } = await import('node:http');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXioAAAAASUVORK5CYII=', 'base64');
  const calls = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({ url: req.url, body: JSON.parse(Buffer.concat(chunks)) });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const provider = new OfficialApiImageProvider({
    config: { officialApiEnabled: true }, maxUsd: 0.5, budgetUsd: 1,
    env: { DSH_MOMENTS_OFFICIAL_IMAGE_API_KEY: 'loopback-only' },
    apiBaseUrl: 'http://127.0.0.1:' + server.address().port + '/v1/images/generations',
    readReference(id) { assert.equal(id, 'asset-selected'); return png; },
  });
  const request = generationRequest({ referenceImages: ['asset-selected'], maxUsd: 0.5 });
  assert.equal((await provider.edit({ ...request, maxUsd: 0.001 })).status, 'failed');
  const result = await provider.edit(request);
  assert.equal(result.status, 'ready');
  assert.deepEqual(Buffer.from(result.images[0].bytes), png);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/v1/images/edits');
  assert.deepEqual(calls[0].body.images, [{ image_url: 'data:image/png;base64,' + png.toString('base64') }]);
});
