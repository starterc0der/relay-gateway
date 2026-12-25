// Minimal Markdown parser for model answers. Produces plain data that React renders as elements,
// so model output can never inject HTML or scripts into the dashboard.
// shortcut: no nested lists, images or table alignment; add them (or a vetted library + sanitizer) if answers need them

export type Inline = { t: 'text' | 'code' | 'b' | 'i'; v: string } | { t: 'a'; v: string; href: string };
export type Block =
  | { t: 'p'; lines: Inline[][] }
  | { t: 'h'; level: number; v: Inline[] }
  | { t: 'ul'; items: Inline[][] }
  | { t: 'ol'; items: Inline[][] }
  | { t: 'quote'; lines: Inline[][] }
  | { t: 'code'; lang: string; v: string }
  | { t: 'hr' }
  | { t: 'table'; head: Inline[][]; rows: Inline[][][] };

const INLINE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\[[^\]\n]+\]\([^)\s]+\)|\*[^*\s\n][^*\n]*\*|_[^_\s\n][^_\n]*_)/g;

export function inline(s: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const m of s.matchAll(INLINE)) {
    const tok = m[0], at = m.index!;
    // _x_ inside a word (snake_case_names) is not italics
    if (tok[0] === '_' && !tok.startsWith('__') && /\w/.test(s[at - 1] ?? '')) continue;
    if (at > last) out.push({ t: 'text', v: s.slice(last, at) });
    if (tok[0] === '`') out.push({ t: 'code', v: tok.slice(1, -1) });
    else if (tok.startsWith('**') || tok.startsWith('__')) out.push({ t: 'b', v: tok.slice(2, -2) });
    else if (tok[0] === '[') {
      const [, text, href] = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(tok)!;
      out.push(/^https?:\/\//i.test(href) ? { t: 'a', v: text, href } : { t: 'text', v: tok }); // only http(s) links
    } else out.push({ t: 'i', v: tok.slice(1, -1) });
    last = at + tok.length;
  }
  if (last < s.length) out.push({ t: 'text', v: s.slice(last) });
  return out;
}

const HR = /^\s*([-*_])(\s*\1){2,}\s*$/;
const ROW = /^\s*\|.*\|\s*$/;
const SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const cells = (row: string) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim()));

export function parseMd(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = /^\s*```\s*([\w+-]*)/.exec(line);
    if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) body.push(lines[i]);
      out.push({ t: 'code', lang: fence[1], v: body.join('\n') });
      i++; continue;
    }
    if (!line.trim()) { i++; continue; }
    if (HR.test(line)) { out.push({ t: 'hr' }); i++; continue; }
    if (ROW.test(line) && SEP.test(lines[i + 1] ?? '')) {
      const head = cells(line), rows: Inline[][][] = [];
      for (i += 2; i < lines.length && ROW.test(lines[i]); i++) rows.push(cells(lines[i]));
      out.push({ t: 'table', head, rows }); continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) { out.push({ t: 'h', level: h[1].length, v: inline(h[2].replace(/\s#+\s*$/, '')) }); i++; continue; }
    const listRe = /^\s*([-*+]|\d+[.)])\s+(.*)$/;
    const li = listRe.exec(line);
    if (li) {
      const t = /\d/.test(li[1]) ? 'ol' : 'ul', items: Inline[][] = [];
      for (let m; i < lines.length && (m = listRe.exec(lines[i])) && /\d/.test(m[1]) === (t === 'ol'); i++) items.push(inline(m[2]));
      out.push({ t, items } as Block); continue;
    }
    if (/^\s*>/.test(line)) {
      const q: Inline[][] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) q.push(inline(lines[i].replace(/^\s*>\s?/, '')));
      out.push({ t: 'quote', lines: q }); continue;
    }
    const p: Inline[][] = [];
    for (; i < lines.length && lines[i].trim() && !HR.test(lines[i]) && !(ROW.test(lines[i]) && SEP.test(lines[i + 1] ?? '')) && !/^\s*```|^#{1,6}\s|^\s*([-*+]|\d+[.)])\s|^\s*>/.test(lines[i]); i++) p.push(inline(lines[i]));
    out.push({ t: 'p', lines: p });
  }
  return out;
}
