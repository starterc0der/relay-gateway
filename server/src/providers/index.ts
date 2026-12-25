import type { ProviderAdapter } from './types.ts';
import { openrouter } from './openrouter.ts';
import { groq } from './groq.ts';
import { nvidia } from './nvidia.ts';

// Register new providers here (e.g. anthropic, openai). Nothing else needs to change.
export const providers: Record<string, ProviderAdapter> = { openrouter, groq, nvidia };

export function adapter(id: string) {
  const a = providers[id];
  if (!a) throw new Error(`Unknown provider ${id}`);
  return a;
}
