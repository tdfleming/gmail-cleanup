import type { CleanupRule } from './types.js';

/**
 * Default Gmail cleanup rules, used to seed `rules.json` the first time the
 * tool runs. After that, edit `rules.json` (or use the TUI rules editor) —
 * changes here no longer affect an existing `rules.json`.
 *
 * Tips:
 * - Any valid Gmail search bar query works in `query`.
 * - Trash rules are placed before archive rules so threads scheduled for
 *   trashing are not needlessly archived first.
 * - Set `enabled: false` on any rule to temporarily skip it.
 */
export const DEFAULT_RULES: readonly CleanupRule[] = [
  {
    name: 'promotions-30d',
    description: 'Trash unstarred promotional threads older than 30 days',
    query: 'category:promotions older_than:30d -is:starred',
    action: 'trash',
    enabled: true,
  },
  {
    name: 'social-14d',
    description: 'Trash unstarred social notifications older than 14 days',
    query: 'category:social older_than:14d -is:starred',
    action: 'trash',
    enabled: true,
  },
  {
    name: 'updates-forums-14d',
    description: 'Archive unstarred Updates and Forums threads in Inbox older than 14 days',
    query: 'in:inbox (category:updates OR category:forums) older_than:14d -is:starred',
    action: 'archive',
    enabled: true,
  },
  {
    name: 'read-newsletters-7d',
    description: 'Archive read unstarred mailing-list/unsubscribe threads older than 7 days',
    query: 'in:inbox unsubscribe is:read older_than:7d -is:starred',
    action: 'archive',
    enabled: true,
  },
  {
    name: 'archive-before-2025',
    description: 'Archive all unstarred Inbox threads before Jan 1, 2025',
    query: 'in:inbox before:2025/01/01 -is:starred',
    action: 'archive',
    enabled: true,
  },
];
