# Gmail Cleanup

A local TypeScript CLI and terminal UI to systematically clean up your Gmail inbox using the official Gmail REST API (`googleapis`).

## Features

- **OAuth2 Desktop App flow** using the `gmail.modify` scope (`credentials.json` + locally cached `token.json` with `0600` permissions and automatic token refresh persistence).
- **Configurable rules** in `rules.json` (created from the defaults on first run) supporting standard Gmail search queries with `archive` and `trash` actions.
- **Scan, then apply**: every rule is scanned first; execute then modifies exactly the scanned threads (no re-query). Threads already handled by an earlier rule are skipped.
- **Run history**: every execute run records what it changed in `.gmail-cleanup/history/` (gitignored), including which messages were in the Inbox, so runs can be undone.
- **Safe by default**: runs in `--dry-run` mode unless `--execute` is explicitly passed, displaying matched thread counts and the first 5 subject lines per rule.
- **Paginated & rate-limit safe**: paginates through all matching messages/threads and modifies them in bulk via `users.messages.batchModify` (up to 1,000 messages per API call) in paced, bounded-concurrency waves with exponential backoff on `429` / rate-limit / `5xx` errors.
- **Summary table**: prints a formatted summary table at the end of every run.

## 1. Google Cloud Console OAuth Setup

1. Open the [Google Cloud Console](https://console.cloud.google.com/) and create (or select) a project.
2. Enable the **Gmail API**:
   - Go to **APIs & Services → Library**, search for **Gmail API**, and click **Enable**.
3. Configure the **OAuth consent screen**:
   - Go to **Google Auth Platform → Branding / Audience** (or **APIs & Services → OAuth consent screen**).
   - Choose **External** user type (unless using a Google Workspace internal org), fill in an app name and your email, and keep the app in **Testing** mode.
   - Under **Test users**, add the Gmail address you want to clean up.
   - Under **Data Access / Scopes**, add `https://www.googleapis.com/auth/gmail.modify`.
4. Create an **OAuth Client ID**:
   - Go to **Clients** (or **APIs & Services → Credentials → Create Credentials → OAuth client ID**).
   - Select **Desktop app** as the Application type and give it a name (e.g., `Gmail Cleanup CLI`).
   - Click **Create**, then click **Download JSON**.
5. Save the downloaded file as `credentials.json` in the root of this repository (next to `package.json`).

> Both `credentials.json` and `token.json` are listed in `.gitignore` and should never be committed.

## 2. Install Dependencies

```bash
npm install
```

## 3. Usage

### Terminal UI (interactive)

```bash
npm run ui
```

Opens a full-screen terminal app:

1. **Select rules**: all enabled rules start checked. `space` toggles one for this session (it doesn't change `rules.json`), `a` selects all or none.
2. **Scan** (`enter`): read-only. A live table fills in matched, will-modify, and skipped counts per rule. Use `↑↓` to see each rule's query and sample subjects.
3. **Review threads** (`enter` on a rule, optional): browse every thread the rule will touch (date, sender, subject, unread marker, snippet). Details load 50 threads at a time as you scroll.
   - `space` keeps or includes a thread, and `f` does the same for every loaded thread from that sender.
   - `/` filters by subject or sender. `a`/`n` include or keep everything shown (only the matches while filtering).
   - `L` loads details for all threads, so filters cover all of them.
   - Kept threads are left out of execute. `[~]` marks a thread you kept from this rule that a later rule will still modify.
4. **Confirm** (`x`): shows exactly how many threads and messages will be trashed or archived. Press `y` to apply, `n`/`esc` to go back.
5. **Execute**: per-rule progress bars. `Ctrl+C` stops after the current batch, and the work already done is still recorded in history.
6. **Done**: summary table and the run ID. The summary is reprinted to your terminal when you quit.

**Editing rules:** press `e` on the home screen.
- `enter` edits a rule and `n` adds one. In the editor, `ctrl+t` tests the query against Gmail and shows the match count and sample subjects before you save.
- `space` enables or disables a rule, `shift+↑↓` (or `K`/`J`) reorders, and `d` deletes after asking.
- Every change is validated with the same checks the CLI uses and saved to `rules.json` immediately.

**History & undo:** press `h` on the home screen to see past runs (from the TUI or the CLI). `u` undoes the highlighted run after a confirmation that shows exactly what will be restored.

If your Google sign-in has expired, the TUI says so and `r` signs you in again. Press `?` anytime for the keyboard shortcuts.

### CLI

### Dry-Run (Default)

Lists matched thread counts and previews the first 5 subject lines per rule without modifying Gmail. On the first run, your browser opens to authorize the app and caches `token.json` locally.

```bash
npm start
# or explicitly:
npm run dry-run
```

### Execute Cleanup

Explicitly pass `--execute` (or run `npm run execute`) to apply actions:

```bash
npm run execute
```

### History & Undo

Every execute run is recorded in `.gmail-cleanup/history/`. Undo restores the state from before the run:
- **Trashed messages** come out of Trash.
- **The Inbox** gets back only the messages that were in it before the run.
- **Order:** rules are reversed newest-first.
- **Safety checks:** undo is refused for a different signed-in account or a run that's already undone.
- **Deleted trash:** Gmail permanently deletes trash after 30 days. Those messages are skipped and reported, and the rest are still restored.
- **Retries:** if an undo stops partway, running it again is safe.

```bash
npm start -- --history              # list runs (no sign-in needed)
npm start -- --undo last            # preview undoing the most recent run
npm run execute -- --undo last      # undo it
npm run execute -- --undo <run-id>  # undo a specific run
```

### Additional CLI Options

```bash
# Run only rules matching a name substring
npm start -- --rule promotions

# Cap modifications per rule (great for a cautious first execute run)
npm run execute -- --limit 50

# Tune batchModify size (1–1000, default 1000) and wave concurrency (default 2)
npm run execute -- --batch-size 1000 --concurrency 2

# Force a fresh Google sign-in flow (recreates token.json)
npm start -- --reauth

# Show all options
npm start -- --help
```

## 4. Rules (`rules.json`)

On first run, `rules.json` is created in the project root from the defaults in [`src/rules.ts`](./src/rules.ts). After that, `rules.json` is the source of truth. It is validated on load (unique names, non-empty queries, `archive`/`trash` actions), and the tool refuses to run if it is invalid.

```json
{
  "version": 1,
  "rules": [
    { "name": "promotions-30d", "query": "category:promotions older_than:30d -is:starred", "action": "trash", "enabled": true }
  ]
}
```

Default rules:

| Rule | Action | Gmail Query |
| :--- | :--- | :--- |
| `promotions-30d` | `trash` | `category:promotions older_than:30d -is:starred` |
| `social-14d` | `trash` | `category:social older_than:14d -is:starred` |
| `updates-forums-14d` | `archive` | `in:inbox (category:updates OR category:forums) older_than:14d -is:starred` |
| `read-newsletters-7d` | `archive` | `in:inbox unsubscribe is:read older_than:7d -is:starred` |
| `archive-before-2025` | `archive` | `in:inbox before:2025/01/01 -is:starred` |

Edit rules in the TUI (`npm run ui`, then `e`) or directly in `rules.json` to add, reorder, disable (`enabled: false`), or modify them. Rules run in order; a thread one rule trashes is skipped by later rules, and a thread one rule archives is skipped by later archive rules.

> **Token expired?** If you see `invalid_grant`, your refresh token expired (Google expires them after 7 days while the OAuth app is in Testing mode). Run `npm start -- --reauth`.

## Development

```bash
npm run typecheck
npm test
npm run build
```
