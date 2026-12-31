import type {
  ImageGenerationRequest,
  ImageGenerationResult,
  ImageProvider,
  ImageProviderCapabilities,
} from '../../adapters/types.js';
import { checkIllustrationCodec } from './illustration-probe.js';
import { identifyScene, renderScene, SCENE_NAMES } from './illustration-scenes.js';

const provider = 'local-illustration';
const model = 'paper-landscape-v1';

function unavailable(message: string, errorCode = 'IMAGE_PROVIDER_UNAVAILABLE'): ImageGenerationResult {
  return { provider, model, status: 'unavailable', images: [], errorCode, requiresUserAction: false, message };
}

function dimensions(request: ImageGenerationRequest) {
  const [width = 0, height = 0] = request.resolution.split('x').map(Number);
  const [x = 0, y = 0] = request.aspectRatio.split(':').map(Number);
  if (![width, height, x, y].every(n => Number.isSafeInteger(n) && n > 0)) return null;
  const scale = Math.min(width / x, height / y, 2048 / Math.max(x, y));
  if (scale * Math.min(x, y) < 64) return null;
  return { width: Math.round(x * scale), height: Math.round(y * scale) };
}

export class LocalIllustrationProvider implements ImageProvider {
  readonly id = 'local_illustration' as const;
  private readonly running = new Map<string, AbortController>();
  private readonly recent = new Map<string, ImageGenerationResult>();

  private codec?: Promise<boolean>;

  async checkCapabilities(): Promise<ImageProviderCapabilities> {
    this.codec ??= checkIllustrationCodec().catch(() => false);
    const available = await this.codec;
    if (!available) this.codec = undefined;
    return {
      available, provider: this.id, requiresUserAction: false, supportsEdit: false, supportsGeneration: available,
      reasons: available ? [] : ['本地插画需要 sharp 的 SVG 解码和 PNG 编码能力'],
    };
  }

  async generate(request: ImageGenerationRequest): Promise<ImageGenerationResult> {
    if (request.operation === 'edit' || request.referenceImages.length) return this.edit();
    const scene = identifyScene(request.prompt);
    if (!scene) return unavailable('本地程序插画支持暮色山湖、雨夜街景和林间小径。');
    const size = dimensions(request);
    if (!size) return unavailable('本地插画的尺寸或比例无效。', 'IMAGE_INVALID');
    if (this.running.has(request.taskId)) return unavailable('该插画正在绘制中。');
    const controller = new AbortController();
    this.running.set(request.taskId, controller);
    this.recent.delete(request.taskId);
    const cancelled = () => controller.signal.aborted || request.signal?.aborted;
    const stopped: ImageGenerationResult = {
      provider, model, status: 'cancelled', images: [], errorCode: 'CANCELLED',
      requiresUserAction: false, message: '本地插画已取消',
    };
    try {
      if (cancelled()) return stopped;
      const svg = renderScene(scene, request.prompt, size.width, size.height);
      const { default: sharp } = await import('sharp');
      const bytes = await sharp(svg).png().toBuffer();
      if (cancelled()) return stopped;
      const result: ImageGenerationResult = {
        provider, model, status: 'ready', errorCode: null, requiresUserAction: false,
        images: [{
          bytes, mime: 'image/png', prompt: request.prompt, provider, model,
          license: 'original-procedural-illustration', metadata: { scene, ...size },
        }],
        message: '已绘制本地程序插画「' + SCENE_NAMES[scene] + '」',
      };
      this.recent.set(request.taskId, result);
      if (this.recent.size > 8) {
        const oldest = this.recent.keys().next();
        if (!oldest.done) this.recent.delete(oldest.value);
      }
      return result;
    } finally {
      this.running.delete(request.taskId);
    }
  }

  async edit(): Promise<ImageGenerationResult> {
    return unavailable('本地插画仅支持原创场景，参考图和编辑任务需其他通道。', 'IMAGE_EDIT_UNSUPPORTED');
  }

  async getStatus(taskId: string): Promise<ImageGenerationResult | null> {
    return this.recent.get(taskId) ?? null;
  }

  async cancel(taskId: string): Promise<boolean> {
    const controller = this.running.get(taskId);
    if (!controller || controller.signal.aborted) return false;
    controller.abort();
    return true;
  }
}
