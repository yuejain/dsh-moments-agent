import { makePatternPng } from '../../fixtures/images/png.mjs';

export function generationRequest(overrides = {}) {
  return {
    taskId: 'task_image_1',
    prompt: '一只橘猫在窗边晒太阳',
    negativePrompt: '文字，水印',
    aspectRatio: '1:1',
    resolution: '1024x1024',
    referenceImages: [],
    styleProfile: '自然光',
    privacyLevel: 'private',
    targetProvider: 'local_generation',
    maxAttempts: 1,
    ...overrides,
  };
}

export function jsonResponse(payload, init = {}) {
  return {
    ok: init.ok ?? true,
    status: init.status ?? 200,
    async json() {
      return payload;
    },
    async arrayBuffer() {
      return new ArrayBuffer(0);
    },
  };
}

export function binaryResponse(bytes) {
  return {
    ok: true,
    status: 200,
    async json() {
      return {};
    },
    async arrayBuffer() {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
  };
}


export const png = makePatternPng(64, 64);

export const pngBase64 = Buffer.from(png).toString('base64');

export function officialMock(payload = { data: [{ b64_json: pngBase64 }] }, responseInit = {}) {
  const calls = [];
  return {
    calls,
    async fetch(url, init) {
      calls.push({ url, init });
      return jsonResponse(payload, responseInit);
    },
  };
}


export function comfyMock(options = {}) {
  const calls = [];
  let historyCallCount = 0;
  const checkpoints = options.checkpoints ?? ['sd15.safetensors'];
  const outputs = options.outputs ?? { '7': { images: [{ filename: 'out-1.png', subfolder: '', type: 'output' }] } };
  const viewBytes = options.viewBytes ?? makePatternPng(32, 32);
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? 'GET' });
    if (url.endsWith('/system_stats')) {
      if (options.systemStatsDown === true) throw new Error('ECONNREFUSED');
      return jsonResponse(options.stats ?? { system: { os: 'nt', ram_free: 8 * 1024 ** 3 }, devices: [{ type: 'cpu', vram_total: 16 * 1024 ** 3, vram_free: 8 * 1024 ** 3 }] });
    }
    if (url.endsWith('/object_info')) {
      if (options.objectInfoDown === true) return jsonResponse({});
      if (checkpoints.length === 0) return jsonResponse({ CheckpointLoaderSimple: { input: { required: { ckpt_name: [[]] } } } });
      const nodes = Object.fromEntries(['CLIPTextEncode', 'EmptyLatentImage', 'KSampler', 'VAEDecode', 'SaveImage'].map(name => [name, {}]));
      delete nodes[options.missingNode];
      return jsonResponse({ ...nodes, CheckpointLoaderSimple: { input: { required: { ckpt_name: [checkpoints] } } } });
    }
    if (url.endsWith('/queue')) return jsonResponse(options.queue ?? { queue_running: [], queue_pending: [] }, { ok: !options.queueDown, status: options.queueDown ? 503 : 200 });
    if (url.endsWith('/prompt')) {
      if (options.rejectPrompt === true) return jsonResponse({ error: 'bad workflow' }, { ok: false, status: 400 });
      return jsonResponse({ prompt_id: 'prompt-1' });
    }
    if (url.includes('/history/')) {
      historyCallCount += 1;
      const sequence = options.history ?? [{ 'prompt-1': { outputs } }];
      return jsonResponse(sequence[Math.min(historyCallCount - 1, sequence.length - 1)]);
    }
    if (url.includes('/view?')) return binaryResponse(viewBytes);
    return jsonResponse({});
  };
  return { fetch: fetchImpl, calls, get historyCallCount() { return historyCallCount; } };
}

export function blockedPreflight() {
  const mock = comfyMock();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  return { calls: mock.calls, release: () => release(), fetch: async (url, init) => {
    if (url.endsWith('/system_stats')) await gate;
    return mock.fetch(url, init);
  } };
}
