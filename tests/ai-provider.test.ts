import { describe, expect, it } from 'vitest';
import { requestChat } from '../src/ai/provider.js';

describe('AI provider requests', () => {
  const messages = [{ role: 'user' as const, content: 'Hello' }];

  it('sends OpenAI chat only to the fixed endpoint and returns text', async () => {
    let captured: RequestInit | undefined;
    const result = await requestChat({ provider: 'openai', model: 'test-model', apiKey: 'test-key', messages }, {
      fetchImpl: async (url, init) => {
        expect(url).toBe('https://api.openai.com/v1/chat/completions');
        captured = init;
        return new Response(JSON.stringify({ choices: [{ message: { content: 'Hello back' } }] }));
      },
    });
    expect(result).toEqual({ provider: 'openai', model: 'test-model', text: 'Hello back' });
    expect((captured?.headers as Record<string, string>).authorization).toBe('Bearer test-key');
    expect(captured?.redirect).toBe('error');
    expect(JSON.parse(String(captured?.body)).messages).toEqual(messages);
  });

  it('uses the Anthropic messages API and extracts text blocks', async () => {
    const result = await requestChat({ provider: 'anthropic', model: 'test-model', apiKey: 'test-key', messages }, {
      fetchImpl: async (url, init) => {
        expect(url).toBe('https://api.anthropic.com/v1/messages');
        expect((init?.headers as Record<string, string>)['x-api-key']).toBe('test-key');
        expect(JSON.parse(String(init?.body)).max_tokens).toBe(2048);
        return new Response(JSON.stringify({ content: [{ type: 'text', text: 'Hello' }, { type: 'text', text: 'again' }] }));
      },
    });
    expect(result.text).toBe('Hello\nagain');
  });

  it('rejects malformed inputs before network dispatch', async () => {
    let called = false;
    const fetchImpl: typeof fetch = async () => { called = true; return new Response(); };
    await expect(requestChat({ provider: 'openai', model: 'test', apiKey: 'bad\nkey', messages }, { fetchImpl })).rejects.toMatchObject({ code: 'AI_KEY_INVALID' });
    await expect(requestChat({ provider: 'openai', model: '../bad', apiKey: 'key', messages }, { fetchImpl })).rejects.toMatchObject({ code: 'AI_MODEL_INVALID' });
    await expect(requestChat({ provider: 'openai', model: 'test', apiKey: 'key', messages: [] }, { fetchImpl })).rejects.toMatchObject({ code: 'AI_MESSAGES_INVALID' });
    expect(called).toBe(false);
  });

  it('does not leak secrets from provider or transport errors', async () => {
    const request = { provider: 'openai' as const, model: 'test', apiKey: 'secret-key', messages };
    await expect(requestChat(request, { fetchImpl: async () => new Response('secret-key', { status: 401 }) }))
      .rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR', message: 'AI provider returned HTTP 401.' });
    await expect(requestChat(request, { fetchImpl: async () => { throw new Error('secret-key'); } }))
      .rejects.toMatchObject({ code: 'AI_NETWORK_ERROR', message: 'Could not reach the selected AI provider.' });
  });

  it('rejects oversized and empty provider responses', async () => {
    const request = { provider: 'openai' as const, model: 'test', apiKey: 'key', messages };
    await expect(requestChat(request, { fetchImpl: async () => new Response('x'.repeat(2_000_001)) }))
      .rejects.toMatchObject({ code: 'AI_RESPONSE_TOO_LARGE' });
    await expect(requestChat(request, { fetchImpl: async () => new Response('{}') }))
      .rejects.toMatchObject({ code: 'AI_RESPONSE_INVALID' });
  });
});
