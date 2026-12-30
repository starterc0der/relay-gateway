// Per-client guardrails: a system prompt added to every call, blocked phrases on input (and optionally output),
// and masking of personal data before it reaches a provider. The admin's set and the client's own set both apply.
import { bad } from './admin/util.ts';

export interface GuardrailSet { system_prompt: string; blocked: string[]; pii: boolean; check_output: boolean }
export interface Guard { system: string; match: RegExp | null; longest: number; phrases: number; pii: boolean; output: boolean }

export function validGuardrails(b: any): GuardrailSet {
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw bad('Guardrails must be an object');
  const system_prompt = String(b.system_prompt ?? '').trim();
  if (system_prompt.length > 4000) throw bad('System prompt: at most 4000 characters');
  if (b.blocked != null && !Array.isArray(b.blocked)) throw bad('Blocked phrases must be a list');
  const blocked = [...new Set((b.blocked ?? []).map((x: unknown) => String(x).trim().toLowerCase()).filter(Boolean))] as string[];
  if (blocked.length > 200) throw bad('At most 200 blocked phrases');
  if (blocked.some((x) => x.length > 100)) throw bad('Each blocked phrase: at most 100 characters');
  return { system_prompt, blocked, pii: b.pii === true, check_output: b.check_output === true };
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Admin rules + the client's own rules -> one compiled guard, or null when nothing is set. */
export function compileGuard(admin: Partial<GuardrailSet> | null, own: Partial<GuardrailSet> | null): Guard | null {
  const sets = [admin ?? {}, own ?? {}];
  const system = sets.map((s) => s.system_prompt?.trim()).filter(Boolean).join('\n\n');
  const phrases = [...new Set(sets.flatMap((s) => s.blocked ?? []))].sort((a, b) => b.length - a.length);
  const pii = sets.some((s) => s.pii), output = sets.some((s) => s.check_output);
  if (!system && !phrases.length && !pii) return null;
  // Phrases are escaped literals (never user regex, so no catastrophic backtracking), matched as whole words, any case.
  const match = phrases.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${phrases.map(esc).join('|')})(?![\\p{L}\\p{N}])`, 'iu') : null;
  return { system, match, longest: phrases[0]?.length ?? 0, phrases: phrases.length, pii, output };
}

const luhn = (digits: string) => {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) { let d = Number(digits[digits.length - 1 - i]); if (i % 2) { d *= 2; if (d > 9) d -= 9; } sum += d; }
  return sum % 10 === 0;
};
// Bounded quantifiers keep every pattern linear on large inputs.
const CARD = /(?<!\d)\d(?:[ -]?\d){14,15}(?!\d)/g;
const EMAIL = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}/g;
// shortcut: phones are "+country ...", US (555) 123-4567 style and Indian 10-digit mobiles; other local formats pass through. Add patterns per region if needed.
const PHONE = /(?<![\w+])\+\d(?:[ ()-]{0,2}\d){7,14}(?!\d)|(?<![\w.+-])(?:\(?\d{3}\)?[ -]\d{3}[ -]\d{4}|[6-9]\d{4}[ -]?\d{5})(?![\w-])/g;

/** Replaces card numbers (15-16 digits passing the Luhn check), emails and phone numbers with placeholders. */
export const maskPii = (s: string) => s
  .replace(CARD, (m) => (luhn(m.replace(/\D/g, '')) ? '[CARD]' : m))
  .replace(EMAIL, '[EMAIL]')
  .replace(PHONE, '[PHONE]');

/** Applies the guard to the client's messages: blocked -> true, else the messages to send upstream. */
export function guardInput(g: Guard, messages: any[]): { blocked: boolean; messages: any[] } {
  let blocked = false;
  const text = (s: string) => { if (g.match?.test(s)) blocked = true; return g.pii ? maskPii(s) : s; };
  const out = messages.map((m) => {
    if (typeof m?.content === 'string') return { ...m, content: text(m.content) };
    if (Array.isArray(m?.content)) return { ...m, content: m.content.map((p: any) => (p?.type === 'text' && typeof p.text === 'string' ? { ...p, text: text(p.text) } : p)) };
    return m;
  });
  return { blocked, messages: g.system ? [{ role: 'system', content: g.system }, ...out] : out };
}

/** Non-streamed answer: true when any choice contains a blocked phrase. */
export const outputBlocked = (g: Guard, choices: any[]) =>
  !!g.match && (choices ?? []).some((c) => typeof c?.message?.content === 'string' && g.match!.test(c.message.content));

/** Streamed answer: feed each text delta; a trailing partial word waits for the next delta (or end()), so "kill" doesn't match the start of "skills". */
export function outputScanner(g: Guard) {
  let tail = '';
  return {
    push(d: string) {
      tail += d;
      const hit = g.match!.test(tail.slice(0, tail.search(/[\p{L}\p{N}]*$/u)));
      tail = tail.slice(-(g.longest + 1)); // a phrase ending in the next delta starts within this, plus one boundary char
      return hit;
    },
    end: () => g.match!.test(tail),
  };
}
