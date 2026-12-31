import assert from 'node:assert/strict';
import test from 'node:test';
import { request } from '../../client/web/modules/api.js';

test('Simultaneous panel reads share one request but a save forces its own read-back', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', (_, opts) => new Promise(resolve => {
    requests.push({ method: opts.method, finish: data => resolve(Response.json({ ok: true, data })) });
  }));
  const first = request('/model');
  const firstAgain = request('/model');
  assert.equal(first, firstAgain);
  const save = request('/model', { method: 'POST', body: { provider: 'local' } });
  requests[1].finish('saved');
  await save;
  const checked = request('/model');
  assert.notEqual(checked, first);
  requests[0].finish('old');
  assert.equal(await first, 'old');
  assert.equal(request('/model'), checked);
  requests[2].finish('new');
  assert.equal(await checked, 'new');
  assert.deepEqual(requests.map(r => r.method), ['GET', 'POST', 'GET']);
});
