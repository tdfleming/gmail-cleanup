Clean up Gmail in bulk using rules built from ordinary Gmail searches: trash or archive matching threads, look through them first, and undo a run if you change your mind. Comes as an interactive terminal UI and a scriptable CLI, each a single executable with nothing else to install.

> Runs only on your computer: your mail and Google sign-in never go anywhere except Google. Every run is a **dry run** (read-only preview) unless you pass `--execute` or confirm in the UI.

## Download

| Platform | File |
| :--- | :--- |
| macOS, Apple Silicon (M1 or later) | `gmail-cleanup-darwin-arm64` |
| macOS, Intel | `gmail-cleanup-darwin-x64` |
| Linux, x64 | `gmail-cleanup-linux-x64` |
| Linux, arm64 | `gmail-cleanup-linux-arm64` |
| Windows, x64 | `gmail-cleanup-windows-x64.exe` |

`SHA256SUMS.txt` has checksums for verifying downloads (`shasum -a 256 -c SHA256SUMS.txt --ignore-missing`).

## Setup

### 1. Install the executable

**macOS / Linux:** download the file for your machine, then:

```bash
mkdir -p ~/.local/bin
mv ~/Downloads/gmail-cleanup-darwin-arm64 ~/.local/bin/gmail-cleanup   # use the file you downloaded
chmod +x ~/.local/bin/gmail-cleanup
```

Make sure `~/.local/bin` is on your `PATH`, or run it with the full path.

**macOS only:** the executables aren't signed with an Apple Developer ID, so macOS blocks a downloaded copy ("cannot be verified"). Clear that once with:

```bash
xattr -d com.apple.quarantine ~/.local/bin/gmail-cleanup
```

**Windows:** download `gmail-cleanup-windows-x64.exe`, rename it to `gmail-cleanup.exe`, and put it in a folder of your choice. Run it from PowerShell or Windows Terminal; double-clicking won't work because it's a terminal program. If SmartScreen shows "Windows protected your PC", click **More info → Run anyway**.

### 2. Create a Google OAuth client (one time, about 5 minutes)

The tool talks to Gmail with your own Google Cloud OAuth client, so no third party is ever involved.

1. In the [Google Cloud Console](https://console.cloud.google.com/), create (or select) a project.
2. **APIs & Services → Library:** search for **Gmail API** and click **Enable**.
3. **Google Auth Platform → Branding / Audience** (or **APIs & Services → OAuth consent screen**):
   - choose **External**, and enter an app name and your email. Leave **App logo** empty: a logo makes Google require verification before you can publish;
   - under **Test users**, add the Gmail address you want to clean up;
   - under **Data Access**, add the scope `https://www.googleapis.com/auth/gmail.modify`.
4. **Clients → Create client** (or **Credentials → Create Credentials → OAuth client ID**): choose **Desktop app**, click **Create**, then **Download JSON**.
5. **Audience → Publish app → Confirm** (recommended). Apps left in **Testing** have their sign-in expire every 7 days. Google notes that apps using restricted scopes "will need" verification, but you don't need it for your own use: an unverified app works for up to 100 Google accounts, each of which clicks through a "Google hasn't verified this app" screen.

### 3. Put `credentials.json` in the data folder

Rename the downloaded file to `credentials.json` and move it into the data folder:

| OS | Data folder |
| :--- | :--- |
| macOS / Linux | `~/.config/gmail-cleanup/` |
| Windows | `%APPDATA%\gmail-cleanup\` |

```bash
mkdir -p ~/.config/gmail-cleanup
mv ~/Downloads/client_secret_*.json ~/.config/gmail-cleanup/credentials.json
```

`gmail-cleanup --help` prints the exact folder. To keep the files somewhere else, set `GMAIL_CLEANUP_DIR`. Your sign-in token (`token.json`), rules (`rules.json`) and run history are kept in the same folder.

### 4. First run

```bash
gmail-cleanup ui
```

Your browser opens for Google sign-in (if it doesn't, open the link that's shown). Google warns that the app isn't verified. That's expected for an OAuth app you created yourself: click **Advanced → Go to (your app name) (unsafe)** (or **Continue**), then allow access. Then:

1. **Select rules:** five starter rules are checked. Press `e` to edit them or add your own.
2. **Scan** (`enter`): read-only; shows how many threads each rule matches.
3. **Review** (`enter` on a rule): browse the threads and keep any you want to leave alone.
4. **Apply** (`x`, then `y`): trash or archive. `Ctrl+C` stops safely after the current batch.
5. **Undo** (`h`, then `u`): restores a past run.

Press `?` anytime for keyboard shortcuts.

## Command line

```bash
gmail-cleanup                    # dry run of all enabled rules (no changes)
gmail-cleanup --execute          # apply them
gmail-cleanup --rule promotions  # only rules whose name contains "promotions"
gmail-cleanup --execute --limit 50   # a cautious first run: at most 50 threads per rule
gmail-cleanup --history          # past runs
gmail-cleanup --undo last        # preview undoing the latest run; add --execute to restore
gmail-cleanup --help             # all options
```

## Good to know

- **Starter rules** trash promotions over 30 days old and social notifications over 14 days, and archive older updates, forum mail and read newsletters, plus anything in the Inbox from before 2025. Every starter rule skips starred threads. Check the rules in the UI before your first execute.
- **Trash isn't permanent right away.** Gmail deletes trashed mail after 30 days, so undo works within that window.
- **Signed out every week?** Your OAuth app is still in Testing, where Google expires sign-ins after 7 days. Publish it (step 5 of "Create a Google OAuth client" above), then sign in once more with `R` on the UI's home screen or `gmail-cleanup --reauth`. Sign-ins issued while in Testing keep their 7-day expiry.
- **Docs and source:** see the [README](https://github.com/tdfleming/gmail-cleanup#readme).
