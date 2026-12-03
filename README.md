# Gmail Cleanup

A local TypeScript CLI and terminal UI to systematically clean up your Gmail inbox using the official Gmail REST API. Prebuilt single-file executables for macOS, Linux and Windows are on the [Releases page](https://github.com/tdfleming/gmail-cleanup/releases/latest), and the release notes walk through setup.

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
   - Choose **External** user type (unless using a Google Workspace internal org) and fill in an app name and your email. Leave **App logo** empty: uploading a logo makes Google require verification before you can publish.
   - Under **Test users**, add the Gmail address you want to clean up (needed only while the app is in Testing; see step 6).
   - Under **Data Access / Scopes**, add `https://www.googleapis.com/auth/gmail.modify`.
4. Create an **OAuth Client ID**:
   - Go to **Clients** (or **APIs & Services → Credentials → Create Credentials → OAuth client ID**).
   - Select **Desktop app** as the Application type and give it a name (e.g., `Gmail Cleanup CLI`).
   - Click **Create**, then click **Download JSON**.
5. Save the downloaded file as `credentials.json` in the root of this repository (next to `package.json`). For the standalone executable, put it in the data folder instead (see [Standalone Executable](#standalone-executable-no-nodejs-needed)).
6. **Publish the app (recommended).** In **Testing**, Google expires your sign-in every 7 days. To stop that, go to **Google Auth Platform → Audience**, click **Publish app**, then **Confirm**. The status changes to **In production**.
   - **You don't need Google's verification for personal use.** Google says apps with restricted scopes like `gmail.modify` "will need" verification, but an unverified app works fine for you. You'll see a "Google hasn't verified this app" screen when signing in: click **Advanced → Go to (your app name) (unsafe)**. That's expected for an app you made yourself.
   - **Limits of an unverified app:** at most 100 Google accounts can ever sign in with it, and each sees that warning. Verification (Google's review plus a paid annual security assessment for restricted scopes) only matters if you want to offer your OAuth client to other people. Everyone else using this tool can create their own client, as above.
   - **If you published after signing in,** sign in once more (`--reauth`, or `R` on the terminal UI's home screen). Sign-ins issued while the app was in Testing keep their 7-day expiry.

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
2. **Scan** (`enter`): read-only. A live table fills in matched, will-modify, and skipped counts per rule. Use `↑↓` to see each rule's query and sample subjects, and `r` to rescan.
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

**Signing in:** if your Google sign-in has expired, the TUI says so and `r` signs you in again. To sign in again or switch Google accounts at any other time, press `R` on the home screen. Press `?` anytime for the keyboard shortcuts.

### CLI

The examples below run from source. With the [standalone executable](#standalone-executable-no-nodejs-needed) or an [installed command](#compile--install-a-command-requires-nodejs), write `gmail-cleanup` instead of `npm start --` (for example `gmail-cleanup --execute --limit 50`). `--help` always shows examples for the way you're running it.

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

On first run, `rules.json` is created from the defaults in [`src/rules.ts`](./src/rules.ts), in the project root when running from source, or in the data folder for the [standalone executable](#standalone-executable-no-nodejs-needed) (`--help` shows the location). After that, `rules.json` is the source of truth. It is validated on load (unique names, non-empty queries, `archive`/`trash` actions), and the tool refuses to run if it is invalid.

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

> **Token expired?** If you see `invalid_grant`, your sign-in expired or was revoked. Run `npm start -- --reauth` (or `gmail-cleanup --reauth`, or press `r` when the terminal UI says your sign-in expired). If it keeps happening every week, your OAuth app is still in Testing: publish it (step 6 of the OAuth setup).

## Standalone Executable (no Node.js needed)

**Prebuilt executables** for macOS, Linux and Windows are on the [Releases page](https://github.com/tdfleming/gmail-cleanup/releases/latest). The release notes walk through installing one and setting up Google sign-in.

To build one yourself, use [Bun](https://bun.sh) (`brew install bun`):

```bash
npm run compile        # this machine → release/gmail-cleanup
npm run compile:all    # macOS (arm64, x64), Linux (x64, arm64), Windows (x64) → release/gmail-cleanup-<platform>
```

Copy the executable for the target machine anywhere on its `PATH` (e.g. `~/.local/bin/gmail-cleanup`) and run it as `gmail-cleanup` or `gmail-cleanup ui`. Each file is 85–115 MB because it embeds the runtime. To update an installed copy after rebuilding: `npm run compile && install -m 755 release/gmail-cleanup ~/.local/bin/`.

**Where it keeps files:** the executable has no project folder, so it uses a per-user config folder instead. It creates the folder on first run, and `gmail-cleanup --help` prints the exact path.
- macOS/Linux: `~/.config/gmail-cleanup/` (or `$XDG_CONFIG_HOME/gmail-cleanup/`)
- Windows: `%APPDATA%\gmail-cleanup\`
- Override with `GMAIL_CLEANUP_DIR`.

On a new machine, copy `credentials.json` into that folder (and `rules.json` too, if you want your rules). The first run opens the browser to sign in and creates `token.json` there. To carry over your existing setup from this project folder:

```bash
mkdir -p ~/.config/gmail-cleanup
cp credentials.json rules.json ~/.config/gmail-cleanup/
cp token.json ~/.config/gmail-cleanup/          # optional: skips signing in again
cp -R .gmail-cleanup ~/.config/gmail-cleanup/   # run history, so past runs can still be undone
```

After copying, the executable and the project folder each have their own rules and history; changes in one don't appear in the other.

**macOS:** the executables are ad-hoc signed, not signed with an Apple Developer ID. If a copied executable won't open ("cannot be verified"), clear the download quarantine: `xattr -d com.apple.quarantine gmail-cleanup`.

### Releases (GitHub Actions)

- **CI** (`.github/workflows/ci.yml`): typecheck, tests and build on every push to `main` and on pull requests.
- **Release** (`.github/workflows/release.yml`): runs on `v*` tags. It builds all five executables, runs `scripts/smoke-test.sh` on each one on its own OS (macOS arm64 and Intel, Linux x64 and arm64, Windows), then publishes them with a `SHA256SUMS.txt` as a GitHub Release.

**Making a release:**

1. Bump the version and push, then wait for CI to pass on that commit:
   ```bash
   npm version 1.2.3 --no-git-tag-version
   git commit -am "Release v1.2.3" && git push
   gh run list --workflow ci.yml --limit 1   # wait until it shows "success" (or check the Actions tab)
   ```
2. Tag that commit with the changes as the tag message, and push the tag. The Release workflow builds, tests and publishes:
   ```bash
   git tag -a v1.2.3 -m "- **Windows:** fixed sign-in" -m "- Added the --foo option"
   git push origin v1.2.3
   ```
   The tag message becomes the release's **What's changed** section. Write it as Markdown bullets. A first line that's just the version (`v1.2.3`) is dropped, and Git strips lines starting with `#`, so don't use headings. For a longer list, write it in a file and use `git tag -a v1.2.3 -F changes.md`. Each `-m` becomes its own paragraph; a file gives a tighter list.

The release notes are put together by `scripts/release-notes.sh`:
- **`.github/release-notes.md`:** download and setup instructions, the same for every release. Edits apply from the next tag on; published releases keep their notes until you edit them.
- **What's changed:** from the tag message. If the tag has no message, the workflow warns and the release is published without this section; add it afterwards with `gh release edit v1.2.3 --notes-file …`.
- **GitHub's generated changelog:** only lists merged pull requests, so for commits pushed straight to `main` it's just a compare link.

Preview the notes for any tag with `scripts/release-notes.sh v1.2.3`.

To build and test all platforms without publishing, start the Release workflow by hand: **Actions → Release → Run workflow** (or `gh workflow run release.yml`). The run's summary page also previews the release notes for the latest tag.

## Compile & Install a Command (requires Node.js)

```bash
npm run build        # compiles TypeScript to dist/ (cleans it first)
npm link             # installs a global `gmail-cleanup` command pointing at this folder
```

Then, from any directory:

```bash
gmail-cleanup                 # dry-run (same options as npm start)
gmail-cleanup --execute
gmail-cleanup --history
gmail-cleanup ui              # terminal UI
```

The command reads `credentials.json`, `token.json`, `rules.json` and `.gmail-cleanup/` from this project folder, whatever directory you run it in. Set `GMAIL_CLEANUP_DIR` to keep them somewhere else. After pulling changes, run `npm run build` again. To remove the command, run `npm unlink -g gmail-cleanup`.

Without linking, run the compiled build with `npm run start:dist` or `npm run ui:dist`.

## Development

```bash
npm run typecheck
npm test
npm run build
npm run compile && scripts/smoke-test.sh release/gmail-cleanup   # build and smoke-test the executable
```

## License

[MIT](LICENSE)
