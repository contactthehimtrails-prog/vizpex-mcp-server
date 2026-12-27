#!/usr/bin/env node
// One request per process; credentials arrive via stdin and are never printed.
import { requestChat } from '../dist/ai/provider.js';

let input = '';
let tooLarge = false;
for await (const chunk of process.stdin) {
  input += chunk.toString('utf8');
  if (input.length > 150_000) { tooLarge = true; break; }
}
try {
  if (tooLarge) throw new Error('Request too large');
  const request = JSON.parse(input);
  input = '';
  const result = await requestChat(request);
  process.stdout.write(JSON.stringify({ ok: true, ...result }));
} catch (error) {
  const allowed = new Set(['AI_PROVIDER_ERROR', 'AI_PROVIDER_INVALID', 'AI_KEY_INVALID', 'AI_MODEL_INVALID', 'AI_MESSAGES_INVALID', 'AI_RESPONSE_INVALID', 'AI_RESPONSE_TOO_LARGE', 'AI_REQUEST_CANCELLED', 'AI_NETWORK_ERROR']);
  const code = typeof error?.code === 'string' && allowed.has(error.code) ? error.code : 'AI_REQUEST_INVALID';
  const message = allowed.has(code) ? error.message : 'Invalid AI request.';
  process.stdout.write(JSON.stringify({ ok: false, code, message }));
  process.exitCode = 1;
}
