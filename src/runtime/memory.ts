import { MomentsError } from '../domain/result.js';
import { redactSecrets } from '../security/redaction.js';
import type { RuntimeContext } from './bootstrap.js';
import type { PersonaMemoryRecord } from '../domain/types.js';

export function saveMemory(ctx: RuntimeContext, input: { kind: string; key: string; value: string; }) {
  if (!['persona', 'episodic', 'semantic', 'operational', 'material'].includes(input.kind) ||
    !input.key?.trim() || input.key.length > 120 || !input.value?.trim() || input.value.length > 2000) {
    throw new MomentsError('INVALID_INPUT', '记忆类型、键或内容无效（键最多 120 字，内容最多 2000 字）');
  }
  return ctx.deps.store.upsertMemory(
    input.kind as PersonaMemoryRecord['kind'], input.key.trim(), redactSecrets(input.value.trim()),
  );
}
