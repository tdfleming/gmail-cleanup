#!/usr/bin/env node
import { authorize } from './auth.js';
import { executeArgs, getHelpText, parseCliArgs } from './cli.js';
import { createRunId, listRuns, loadRun, saveRun, type RunRecord } from './core/history.js';
import {
  checkUndo,
  describeRunChanges,
  describeRunStatus,
  formatTimestamp,
  planUndo,
  recordUndo,
  undoRun,
} from './core/undo.js';
import { loadRules } from './core/rulesStore.js';
import {
  applyPlan,
  planRun,
  scanRules,
  selectRules,
  toExecutionResult,
  type RulePlan,
  type RunEvent,
} from './core/runner.js';
import { createGmailClient, getAccountEmail } from './gmail.js';
import { commandFor, ensureAppDir } from './paths.js';
import { formatSummaryTable, truncateText } from './summary.js';

const fmt = (n: number) => n.toLocaleString('en-US');

function printPlanDetails(plan: RulePlan): void {
  const { scan } = plan;
  if (scan.error) {
    console.error(`    Rule failed: ${scan.error}`);
    return;
  }
  console.log(`    Matched: ${fmt(scan.threadIds.length)} thread(s) (${fmt(scan.totalMessages)} message(s))`);
  if (plan.duplicateCount > 0) {
    console.log(`    Skipped: ${fmt(plan.duplicateCount)} thread(s) already handled by an earlier rule`);
  }
  if (plan.limitedCount > 0) {
    const eligible = plan.targetThreadIds.length + plan.limitedCount;
    console.log(
      `    Capped by --limit: targeting first ${fmt(plan.targetThreadIds.length)} of ${fmt(eligible)} eligible thread(s)`
    );
  }
  if (scan.previews.length > 0) {
    console.log(`    First ${scan.previews.length} subject line(s):`);
    scan.previews.forEach((preview, idx) => {
      console.log(`      ${idx + 1}. ${truncateText(preview.subject, 88)}`);
    });
  }
}

function createCliLogger(totalRules: number): (event: RunEvent) => void {
  let pagedLine = false;
  let applying = false;
  const endPagedLine = () => {
    if (pagedLine) {
      process.stdout.write('\n');
      pagedLine = false;
    }
  };

  return (event) => {
    switch (event.type) {
      case 'scan-start':
        console.log(`[${event.index + 1}/${totalRules}] ${event.rule.name} (${event.rule.action.toUpperCase()})`);
        console.log(`    Query: ${event.rule.query}`);
        break;
      case 'scan-page':
        if (event.pageNumber > 1) {
          pagedLine = true;
          process.stdout.write(
            `\r    Scanning pages... page ${event.pageNumber} (${fmt(event.threads)} threads, ${fmt(event.messages)} messages)`
          );
        }
        break;
      case 'scan-done':
        endPagedLine();
        printPlanDetails(event.plan);
        console.log('');
        break;
      case 'apply-start':
        applying = true;
        console.log(`[${event.index + 1}/${totalRules}] ${event.plan.rule.name} (${event.plan.rule.action.toUpperCase()})`);
        break;
      case 'apply-progress': {
        const p = event.progress;
        process.stdout.write(
          `\r    Applying "${event.plan.rule.action}" via batchModify... batch ${p.completedBatches}/${p.totalBatches} (${fmt(p.processedThreads)}/${fmt(p.totalThreads)} threads, ${fmt(p.processedMessages)}/${fmt(p.totalMessages)} msgs)`
        );
        break;
      }
      case 'apply-done': {
        const { result } = event;
        if (!applying) break; // rule had nothing to apply
        applying = false;
        process.stdout.write('\n');
        if (result.error) {
          console.error(`    Rule failed: ${result.error}`);
        }
        if (result.failedBatches.length > 0) {
          console.warn(
            `    Warning: ${result.failedBatches.length} batch(es) failed (${fmt(result.failedThreadCount)} thread(s)).`
          );
          for (const failure of result.failedBatches.slice(0, 3)) {
            console.warn(
              `      - Batch (${failure.threadIds.length} threads / ${failure.messageCount} msgs): ${failure.error}`
            );
          }
        }
        console.log('');
        break;
      }
    }
  };
}

