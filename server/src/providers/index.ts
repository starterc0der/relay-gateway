import type { ProviderAdapter } from './types.ts';
import { openrouter } from './openrouter.ts';

// Register new providers here (e.g. anthropic, openai). Nothing else needs to change.
export const providers: Record<string, ProviderAdapter> = { openrouter };

export function adapter(id: string) {
  const a = providers[id];
  if (!a) throw new Error(`Unknown provider ${id}`);
  return a;
}
