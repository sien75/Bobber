# AGENTS.md — Bobber

## Git Workflow (Must Commit & Push via `my-server`)

**Never run `git commit` or `git push` directly from the local machine.**

- `my-server` repository path: `~/GithubCode/Bobber`
- Commit identity: use the git `user.name` and `user.email` already configured on `my-server`

### Pre-Commit Sensitive Information Check

Before every commit, check for the following three categories. If any potential issue is found, confirm with the user first; if none are found, state so explicitly:

1. **Local paths & usernames**: `/Users/<name>`, `/home/<name>`, local hostnames, etc.
2. **Credentials & secrets**: API keys, tokens, `.env` files, private keys, etc.
3. **Personal data & private addresses**: email addresses, phone numbers, internal domains/IPs, runtime `.db`/`.sqlite`/log files, etc.

### Commit Procedure

1. **Verify scope and check for sensitive data locally**
   - Run `git status` and `git diff` locally to review the files and changes to be committed. Complete the sensitive information check and confirm with the user.
2. **Connect to `my-server` and sync with remote**
   - Run `ssh my-server`, enter `~/GithubCode/Bobber`, and run `git pull` to stay up to date with the remote.
3. **Transfer local changes to `my-server`**
   - Modified tracked files: generate a patch locally (e.g., `git diff`), send it to `my-server:~/GithubCode/Bobber`, and apply it with `git apply`.
   - New untracked files or deletions: transfer new files via `tar` or file copy, and mirror any file deletions on `my-server`.
4. **Commit and push on `my-server`**
   - Verify the repository's configured git identity (`git config user.name` and `git config user.email`).
   - Run `git add`, `git commit`, and `git push`.
5. **Clean local workspace and pull**
   - Back on the local machine, discard local working-tree changes (`git checkout -- .` and remove any newly committed untracked files), run `git pull` to fetch the commit, and verify `git status` is clean.
6. **Report the result**
   - Report the commit hash, commit message, and list of modified files.

## Adding a New External Adaptor

Keep Bobber core platform-agnostic. When an external source requires a long-lived stream, deduplication, debouncing, or connection self-healing, build it as a standalone adaptor repository (`bobber-<platform>-adapter`) rather than embedding it into Bobber core:

1. **Create repository**: Create `bobber-<platform>-adapter` on GitHub (e.g. via `ego-browser`), exposing a global CLI named `bobber-<platform>`.
2. **Set up `my-server` & `AGENTS.md`**: Add an `AGENTS.md` to the adaptor repository following the same `my-server` commit/push workflow and pre-commit sensitive information check (`~/GithubCode/bobber-<platform>-adapter`).
3. **Implement**: Keep zero blueprint-specific logic or secrets; isolate per-instance knowledge/config and runtime state via `$BOBBER_KNOWLEDGE_DIR` and `$BOBBER_STATE_DIR` (with `--config-dir` / `--state-dir` overrides), emit `{"content": "...", "summary": "..."}` JSON lines to `stdout` (logs to `stderr`), and include unit tests.
4. **Update Bobber skill**: Register the new adaptor's CLI and repo URL in both `skills/bobber/SKILL.md` and `skills/bobber-zh/SKILL.md` (and sync installed skill copies) so future blueprints discover and reuse it automatically.

## Bilingual Documentation Sync

Whenever modifying documentation or skill text (`README.md` / `README-zh.md`, `skills/bobber/SKILL.md` / `skills/bobber-zh/SKILL.md`, etc.), **always update both English and Chinese versions together** so they stay in sync.