async function printHistory(): Promise<void> {
  const { runs, invalidFiles } = await listRuns();
  if (runs.length === 0) {
    console.log('No runs recorded yet. Runs are recorded when you execute changes.');
  } else {
    const rows = runs.map((r) => [r.id, formatTimestamp(r.startedAt), r.source, r.account, describeRunChanges(r), describeRunStatus(r)]);
    const headers = ['Run ID', 'When', 'Source', 'Account', 'Changes', 'Status'];
    const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((row) => row[i]!.length)));
    const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i]!)).join('  ').trimEnd();
    console.log(line(headers));
    console.log(line(widths.map((w) => '─'.repeat(w))));
    for (const row of rows) console.log(line(row));
    console.log(`\nUndo a run with: --undo <run-id> (preview), then --execute --undo <run-id> (restore). Or use the TUI: ui, then h.`);
  }
  for (const file of invalidFiles) {
    console.warn(`Warning: could not read ${file}`);
  }
}

async function resolveRun(idOrLast: string): Promise<RunRecord> {
  if (idOrLast !== 'last') return loadRun(idOrLast);
  const { runs } = await listRuns();
  const run = runs.find((r) => !r.undoneAt);
  if (!run) throw new Error('No runs to undo (none recorded, or all already undone).');
  return run;
}

async function undo(idOrLast: string, execute: boolean, reauth: boolean): Promise<void> {
  const run = await resolveRun(idOrLast);
  console.log(`\nUndo run ${run.id}`);
  console.log(`  Made: ${formatTimestamp(run.startedAt)} via ${run.source} on ${run.account}`);
  console.log(`  Changes: ${describeRunChanges(run)}`);

  const auth = await authorize({ reauth });
  const gmail = createGmailClient(auth);
  const account = await getAccountEmail(gmail);

  const { blockers, warnings } = checkUndo(run, account);
  for (const w of warnings) console.warn(`  ⚠ ${w}`);
  if (blockers.length > 0) {
    for (const b of blockers) console.error(`  ✗ ${b}`);
    process.exitCode = 1;
    return;
  }

  console.log('\n  Will restore:');
  for (const op of planUndo(run)) {
    const verb =
      op.removeLabelIds.includes('TRASH') && op.addLabelIds.includes('INBOX')
        ? 'move out of Trash back to the Inbox'
        : op.removeLabelIds.includes('TRASH')
          ? 'move out of Trash (they were not in the Inbox)'
          : 'move back to the Inbox';
    console.log(`    ${fmt(op.messageIds.length).padStart(7)} message(s) from ${op.ruleName}: ${verb}`);
  }

  if (!execute) {
    console.log(`\nDry-run: nothing changed. To restore, run: ${commandFor(`--execute --undo ${run.id}`)}`);
    return;
  }

  console.log('');
  const result = await undoRun(gmail, run, {
    onProgress: (p) => process.stdout.write(`\r  Restoring... ${fmt(p.processedMessages)}/${fmt(p.totalMessages)} messages`),
  });
  process.stdout.write('\n');

  try {
    await saveRun(recordUndo(run, result));
  } catch (err) {
    console.error(`Warning: restored messages but could not update run history: ${(err as Error).message}`);
  }

  console.log(`\n  Restored: ${fmt(result.restoredMessages)} message(s)`);
  if (result.goneMessages > 0) console.log(`  Already permanently deleted: ${fmt(result.goneMessages)}`);
  if (result.failedMessages > 0) {
    console.error(`  Failed: ${fmt(result.failedMessages)} — run the same command again to retry.`);
    for (const e of result.errors.slice(0, 3)) console.error(`    - ${e}`);
    process.exitCode = 1;
  }
}

