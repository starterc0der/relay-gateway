// Incremental reader for the Playground's streamed answer: OpenAI-style `data:` chunks, then one `event: relay` with the attempt record.
export interface SseUpdate { text: string; error: string | null; relay: any | null }

/** Takes buffered stream text; returns what complete events added and the unfinished remainder. */
export function readEvents(buf: string): { update: SseUpdate; rest: string } {
  const update: SseUpdate = { text: '', error: null, relay: null };
  const parts = buf.replace(/\r\n/g, '\n').split('\n\n');
  const rest = parts.pop() ?? '';
  for (const ev of parts) {
    const lines = ev.split('\n');
    const data = lines.filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
    if (!data || data === '[DONE]') continue;
    let j: any; try { j = JSON.parse(data); } catch { continue; }
    if (lines.some((l) => l.trim() === 'event: relay')) { update.relay = j; continue; }
    if (j.error) update.error = j.error.message ?? 'Upstream stream failed';
    for (const c of j.choices ?? []) update.text += c.delta?.content ?? '';
  }
  return { update, rest };
}
