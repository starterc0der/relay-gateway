// Background worker: usage + event consumers, health checks, alert engine,
// price sync and retention. One active copy is enough; locks make extra copies safe.
import { migrate, q, newRedis, getSettings } from './core.ts';
import { healthTick } from './worker/health.ts';
import { onEvent, evaluate } from './worker/alerts.ts';
import { syncPrices } from './prices.ts';

await migrate();
const consumer = 'worker'; // fixed name so a restarted worker re-reads entries it never acked

async function consume(stream: string, handle: (batch: any[]) => Promise<void>) {
  const r = newRedis();
  await r.xgroup('CREATE', stream, 'relay', '0', 'MKSTREAM').catch(() => {}); // BUSYGROUP = exists
  let backlog = true; // first drain our own un-acked entries
  for (;;) {
    try {
      const res: any = backlog
        ? await r.xreadgroup('GROUP', 'relay', consumer, 'COUNT', 500, 'STREAMS', stream, '0')
        : await r.xreadgroup('GROUP', 'relay', consumer, 'COUNT', 500, 'BLOCK', 5000, 'STREAMS', stream, '>');
      const entries: [string, string[]][] = res?.[0]?.[1] ?? [];
      if (backlog && entries.length === 0) { backlog = false; continue; }
      if (!entries.length) continue;
      await handle(entries.map(([, f]) => JSON.parse(f[1])));
      await r.xack(stream, 'relay', ...entries.map(([id]) => id));
    } catch (e: any) {
      console.error(`${stream} consumer`, e.message);
      await new Promise((res) => setTimeout(res, 2000));
    }
  }
}

const COLS = ['request_id', 'at', 'client_id', 'client_key_id', 'route', 'provider', 'model', 'key_id', 'attempts', 'attempt_log', 'status', 'http_status', 'error_class', 'latency_ms', 'tokens_in', 'tokens_out', 'cost', 'list_cost', 'estimated', 'stream'];

void consume('stream:usage', async (batch) => {
  const params: unknown[] = [];
  const rows = batch.map((e) => `(${COLS.map((c) => { params.push(c === 'attempt_log' ? JSON.stringify(e[c]) : e[c]); return `$${params.length}`; }).join(',')})`);
  // request_id is the primary key, so a replayed event is ignored (at-least-once delivery).
  await q(`insert into usage_events(${COLS.join(',')}) values ${rows.join(',')} on conflict (request_id) do nothing`, params);
  const keyIds = [...new Set(batch.map((e) => e.key_id).filter(Boolean))];
  const ckIds = [...new Set(batch.map((e) => e.client_key_id).filter(Boolean))];
  if (keyIds.length) await q('update provider_keys set last_used_at = now() where id = any($1)', [keyIds]);
  if (ckIds.length) await q('update client_keys set last_used_at = now() where id = any($1)', [ckIds]);
});

void consume('stream:events', async (batch) => {
  for (const ev of batch) {
    if (ev.kind === 'state') {
      await q('insert into key_state_events(key_id,from_state,to_state,reason,at) select $1,$2,$3,$4,to_timestamp($5/1000.0) where exists(select 1 from provider_keys where id=$1)', [ev.keyId, ev.from, ev.to, ev.reason, ev.at]);
      await q('update provider_keys set status=$2, status_reason=$3, status_changed_at=to_timestamp($4/1000.0) where id=$1', [ev.keyId, ev.to, ev.reason, ev.at]);
    }
    if (ev.kind === 'model_disabled')
      await q('update provider_keys set disabled_models = array_append(disabled_models, $2) where id=$1 and not ($2 = any(disabled_models))', [ev.keyId, ev.model]);
    await onEvent(ev).catch((e) => console.error('alert onEvent', e.message));
  }
});

const every = (ms: number, fn: () => Promise<unknown>, name: string) => {
  const run = () => fn().catch((e) => console.error(name, e.message));
  void run();
  setInterval(run, ms);
};

every(5_000, healthTick, 'health');
every(30_000, evaluate, 'alerts');
every(12 * 3600_000, syncPrices, 'prices');
every(3600_000, async () => {
  const s = await getSettings();
  await q(`delete from usage_events where at < now() - make_interval(days => $1)`, [s.retention_days]);
  await q(`delete from probe_results where at < now() - interval '2 days'`);
  await q(`delete from key_state_events where at < now() - interval '90 days'`);
  await q(`delete from alerts where status='resolved' and resolved_at < now() - interval '90 days'`);
}, 'retention');

console.log('relay worker running');
