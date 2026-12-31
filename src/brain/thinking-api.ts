import { completeLocal, localModel, localTextInstalled } from './local-text.js';
import type { LlmRequest, LlmResponse } from '../adapters/types.js';
import { MomentsError } from '../domain/result.js';
import type { MomentsStore } from '../storage/store.js';
import { externalPrompt } from './external-prompt.js';
import { TextCredentials, seal, suppliedKey, type Saved } from './text-credentials.js';
import { generateText, listRemoteModels, type Target } from './text-transport.js';
import { invalid, isLocal, normalizeForm, provider, providers, resolveConnection, validModel,
  type External, type Form, type Provider } from './text-providers.js';

const setting = 'thinking_api_provider';
const slot = (id: External) => 'thinking_api_config_' + id;
type Storage = Pick<MomentsStore, 'getSetting' | 'setSetting'> & Partial<Pick<MomentsStore, 'runInTransaction' | 'listMemories'>>;

export class ThinkingApi {
  private readonly credentials: TextCredentials;
  private updating = false;

  constructor(private readonly store: Storage, private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly timeoutMs: number, private readonly maxTokens: number) {
    this.credentials = new TextCredentials(env);
  }

  selected(): Provider { return provider(this.store.getSetting(setting) ?? 'dsh'); }

  private saved(id: External): Saved {
    const raw = this.store.getSetting(slot(id));
    const p = providers[id];
    if (raw) {
      const cfg = JSON.parse(raw) as Saved;
      // A preset never inherits a user-supplied endpoint or a different protocol.
      return id === 'custom' ? cfg : { ...cfg, baseUrl: p.baseUrl, protocol: p.protocol };
    }
    const model = this.env['DSH_MOMENTS_' + id.toUpperCase() + '_MODEL']?.trim() || p.models[0] || '';
    return { model, baseUrl: p.baseUrl, protocol: p.protocol };
  }

  private info(id: External) {
    const saved = this.saved(id);
    const source = this.credentials.source(id, saved);
    const preset = providers[id];
    return {
      id, name: preset.name, keyEnv: preset.keyEnv, models: preset.models,
      baseUrl: saved.baseUrl, protocol: saved.protocol, model: saved.model, keySource: source,
      contextMode: saved.contextMode ?? 'task',
      configured: !!saved.model && !!saved.baseUrl && (source !== 'none' || isLocal(saved.baseUrl)),
    };
  }

  view() {
    return { active: this.selected(), version: 2, services: [
      ...(Object.keys(providers) as External[]).map(id => this.info(id)),
      { id: 'local', name: '本机离线模型', model: localModel, configured: localTextInstalled() },
    ] };
  }

  creativeStatus() {
    const id = this.selected();
    return id === 'local' || id === 'dsh' ? null : this.info(id);
  }

  private async target(id: External, form: Form, listing = false) {
    const saved = this.saved(id);
    const cfg = resolveConnection(id, saved, form);
    if (!listing && !validModel(cfg.model)) invalid('请选择模型或填写有效的模型 ID');
    const same = cfg.baseUrl === saved.baseUrl && cfg.protocol === saved.protocol;
    const key = suppliedKey(form.apiKey) || (same ? await this.credentials.read(id, saved) : '');
    if (!key && !isLocal(cfg.baseUrl)) {
      throw new MomentsError('LLM_UNAVAILABLE', same ? '请先填写此服务的 API Key' : '接口地址或协议已变更，请重新填写 API Key');
    }
    if (key.length >= 8 && (cfg.baseUrl.includes(key) || cfg.model.includes(key))) invalid('请仅在 API Key 栏输入密钥');
    const target: Target = { id, ...cfg, key };
    // Read address, credentials and sharing scope from the same configuration snapshot.
    const contextMode = form.contextMode ?? (same ? saved.contextMode : undefined) ?? 'task';
    return { target, contextMode };
  }

  async select(value: unknown) {
    if (this.updating) throw new MomentsError('CONFLICT', '正在保存模型配置，请稍后再试');
    this.updating = true;
    try {
      const form = normalizeForm(value);
      const id = provider(form.provider);
      let update: Saved | undefined;
      if (id === 'dsh' || id === 'local') {
        if (form.apiKey || form.model || form.baseUrl || form.protocol || form.contextMode) invalid('该服务不接受额外的连接设置');
        if (id === 'local' && !localTextInstalled()) throw new MomentsError('LLM_UNAVAILABLE', '请安装本机 Qwen 模型');
      } else {
        const { target: { model, baseUrl, protocol, key }, contextMode } = await this.target(id, form);
        const old = this.saved(id);
        update = { model, baseUrl, protocol, contextMode };
        if (suppliedKey(form.apiKey)) update.sealed = await seal(id, update, key);
        else if (baseUrl === old.baseUrl && protocol === old.protocol) update.sealed = old.sealed;
      }
      const write = () => {
        if (id !== 'dsh' && id !== 'local' && update) this.store.setSetting(slot(id), JSON.stringify(update));
        this.store.setSetting(setting, id);
      };
      if (this.store.runInTransaction) this.store.runInTransaction(write);
      else write();
      return this.view();
    } finally { this.updating = false; }
  }

  forget(value: unknown) {
    if (this.updating) throw new MomentsError('CONFLICT', '请等待保存完成');
    const id = provider(value);
    if (id === 'local' || id === 'dsh') return invalid('此服务不使用独立密钥');
    if (this.selected() === id) return invalid('请先切换到其他服务，再移除此密钥');
    const saved = this.saved(id);
    if (!saved.sealed) return invalid('没有通过面板保存的密钥');
    delete saved.sealed;
    this.store.setSetting(slot(id), JSON.stringify(saved));
    return this.view();
  }

  async models(value: unknown, signal: AbortSignal) {
    const form = normalizeForm(value);
    const id = provider(form.provider);
    if (id === 'dsh' || id === 'local') return invalid('此服务无需拉取模型');
    const { target } = await this.target(id, form, true);
    return listRemoteModels(target, AbortSignal.any([signal, AbortSignal.timeout(20000)]));
  }

  async complete(id: External | 'local', request: LlmRequest): Promise<LlmResponse> {
    if (id === 'local') return completeLocal(request, this.timeoutMs);
    if (!['idea', 'compose'].includes(request.purpose ?? '') || !request.creativePrompt?.trim())
      throw new MomentsError('INVALID_INPUT', '独立 API 需要明确的选题或正文请求');
    const { target, contextMode } = await this.target(id, {});
    const choosing = request.purpose === 'idea';
    const materials = choosing && contextMode === 'materials' ? this.store.listMemories?.('material', 6) : undefined;
    const creativePrompt = externalPrompt(request.creativePrompt, request.creativeSoul, contextMode, choosing, materials);
    const result = await generateText(target, { ...request, creativePrompt }, this.timeoutMs, this.maxTokens);
    return creativePrompt === request.creativePrompt ? result : { ...result, personaInjected: true };
  }

  async probe(value: unknown, signal: AbortSignal) {
    const form = normalizeForm(value);
    const id = provider(form.provider);
    if (id === 'dsh') return invalid('请选择独立 API');
    const req: LlmRequest = { purpose: 'idea', signal, creativePrompt: 'Return only the word OK.', messages: [] };
    const result = id === 'local' ? await this.complete(id, req)
      : await generateText((await this.target(id, form)).target, req, Math.min(65000, this.timeoutMs), Math.min(1024, this.maxTokens));
    return { provider: result.provider, model: result.model, responded: true };
  }
}
