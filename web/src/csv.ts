/** One CSV cell: quoted when needed, and text that a spreadsheet would run as a formula (=, +, -, @) is prefixed with '. */
export function csvCell(v: unknown) {
  let s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
