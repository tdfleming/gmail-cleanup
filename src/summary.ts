import type { RuleExecutionResult } from './types.js';

interface TableColumn {
  header: string;
  align: 'left' | 'right';
}

function formatNumber(n: number): string {
  return n.toLocaleString('en-US');
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const mins = Math.floor(seconds / 60);
  const remSeconds = Math.round(seconds % 60);
  return `${mins}m ${remSeconds}s`;
}

export function truncateText(text: string, maxLength: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, Math.max(0, maxLength - 1))}…`;
}

function padCell(value: string, width: number, align: 'left' | 'right'): string {
  return align === 'right' ? value.padStart(width) : value.padEnd(width);
}

function renderBorder(widths: number[], left: string, mid: string, right: string): string {
  return `${left}${widths.map((w) => '─'.repeat(w + 2)).join(mid)}${right}`;
}

function renderRow(cells: string[], widths: number[], columns: TableColumn[]): string {
  const padded = cells.map((cell, i) => ` ${padCell(cell, widths[i]!, columns[i]!.align)} `);
  return `│${padded.join('│')}│`;
}

export function formatSummaryTable(
  results: readonly RuleExecutionResult[],
  options: { execute: boolean; totalDurationMs: number }
): string {
  const columns: TableColumn[] = [
    { header: 'Rule', align: 'left' },
    { header: 'Action', align: 'left' },
    { header: 'Matched', align: 'right' },
    { header: options.execute ? 'Modified' : 'Would Modify', align: 'right' },
    { header: 'Skipped', align: 'right' },
    { header: 'Failed', align: 'right' },
    { header: 'Status', align: 'left' },
  ];

  const dataRows: string[][] = results.map((r) => [
    r.rule.name,
    r.rule.action,
    formatNumber(r.matchedCount),
    formatNumber(options.execute ? r.modifiedCount : r.targetCount),
    formatNumber(r.skippedCount),
    formatNumber(r.failedCount),
    r.status,
  ]);

  const totalMatched = results.reduce((sum, r) => sum + r.matchedCount, 0);
  const totalPrimary = results.reduce(
    (sum, r) => sum + (options.execute ? r.modifiedCount : r.targetCount),
    0
  );
  const totalSkipped = results.reduce((sum, r) => sum + r.skippedCount, 0);
  const totalFailed = results.reduce((sum, r) => sum + r.failedCount, 0);

  const footerRow = [
    'TOTAL',
    `${results.length} rule${results.length === 1 ? '' : 's'}`,
    formatNumber(totalMatched),
    formatNumber(totalPrimary),
    formatNumber(totalSkipped),
    formatNumber(totalFailed),
    formatDuration(options.totalDurationMs),
  ];

  const widths = columns.map((col, i) => {
    const allValues = [col.header, ...dataRows.map((row) => row[i]!), footerRow[i]!];
    return Math.max(...allValues.map((v) => v.length));
  });

  const modeLabel = options.execute
    ? 'EXECUTE MODE (changes applied)'
    : 'DRY-RUN MODE (no changes made)';

  const lines = [
    `Summary — ${modeLabel}`,
    renderBorder(widths, '┌', '┬', '┐'),
    renderRow(
      columns.map((c) => c.header),
      widths,
      columns
    ),
    renderBorder(widths, '├', '┼', '┤'),
    ...dataRows.map((row) => renderRow(row, widths, columns)),
    renderBorder(widths, '├', '┼', '┤'),
    renderRow(footerRow, widths, columns),
    renderBorder(widths, '└', '┴', '┘'),
  ];

  return lines.join('\n');
}
