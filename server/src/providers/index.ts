import type { ProviderAdapter } from './types.ts';
import { openrouter } from './openrouter.ts';
import { groq } from './groq.ts';
import { nvidia } from './nvidia.ts';

// Register new providers here (e.g. anthropic, openai). Nothing else needs to change.
export const providers: Record<string, ProviderAdapter> = { openrouter, groq, nvidia };

/** Probe model for a provider: the per-provider setting, else the provider's built-in one, else the global setting. */
export const probeModelFor = (id: string, s: { probe_models?: Record<string, string>; probe_model?: string }) =>
  s.probe_models?.[id] || providers[id]?.probeModel || String(s.probe_model ?? '');

export function adapter(id: string) {
  const a = providers[id];
  if (!a) throw new Error(`Unknown provider ${id}`);
  return a;
}
