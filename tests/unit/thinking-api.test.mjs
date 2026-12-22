import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ThinkingApi } from '../../dist/brain/thinking-api.js';

test('external creative requests exclude host instructions and tools for both stages', async t => {
  const settings = new Map();
  const service = new ThinkingApi({
    getSetting: key => settings.get(key), setSetting: (key, value) => settings.set(key, value),
  }, { DEEPSEEK_API_KEY: 'test-key' }, 5000, 1000);
  assert.equal(service.selected(), 'dsh');
  await service.select('deepseek');
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    urls.push(url);
    const payload = JSON.parse(options.body);
    assert.deepEqual(payload.messages, [{ role: 'user', content: 'brief only' }]);
    assert.equal(payload.tools, undefined);
    assert.equal(payload.tool_choice, undefined);
    assert.equal(options.redirect, 'error');
    return Response.json({ choices: [{ message: { content: 'OK', reasoning_content: 'internal' } }] });
  });
  for (const purpose of ['idea', 'compose']) {
    const result = await service.complete('deepseek', { purpose, system: 'host tool instructions',
      messages: [{role: 'user', content: 'local context'}], creativePrompt: 'brief only' });
    assert.equal(result.text, 'OK');
  }
  await assert.rejects(service.complete('deepseek', { purpose: 'review', creativePrompt: 'brief only', messages: [] }));
  assert.deepEqual(urls, Array(2).fill('https://api.deepseek.com/chat/completions'));
});
