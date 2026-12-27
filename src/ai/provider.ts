/**
 * Bounded, text-only provider requests. This module does not run tools or edit
 * Premiere. API keys are supplied by the caller and are never persisted.
 */
import { VizpexError } from '../util/result.js';

export type AiProvider = 'openai' | 'anthropic';
export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}
export interface ProviderRequest {
  provider: AiProvider;
  apiKey: string;
  model: string;
  messages: ChatMessage[];
  signal?: AbortSignal;
}
export interface ProviderResponse {
  provider: AiProvider;
  model: string;
  text: string;
}
export interface ProviderOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const ENDPOINTS: Record<AiProvider, string> = {
  openai: 'https://api.openai.com/v1/chat/completions',
  anthropic: 'https://api.anthropic.com/v1/messages',
};
const MAX_MESSAGE_CHARS = 100_000;
const MAX_RESPONSE_BYTES = 2_000_000;
const MAX_MESSAGES = 100;

function validRequest(input: ProviderRequest): void {
  if (!Object.hasOwn(ENDPOINTS, input.provider)) throw new VizpexError('AI_PROVIDER_INVALID', 'Unsupported AI provider.');
  if (typeof input.apiKey !== 'string' || !input.apiKey.trim() || /[\r\n]/.test(input.apiKey)) {
    throw new VizpexError('AI_KEY_INVALID', 'A valid provider API key is required.');
  }
  if (typeof input.model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.model)) {
    throw new VizpexError('AI_MODEL_INVALID', 'A valid provider model identifier is required.');
  }
  if (!Array.isArray(input.messages) || input.messages.length < 1 || input.messages.length > MAX_MESSAGES) {
    throw new VizpexError('AI_MESSAGES_INVALID', `Provide between 1 and ${MAX_MESSAGES} messages.`);
  }
  let length = 0;
  for (const message of input.messages) {
    if (!message || (message.role !== 'user' && message.role !== 'assistant') || typeof message.content !== 'string' || !message.content.trim()) {
      throw new VizpexError('AI_MESSAGES_INVALID', 'Messages must contain nonempty user or assistant text.');
    }
    length += message.content.length;
  }
  if (length > MAX_MESSAGE_CHARS) throw new VizpexError('AI_MESSAGES_INVALID', 'Conversation exceeds the text limit.');
}

async function readBounded(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let length = 0;
  let text = '';
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      length += result.value.byteLength;
      if (length > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new VizpexError('AI_RESPONSE_TOO_LARGE', 'Provider response exceeded the size limit.');
      }
      text += decoder.decode(result.value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

/** Sends conversation text to the explicitly selected external provider. */
export async function requestChat(input: ProviderRequest, options: ProviderOptions = {}): Promise<ProviderResponse> {
  validRequest(input);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1, options.timeoutMs ?? 60_000));
  timeout.unref?.();
  const abort = () => controller.abort();
  input.signal?.addEventListener('abort', abort, { once: true });
  if (input.signal?.aborted) controller.abort();
  try {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    let body: Record<string, unknown>;
    if (input.provider === 'openai') {
      headers.authorization = `Bearer ${input.apiKey}`;
      body = { model: input.model, messages: input.messages };
    } else {
      headers['x-api-key'] = input.apiKey;
      headers['anthropic-version'] = '2023-06-01';
      body = { model: input.model, max_tokens: 2048, messages: input.messages };
    }
    const response = await (options.fetchImpl ?? fetch)(ENDPOINTS[input.provider], {
      method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal, redirect: 'error',
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new VizpexError('AI_PROVIDER_ERROR', `AI provider returned HTTP ${response.status}.`, { details: { status: response.status } });
    }
    const raw = await readBounded(response);
    let data: unknown;
    try { data = JSON.parse(raw); } catch {
      throw new VizpexError('AI_RESPONSE_INVALID', 'AI provider returned invalid JSON.');
    }
    const record = data && typeof data === 'object' ? data as Record<string, unknown> : {};
    let text = '';
    if (input.provider === 'openai') {
      const choices = Array.isArray(record.choices) ? record.choices : [];
      const first = choices[0] as { message?: { content?: unknown } } | undefined;
      if (typeof first?.message?.content === 'string') text = first.message.content;
    } else {
      const blocks = Array.isArray(record.content) ? record.content : [];
      text = blocks.filter((block): block is { type: string; text: string } =>
        Boolean(block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string'),
      ).map((block) => block.text).join('\n');
    }
    if (!text.trim()) throw new VizpexError('AI_RESPONSE_INVALID', 'AI provider returned no text.');
    return { provider: input.provider, model: input.model, text };
  } catch (error) {
    if (error instanceof VizpexError) throw error;
    if (controller.signal.aborted) throw new VizpexError('AI_REQUEST_CANCELLED', 'AI request was cancelled or timed out.');
    // Do not surface fetch exception strings: they may contain credentials or request details.
    throw new VizpexError('AI_NETWORK_ERROR', 'Could not reach the selected AI provider.');
  } finally {
    clearTimeout(timeout);
    input.signal?.removeEventListener('abort', abort);
  }
}
