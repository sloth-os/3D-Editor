/** Rows as comma-separated values; a leading = + - @ would be a formula to a spreadsheet and is marked as text. */
export function tableCsv(rows: readonly (readonly (string | number)[])[]): string {
  const cell = (v: string | number) => {
    const s = typeof v === 'string' ? v.replace(/^(?=[=+\-@\t])/, "'") : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(',')).join('\n') + '\n';
}