async function main(): Promise<void> {
  let options;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${(err as Error).message}`);
    process.exitCode = 1;
    return;
  }

  if (options.help) {
    console.log(getHelpText());
    return;
  }

  if (options.history) {
    await printHistory();
    return;
  }

  if (options.undo) {
    await undo(options.undo, options.execute, options.reauth);
    return;
  }

  const { rules, created, filePath: rulesPath } = await loadRules();
  if (created) {
    console.log(`Created ${rulesPath} from the default rules.`);
  }

  const activeRules = selectRules(rules, options.ruleFilter);
  if (activeRules.length === 0) {
    const filterMsg = options.ruleFilter ? ` matching "${options.ruleFilter}"` : '';
    console.log(`No enabled rules found${filterMsg}. Check ${rulesPath}.`);
    return;
  }

  const runStart = new Date();
  const modeBanner = options.execute
    ? 'EXECUTE MODE — Threads WILL be archived/trashed via messages.batchModify'
    : 'DRY-RUN MODE — Read-only preview (no threads will be modified)';

  console.log(`\nGmail Cleanup CLI`);
  console.log(`Mode: ${modeBanner}`);
  if (options.limit) {
    console.log(`Limit: up to ${fmt(options.limit)} thread(s) per rule`);
  }

  const auth = await authorize({ reauth: options.reauth });
  const gmail = createGmailClient(auth);
  const account = await getAccountEmail(gmail);
  console.log(`Account: ${account}`);
  console.log(`Rules queued: ${activeRules.length}\n`);

  const onEvent = createCliLogger(activeRules.length);
  const scans = await scanRules(gmail, activeRules, { limit: options.limit, onEvent });
  const plans = planRun(scans, { limit: options.limit });

  if (!options.execute) {
    const results = plans.map((plan) => toExecutionResult(plan));
    console.log(formatSummaryTable(results, { execute: false, totalDurationMs: Date.now() - runStart.getTime() }));
    console.log(`\nDry-run complete. To apply these changes, run: ${commandFor(executeArgs(process.argv.slice(2)))}`);
    if (results.some((r) => r.status === 'failed')) process.exitCode = 1;
    return;
  }

  console.log('Applying changes...\n');
  const applied = await applyPlan(gmail, plans, {
    batchSize: options.batchSize,
    concurrency: options.concurrency,
    onEvent,
  });

  const entries = applied.flatMap((r) => (r.historyEntry ? [r.historyEntry] : []));
  if (entries.length > 0) {
    const record: RunRecord = {
      version: 1,
      id: createRunId(runStart),
      source: 'cli',
      account,
      startedAt: runStart.toISOString(),
      finishedAt: new Date().toISOString(),
      entries,
    };
    try {
      const savedPath = await saveRun(record);
      console.log(`Run recorded as ${record.id} (${savedPath})\n`);
    } catch (err) {
      console.error(`Warning: failed to save run history: ${(err as Error).message}\n`);
    }
  }

  const results = plans.map((plan, i) => toExecutionResult(plan, applied[i]));
  console.log(formatSummaryTable(results, { execute: true, totalDurationMs: Date.now() - runStart.getTime() }));

  if (results.some((r) => r.status === 'failed' || r.status === 'partial')) {
    process.exitCode = 1;
  }
}

// Make sure the folder for credentials, token, rules and history exists (first run of the executable).
ensureAppDir();

if (process.argv[2] === 'ui') {
  // `gmail-cleanup ui` launches the terminal UI (src/tui/index.tsx renders on import).
  process.env.NODE_ENV ??= 'production';
  await import('./tui/index.js');
} else {
  main().catch((err: unknown) => {
    console.error(`\nFatal error: ${(err as Error).message}`);
    process.exitCode = 1;
  });
}
