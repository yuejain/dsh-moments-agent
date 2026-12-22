import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { LocalIllustrationProvider } from '../../dist/image/providers/local-illustration.js';

const defaults = { taskId: 'art', resolution: '1024x1024', aspectRatio: '16:9', referenceImages: [] };

test('Local illustrations generate decodable PNGs for all three advertised scenes', async () => {
  const provider = new LocalIllustrationProvider();
  assert.equal((await provider.checkCapabilities()).supportsGeneration, true);
  for (const [prompt, scene] of [['暮色山湖', 'lake'], ['雨夜街景', 'city'], ['林间小径', 'forest']]) {
    const result = await provider.generate({ ...defaults, prompt });
    assert.equal(result.status, 'ready');
    assert.equal(result.images.length, 1);
    const [image] = result.images;
    assert.equal(image.metadata.scene, scene);
    const decoded = sharp(image.bytes);
    const { format, width, height } = await decoded.metadata();
    assert.deepEqual([format, width, height], ['png', 1024, 576]);
    assert.ok((await decoded.stats()).channels.some(channel => channel.stdev > 10));
  }
});

test('Unsupported subjects, reference edits and cancellation never substitute a stock scene', async () => {
  const provider = new LocalIllustrationProvider();
  for (const [request, reason] of [
    [{ prompt: '餐桌上的三颗草莓' }, 'IMAGE_PROVIDER_UNAVAILABLE'],
    [{ prompt: '山湖', referenceImages: [{}] }, 'IMAGE_EDIT_UNSUPPORTED'],
    [{ prompt: '山湖', signal: AbortSignal.abort() }, 'CANCELLED'],
  ]) {
    const result = await provider.generate({ ...defaults, ...request });
    assert.equal(result.errorCode, reason);
    assert.deepEqual(result.images, []);
  }
});
