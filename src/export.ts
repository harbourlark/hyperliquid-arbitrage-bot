import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface CsvColumn<T> {
  header: string;
  value: (row: T) => string | number | boolean | null | undefined;
}

export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function formatCsv<T>(rows: readonly T[], columns: readonly CsvColumn<T>[]): string {
  const header = columns.map((c) => escapeCsvCell(c.header)).join(',');
  const body = rows.map((row) => columns.map((c) => escapeCsvCell(c.value(row))).join(','));
  return [header, ...body].join('\n') + '\n';
}

export function exportToFile<T>(
  filePath: string,
  jsonPayload: unknown,
  csvRows: readonly T[],
  csvColumns: readonly CsvColumn<T>[],
): 'csv' | 'json' {
  const dir = dirname(filePath);
  if (dir && dir !== '.') {
    mkdirSync(dir, { recursive: true });
  }
  const isCsv = filePath.toLowerCase().endsWith('.csv');
  const content = isCsv
    ? formatCsv(csvRows, csvColumns)
    : `${JSON.stringify(jsonPayload, null, 2)}\n`;
  writeFileSync(filePath, content, 'utf8');
  return isCsv ? 'csv' : 'json';
}
