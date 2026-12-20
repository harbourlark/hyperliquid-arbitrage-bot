export function fmtUsd(value: number): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(2)}`;
}

export function fmtPrice(value: number): string {
  if (!Number.isFinite(value)) return 'n/a';
  const abs = Math.abs(value);
  if (abs >= 1000) return value.toFixed(2);
  if (abs >= 10) return value.toFixed(4);
  if (abs >= 0.1) return value.toFixed(5);
  return value.toFixed(6);
}

export function fmtSigned(value: number, decimals = 2, suffix = ''): string {
  const prefix = value >= 0 ? '+' : '';
  return `${prefix}${value.toFixed(decimals)}${suffix}`;
}

export interface TableColumn<T> {
  header: string;
  align?: 'left' | 'right';
  value: (row: T) => string;
}

export function renderTable<T>(rows: T[], columns: TableColumn<T>[]): string {
  const matrix = rows.map((row) => columns.map((col) => col.value(row)));
  const widths = columns.map((col, idx) => {
    const maxCell = matrix.reduce((acc, r) => Math.max(acc, (r[idx] ?? '').length), 0);
    return Math.max(col.header.length, maxCell);
  });

  const pad = (text: string, width: number, align: 'left' | 'right' = 'left'): string =>
    align === 'right' ? text.padStart(width) : text.padEnd(width);

  const headerLine = columns
    .map((col, idx) => pad(col.header, widths[idx] ?? 0, col.align))
    .join('  ');
  const sepLine = widths.map((w) => '-'.repeat(w)).join('  ');
  const bodyLines = matrix.map((cells) =>
    cells.map((cell, idx) => pad(cell, widths[idx] ?? 0, columns[idx]?.align)).join('  '),
  );

  return [headerLine, sepLine, ...bodyLines].join('\n');
}
