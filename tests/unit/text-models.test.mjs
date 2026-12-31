import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { withDraftCredentials } from '../../dist/brain/text-credentials.js';
import { ThinkingApi } from '../../dist/brain/thinking-api.js';

function make(settings = new Map(), env = {}) {
  return new ThinkingApi({
    getSetting: k => settings.get(k),
    setSetting: (k, v) => settings.set(k, v),
  }, env, 10000, 2048);
}

const signal = new AbortController().signal;
const request = { purpose: 'compose', messages: [{ role: 'user', content: 'unrelated' }],
  creativePrompt: 'write a line', system: 'private context', tools: ['do not send'] };

test('Preview calls use the unsaved model and key. The saved choice and host prompt stay private', async t => {
  const store = new Map();
  const service = make(store, { OPENAI_API_KEY: 'different-from-form' });
  const apiKey = randomUUID();
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(url);
    assert.equal(options.headers.Authorization, 'Bearer ' + apiKey);
    if (options.method === 'GET') return Response.json({ data: [{ id: 'test/v3' }, { id: apiKey }, { id: 'test/v3' }] });
    assert.deepEqual(JSON.parse(options.body).input, [{ role: 'user', content: 'Return only the word OK.' }]);
    return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }] });
  });
  const form = { provider: 'openai', apiKey, model: 'test/v3' };
  assert.deepEqual(await service.models(form, signal), { models: ['test/v3'] });
  assert.equal((await service.probe(form, signal)).model, form.model);
  assert.equal(store.size, 0);
  assert.equal(service.view().active, 'dsh');
  assert.deepEqual(calls, ['https://api.openai.com/v1/models', 'https://api.openai.com/v1/responses']);
});

test('Claude Messages keeps user content only, ignores thinking and does not return error bodies', async t => {
  const secret = randomUUID();
  const service = make(new Map(), { ANTHROPIC_API_KEY: secret });
  await service.select({ provider: 'anthropic', model: 'claude-any' });
  const fail = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.anthropic.com/v1/messages');
    assert.equal(options.headers['x-api-key'], secret);
    assert.deepEqual(JSON.parse(options.body), { model: 'claude-any', messages: [{role:'user', content:'write a line'}], max_tokens:2048 });
    return Response.json({ content: [{type: 'thinking', thinking: 'private'}, {type:'text',text:'output'}] });
  });
  assert.equal((await service.complete('anthropic',request)).text,'output');
  fail.mock.mockImplementation(async () => new Response(secret,{status:401}));
  await assert.rejects(service.probe('anthropic', signal), e => e.message.includes('401') && !e.message.includes(secret));
  assert.ok(!JSON.stringify(service.view()).includes(secret));
});

test('Custom APIs allow local keyless servers. A preset credential cannot be redirected', async t => {
  const service = make(new Map(), { GEMINI_API_KEY: 'original-secret' });
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    urls.push(url);
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, undefined);
    return Response.json({ choices: [{ message: { content: 'text' } }] });
  });
  await assert.rejects(service.probe({provider:'gemini', baseUrl:'https://other.invalid/v1'},signal));
  for (const baseUrl of ['http://other.invalid/v1','https://bad:pass@example.org','https://example.org?key=a','file:///tmp']) {
    await assert.rejects(service.models({provider:'custom',baseUrl},signal));
  }
  await assert.rejects(service.select({provider:'__proto__'}));
  await service.select({provider:'custom', baseUrl:'http://localhost:9000/v1/chat/completions/', model:'llama3.2:latest'});
  assert.equal((await service.complete('custom',request)).text,'text');
  assert.deepEqual(urls,['http://localhost:9000/v1/chat/completions']);
});

test('Windows vault round trip keeps the API key encrypted, scoped and replaceable',
  {skip:process.platform !== 'win32',timeout:60000},async t => {
    const store = new Map();
    const key = randomUUID();
    const form = {provider:'custom', baseUrl:'https://text.example.org/v1',model:'text-model'};
    await make(store).select({...form,apiKey:key});
    const service = make(store);
    const transmitted = [];
    t.mock.method(globalThis,'fetch',async (url, opts)=>{
      transmitted.push([url,opts.headers.Authorization]);
      return Response.json({choices:[{message:{content:'passed'}}]});
    });
    assert.ok(!JSON.stringify([...store.values(), service.view()]).includes(key));
    assert.equal(service.selected(),'custom');
    await service.select({...form, apiKey:'',model:'text-model-v2'});
    assert.equal((await service.complete('custom',request)).model,'text-model-v2');
    await assert.rejects(service.models({...form,baseUrl:'https://different.example.org/v1'},signal));
    await assert.rejects(service.probe({...form,protocol:'responses'},signal));
    assert.equal(transmitted.length,1);
    assert.equal(transmitted[0][1],'Bearer '+key);
    const next = randomUUID();
    await withDraftCredentials(async () => {
      await service.complete('custom', { ...request, purpose: 'idea' });
      await service.select({ ...form, apiKey: next });
      await service.complete('custom', request);
      await assert.rejects(service.probe({ ...form, baseUrl: 'https://other.example.org/v1' }, signal));
    });
    assert.equal(transmitted[1][1], 'Bearer ' + key);
    assert.equal(transmitted[2][1], 'Bearer ' + next);
    await service.select('dsh');
    service.forget('custom');
    await assert.rejects(service.select('custom'));
    assert.equal(service.selected(),'dsh');
  });
