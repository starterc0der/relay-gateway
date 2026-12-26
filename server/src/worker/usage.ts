// Persists gateway usage events (stream:usage) into usage_events.
import { q } from '../core.ts';

const COLS = ['request_id', 'at', 'client_id', 'client_key_id', 'route', 'provider', 'model', 'key_id', 'attempts', 'attempt_log', 'status', 'http_status', 'error_class', 'latency_ms', 'tokens_in', 'tokens_out', 'cost', 'list_cost', 'estimated', 'stream'];

// Postgres rejects NUL in text and jsonb, and upstream error messages can carry one.
const noNul = (v: unknown) => (typeof v === 'string' ? v.replace(/\u0000/g, '') : v);
export const usageRow = (e: any) => COLS.map((c) => (c === 'attempt_log' ? JSON.stringify(e[c] ?? [], (_k, v) => noNul(v)) : noNul(e[c])));

async function insertRows(batch: any[]) {
  const params: unknown[] = [];
  const rows = batch.map((e) => `(${usageRow(e).map((v) => { params.push(v); return `$${params.length}`; }).join(',')})`);
  // request_id is the primary key, so a replayed event is ignored (at-least-once delivery).
  await q(`insert into usage_events(${COLS.join(',')}) values ${rows.join(',')} on conflict (request_id) do nothing`, params);
}

/**
 * One bad event must not block the batch: on failure, retry one by one and drop (logged) only the events that still fail.
 * If every one fails, the database itself is likely down: throw, so nothing is acked and the batch is retried.
 */
export async function insertUsage(batch: any[], insert = insertRows) {
  try { await insert(batch); } catch (err) {
    let failed = 0;
    for (const e of batch) await insert([e]).catch((x: any) => { failed++; console.error('usage event dropped', e.request_id, x.message); });
    if (failed === batch.length) throw err;
  }
}
