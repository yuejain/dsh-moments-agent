import type { ImageGenerationRequest } from '../../adapters/types.js';


export function buildWorkflow(checkpointName: string, request: ImageGenerationRequest, size: { width: number; height: number; }): Record<string, unknown> {
  const seed = Math.floor(Math.random() * 2 ** 32);
  return {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: checkpointName } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: request.prompt, clip: ['1', 1] } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: request.negativePrompt, clip: ['1', 1] } },
    '4': { class_type: 'EmptyLatentImage', inputs: { width: size.width, height: size.height, batch_size: 1 } },
    '5': {
      class_type: 'KSampler',
      inputs: {
        seed,
        steps: 20,
        cfg: 7,
        sampler_name: 'euler',
        scheduler: 'normal',
        denoise: 1,
        model: ['1', 0],
        positive: ['2', 0],
        negative: ['3', 0],
        latent_image: ['4', 0],
      },
    },
    '6': { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
    '7': { class_type: 'SaveImage', inputs: { filename_prefix: 'dsh_moments', images: ['6', 0] } },
  };
}

export function extractCheckpoints(objectInfo: unknown): string[] {
  const nodes = record(objectInfo);
  if (nodes === null) return [];
  const loader = record(nodes['CheckpointLoaderSimple']);
  if (loader === null) return [];
  const input = record(loader.input);
  const required = record(input?.required);
  const ckptName = required?.ckpt_name;
  if (!Array.isArray(ckptName)) return [];
  const options = ckptName[0];
  if (!Array.isArray(options)) return [];
  return options.filter((item): item is string => typeof item === 'string' && item.length > 0);
}

export function resolveSize(resolution: string, aspectRatio: string): { width: number; height: number; } {
  const matched = /^(\d{2,5})\s*[x×]\s*(\d{2,5})$/i.exec(resolution.trim());
  if (matched !== null) {
    return clampSize(Number(matched[1]), Number(matched[2]));
  }
  const ratio = /^(\d{1,2}):(\d{1,2})$/.exec(aspectRatio.trim());
  if (ratio !== null) {
    const w = Number(ratio[1]);
    const h = Number(ratio[2]);
    if (w > 0 && h > 0) {
      return w >= h ? clampSize(1024, (1024 * h) / w) : clampSize((1024 * w) / h, 1024);
    }
  }
  return { width: 1024, height: 1024 };
}

export function clampSize(width: number, height: number): { width: number; height: number; } {
  const align = (value: number): number => Math.min(2048, Math.max(64, Math.round(value / 8) * 8));
  return { width: align(width), height: align(height) };
}

export function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
