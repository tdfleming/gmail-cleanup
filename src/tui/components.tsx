import { Box, Text, useAnimation } from 'ink';
import type { ReactNode } from 'react';
import type { RuleAction, RuleStatus } from '../types.js';

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

export const fmt = (n: number) => n.toLocaleString('en-US');

export function Spinner({ color = 'cyan' }: { color?: string }) {
  const { frame } = useAnimation({ interval: 80 });
  return <Text color={color}>{SPINNER_FRAMES[frame % SPINNER_FRAMES.length]}</Text>;
}

export function ProgressBar({ ratio, width = 20 }: { ratio: number; width?: number }) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  const filled = Math.round(clamped * width);
  return (
    <Text>
      <Text color="green">{'█'.repeat(filled)}</Text>
      <Text dimColor>{'░'.repeat(width - filled)}</Text>
    </Text>
  );
}

export function ActionBadge({ action }: { action: RuleAction }) {
  return action === 'trash' ? <Text color="red">trash</Text> : <Text color="yellow">archive</Text>;
}

const STATUS_COLORS: Partial<Record<RuleStatus, string>> = {
  ok: 'green',
  'dry-run': 'cyan',
  partial: 'yellow',
  cancelled: 'yellow',
  failed: 'red',
};

export function StatusText({ status }: { status: RuleStatus }) {
  const color = STATUS_COLORS[status];
  return color ? <Text color={color}>{status}</Text> : <Text dimColor>{status}</Text>;
}

/** A fixed-width, truncating table cell. */
export function Cell({
  width,
  align = 'left',
  children,
}: {
  width: number;
  align?: 'left' | 'right';
  children: ReactNode;
}) {
  return (
    <Box width={width} flexShrink={0} justifyContent={align === 'right' ? 'flex-end' : 'flex-start'} paddingRight={1}>
      <Text wrap="truncate">{children}</Text>
    </Box>
  );
}

export interface KeyHint {
  keys: string;
  label: string;
}

export function KeyHints({ hints }: { hints: KeyHint[] }) {
  return (
    <Box marginTop={1} flexWrap="wrap">
      {hints.map((hint, i) => (
        <Text key={hint.keys}>
          {i > 0 && <Text dimColor> · </Text>}
          <Text bold color="cyan">
            {hint.keys}
          </Text>
          <Text dimColor> {hint.label}</Text>
        </Text>
      ))}
    </Box>
  );
}

export function Header({ account, subtitle }: { account?: string; subtitle: string }) {
  return (
    <Box borderStyle="round" borderColor="cyan" paddingX={1} justifyContent="space-between">
      <Text>
        <Text bold color="cyan">
          Gmail Cleanup
        </Text>
        <Text dimColor> — {subtitle}</Text>
      </Text>
      <Text dimColor>{account ?? 'not connected'}</Text>
    </Box>
  );
}
