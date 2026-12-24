// Contract every provider adapter implements. The gateway, router and health
// worker only talk to this interface, so adding Anthropic or OpenAI later is
// one new file plus a line in providers/index.ts.

/**
 * rate_limit       short 429: cool the key down
 * daily_exhausted  free/daily cap hit: rest the key until the reset time
 * provider         5xx / timeout / network on our side of the provider: count a failure
 * upstream         the model's host is down or overloaded: try the next target, key not blamed
 * auth             401 / revoked: remove the key
 * credits          402 / no balance: remove the key
 * model            404 model not found / not allowed for this key: disable model on key, next target
 * client           400-class problem with the client's request: never retried, never blamed on a key
 */
export type ErrorClass = 'rate_limit' | 'daily_exhausted' | 'provider' | 'upstream' | 'auth' | 'credits' | 'model' | 'client';

export interface Classified {
  cls: ErrorClass;
  status: number;
  message: string;
  untilMs?: number; // when the key may be used again (rate_limit / daily_exhausted)
}

export interface KeyCheck {
  ok: boolean;
  status: number;
  latencyMs: number;
  error?: Classified;
  freeDaily?: { used: number; limit: number; remaining: number };
  creditsRemaining?: number | null; // per-key cap remaining, null = unlimited
  isFreeTier?: boolean;
  label?: string;
}

export interface ModelInfo {
  model: string;
  name: string;
  inputPerM: number;
  outputPerM: number;
  contextLength: number | null;
  isFree: boolean;
  refModel: string | null;
}

export interface ProviderAdapter {
  id: string;
  name: string;
  /** Models a free-tier key may call. Default: none (OpenRouter-style free keys get 402 on paid models). */
  isFreeModel?(model: string): boolean;
  /** Model for the 1-token probe; falls back to the Probe model setting. */
  probeModel?: string;
  /** Account-wide daily cap on free-model requests, if the provider has one. */
  freeDailyLimit?: number;
  /** Raw upstream call in OpenAI chat format. Body is passed through. */
  chat(secret: string, body: unknown, signal: AbortSignal): Promise<Response>;
  /** Map a failed response (or an error chunk inside a 200) to a Relay error class. */
  classify(status: number, headers: Headers | null, body: any): Classified;
  /** Cheap validity / quota check that does not spend tokens. */
  checkKey(secret: string): Promise<KeyCheck>;
  /** One tiny real completion, used when a key comes off cooldown. */
  probe(secret: string, model: string): Promise<{ ok: boolean; status: number; latencyMs: number; error?: Classified }>;
  /** Model catalog with prices, used for cost and "equivalent cost". */
  listModels(secret?: string): Promise<ModelInfo[]>;
}
