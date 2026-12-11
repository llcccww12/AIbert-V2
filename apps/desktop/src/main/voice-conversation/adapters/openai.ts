import type { SpeechAdapter } from './types.js';
import { openRouterSpeechBaseUrl } from '../openrouter.js';

// Gateways may declare the PCM sample rate under any of these keys. Bitrate is unrelated.
const SAMPLE_RATE_KEYS = new Set(['rate', 'sample_rate', 'sample-rate']);

function declaredSampleRate(contentType: string): number | undefined {
  for (const parameter of contentType.split(';').slice(1)) {
    const separator = parameter.indexOf('=');
    if (separator < 0 || !SAMPLE_RATE_KEYS.has(parameter.slice(0, separator).trim().toLowerCase())) continue;
    const rate = Number(parameter.slice(separator + 1).trim().replace(/^"|"$/g, ''));
    return Number.isInteger(rate) && rate >= 8_000 && rate <= 48_000 ? rate : undefined;
  }
  return undefined;
}

export const openaiSpeechAdapter: SpeechAdapter = {
  contentTypes: ['audio/pcm', 'audio/x-pcm', 'application/octet-stream'],
  declaredSampleRate,
  request(prefix, input) {
    // OpenRouter's MiniMax adapter rejects PCM; direct MiniMax and compatible
    // gateways keep their existing contracts. Do not retry a paid PCM request.
    const mp3 = Boolean(openRouterSpeechBaseUrl(prefix)) && input.modelId.startsWith('minimax/speech-');
    return {
      url: new URL(`${prefix}/audio/speech`),
      ...(mp3 ? { format: 'mp3' as const } : {}),
      body: JSON.stringify({
        model: input.modelId,
        voice: input.voice,
        input: input.text,
        response_format: mp3 ? 'mp3' : 'pcm',
        ...(input.speed !== undefined ? { speed: input.speed } : {}),
      }),
    };
  },
  pcm: (body) => body,
};
