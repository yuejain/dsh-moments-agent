import { MomentsError } from '../domain/result.js';

export type Protocol = 'chat' | 'responses' | 'messages';

function preset(name: string, baseUrl: string, keyEnv: string, models: string[], protocol: Protocol = 'chat') {
  return { name, baseUrl, keyEnv, models, protocol };
}

// Suggested IDs only. A provider's API may offer more models or restrict availability by account.
export const providers = {
  deepseek: preset('DeepSeek', 'https://api.deepseek.com', 'DEEPSEEK_API_KEY', ['deepseek-flash', 'deepseek-v4-pro']),
  gemini: preset('Google Gemini', 'https://generativelanguage.googleapis.com/v1beta/openai', 'GEMINI_API_KEY',
    ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon']),
  openai: preset('OpenAI', 'https://api.openai.com/v1', 'OPENAI_API_KEY',
    ['gpt-5.4', 'gpt-5-mini', 'gpt-4.1', 'gpt-4.1-mini'], 'responses'),
  anthropic: preset('Anthropic Claude', 'https://api.anthropic.com/v1', 'ANTHROPIC_API_KEY',
    ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-sonnet-4-6', 'claude-haiku-4-5'], 'messages'),
  qwen: preset('通义千问 · 百炼', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'DASHSCOPE_API_KEY',
    ['qwen-plus', 'qwen-flash', 'qwen-max']),
  moonshot: preset('月之暗面 Kimi', 'https://api.moonshot.cn/v1', 'MOONSHOT_API_KEY',
    ['kimi-k3.1-pro', 'kimi-k2.5', 'moonshot-v1-32k']),
  zhipu: preset('智谱 GLM', 'https://open.bigmodel.cn/api/paas/v4', 'ZHIPU_API_KEY',
    ['glm-5.4', 'glm-5.3-flash', 'glm-4.7']),
  doubao: preset('豆包 · 火山方舟', 'https://ark.cn-beijing.volces.com/api/v3', 'ARK_API_KEY', []),
  minimax: preset('MiniMax', 'https://api.minimaxi.com/v1', 'MINIMAX_API_KEY', ['MiniMax-M2.5', 'MiniMax-M2.1']),
  hunyuan: preset('腾讯混元', 'https://api.hunyuan.cloud.tencent.com/v1', 'HUNYUAN_API_KEY', ['hunyuan-turbos-latest', 'hunyuan-turbo']),
  qianfan: preset('百度千帆', 'https://qianfan.baidubce.com/v2', 'QIANFAN_API_KEY', ['ernie-4.5-turbo-128k']),
  siliconflow: preset('硅基流动', 'https://api.siliconflow.cn/v1', 'SILICONFLOW_API_KEY',
    ['deepseek-ai/DeepSeek-V4-Flash', 'Qwen/Qwen3-32B']),
  openrouter: preset('OpenRouter', 'https://openrouter.ai/api/v1', 'OPENROUTER_API_KEY',
    ['openrouter/auto', 'openai/gpt-4.1-mini']),
  xai: preset('xAI Grok', 'https://api.x.ai/v1', 'XAI_API_KEY', ['grok-4.7', 'grok-4.6'], 'responses'),
  mistral: preset('Mistral AI', 'https://api.mistral.ai/v1', 'MISTRAL_API_KEY', ['mistral-small-latest', 'mistral-large-latest']),
  groq: preset('Groq', 'https://api.groq.com/openai/v1', 'GROQ_API_KEY', ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant']),
  ollama: preset('Ollama', 'http://127.0.0.1:11434/v1', '', []),
  lmstudio: preset('LM Studio', 'http://127.0.0.1:1234/v1', '', []),
  custom: preset('自定义接口', '', '', []),
} as const;

export type External = keyof typeof providers;
export type Provider = External | 'dsh' | 'local';
export type Connection = { model: string; baseUrl: string; protocol: Protocol };
export type ContextMode = 'task' | 'persona' | 'materials';
export type Form = { provider?: unknown; model?: unknown; baseUrl?: unknown; protocol?: unknown; apiKey?: unknown;
  contextMode?: ContextMode };

export function invalid(message: string): never {
  throw new MomentsError('INVALID_INPUT', message);
}

export function provider(value: unknown): Provider {
  if (value === 'dsh' || value === 'local') return value;
  if (typeof value === 'string' && Object.hasOwn(providers, value)) return value as External;
  return invalid('请选择支持的模型服务商');
}

export function normalizeForm(value: unknown): Form {
  if (typeof value === 'string') return { provider: value };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid('请提供模型配置');
  const form = value as Form;
  if (Object.keys(form).some(k => !['provider', 'model', 'protocol', 'baseUrl', 'apiKey', 'contextMode'].includes(k))) {
    return invalid('模型配置字段无效');
  }
  if (form.contextMode !== undefined && form.contextMode !== 'task' && form.contextMode !== 'persona' &&
      form.contextMode !== 'materials') invalid('请选择有效的人格注入范围');
  return form;
}

export function isLocal(baseUrl: string) {
  return !!baseUrl && ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(baseUrl).hostname);
}

export const suffix = { chat: '/chat/completions', responses: '/responses', messages: '/messages' };
export function address(value: unknown, protocol: Protocol) {
  if (typeof value !== 'string' || !value.trim() || value.length > 1024 || /[?#\\\s]/.test(value.trim())) {
    return invalid('请填写不含查询参数的 API 地址，例如 https://example.com/v1');
  }
  let url: URL;
  try { url = new URL(value.trim()); } catch { return invalid('API 地址格式无效'); }
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal(url.href)))) {
    return invalid('远程接口需使用 HTTPS，地址中不可包含账号、密码或参数');
  }
  const base = url.href.replace(/\/+$/, '');
  const end = Object.values(suffix).find(s => base.endsWith(s));
  if (end && end !== suffix[protocol]) return invalid('API 地址与所选协议不匹配');
  return end ? base.slice(0, -end.length) : base;
}

export function validModel(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= 256 &&
    !/[\s\x00-\x1f\x7f?#\\]/u.test(id) && !/^(sk-|AIza|Bearer )/i.test(id);
}

export function resolveConnection(id: External, saved: Connection, form: Form): Connection {
  const p = providers[id];
  const protocol = form.protocol ?? saved.protocol;
  if (protocol !== 'chat' && protocol !== 'responses' && protocol !== 'messages') return invalid('不支持此接口协议');
  if (id !== 'custom' && (protocol !== p.protocol || (form.baseUrl !== undefined && form.baseUrl !== p.baseUrl))) {
    return invalid('预设服务地址固定。要使用其他地址，请选择自定义接口并单独配置密钥。');
  }
  const model = form.model === undefined ? saved.model : form.model;
  if (typeof model !== 'string') return invalid('请填写模型 ID');
  return { protocol, model: model.trim(), baseUrl: address(form.baseUrl ?? saved.baseUrl, protocol) };
}
