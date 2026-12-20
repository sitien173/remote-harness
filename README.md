# remote-harness

Run a local coding agent against a project on a remote machine over SSH. The agent, its login and your settings stay on
this machine; its file and shell tools work on the remote host. Nothing is synced: no project context, hooks, plugins or
instruction files are copied to the client.

| Command | Agent |
| --- | --- |
| `claude-remote` | Claude Code |
| `codex-remote` | OpenAI Codex |
| `agy-remote` | Google Antigravity CLI |

The remote machine needs no agent install, no login and no credentials. It only needs to accept your existing SSH key
and have Node.js.

## How it works

```text
 this machine                                   remote host (ssh)
 ──────────────────────────────────────         ──────────────────────────────────
 claude / codex / agy                           project at <remote-dir>
   cwd: empty session folder                      │
   local shell + file tools: off                  │
   mcp "remote" ── one ssh session ───────────► node remote-server.mjs  (bash)
   mcp "fs"     ── one ssh session ───────────► mcp-server-filesystem
 status watcher ── one ssh session ───────────► git / tmux poll every 5 s
```

Each command:

1. Opens one SSH round trip that resolves `remote-dir`, reads the remote home, copies `src/remote-server.mjs` to
   `~/.cache/remote-harness/` (named by content hash, sent only when it changed) and checks that `node` is on the login
   `PATH`.
2. Creates an empty session folder under `~/.remote-harness/<agent>/<host+path>` and starts the agent there with two MCP
   servers, both running on the remote host over one long-lived SSH session each:
   - `remote`: a `bash` tool. A fresh `bash -c` per call in the project, with the login environment (or the one
     `REMOTE_HARNESS_ENV` names), stdout and stderr merged, output clipped to the first and last 15000 bytes, default and
     maximum timeout 60 minutes. A timeout or cancel stops the command's whole process group.
   - `fs`: the official [filesystem MCP server](https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem)
     `@modelcontextprotocol/server-filesystem@2.4.3`, allowed the project, the remote home and `/tmp`. A global
     `mcp-server-filesystem` install is used when present, otherwise `npx`.
3. Turns off the agent's local shell and file tools, allows the two remote servers without prompts, and adds a short
   session prompt that says where the project is, which tools reach it, and how to run long jobs in tmux.

Your own local agent configuration (for Claude Code: `~/.claude/CLAUDE.md`, user skills, user MCP servers) still applies,
since the agent runs locally. The remote project's `CLAUDE.md`, `AGENTS.md`, skills, hooks and MCP servers are not loaded;
the session prompt tells the agent to read the project's instruction files through `fs` before changing code.

| Agent | Local tools | Session prompt | Trust of the session folder |
| --- | --- | --- | --- |
| Claude Code | `--disallowedTools` Bash, PowerShell, Read, Edit, Write, Glob, Grep, NotebookEdit, LSP | `--append-system-prompt` | `hasTrustDialogAccepted` for that folder in `~/.claude.json` |
| Codex | `--disable shell_tool` and `view_image`; `apply_patch` has no switch, the prompt forbids it | `-c developer_instructions=...` | a profile `~/.codex/remote-harness-<host>-<hash>.config.toml` passed with `-p`; `config.toml` is never written |
| Antigravity | session permission rules deny `command(*)` and `write_file(*)` | `GEMINI.md` in the session folder | `trustedWorkspaces` in a `--settings` file that keeps your own lists |

## Status row

In interactive `claude-remote` sessions, the `remote-status` mod in `mod/` shows the remote host and path, the git branch
with commits ahead and behind, the number of changed files, the linked worktree and the windows of the project's tmux
session above the prompt:

```text
⇄ devbox:~/projects/api  ⎇ main ↑1  ●2  worktree fix-ui  tmux api: zsh,server
```

It loads with `--plugin-dir`, so plain `claude` sessions never see it. One SSH connection checks the remote every 5 seconds
and writes `<session>.status.json`; `offline` means that connection has ended.

## Requirements

- **Client:** Node.js 22.18 or later, an OpenSSH `ssh` client, and the agent (`claude`, `codex` or `agy`) on `PATH`.
- **Remote:** `bash` and Node.js 18 or later on the login `PATH`. `npm i -g @modelcontextprotocol/server-filesystem@2.4.3`
  makes the filesystem server start faster than `npx`.
- **SSH:** key or agent login without a password prompt. Every connection uses `BatchMode=yes`.

## Install

```bash
git clone <this repository> remote-harness
cd remote-harness
pnpm install
pnpm add -g link:.
```

Node runs the TypeScript sources directly, so there is no build step. Node does not strip types from files under
`node_modules`, so install from a clone with `pnpm add -g link:.` (pnpm 11 has no `pnpm link --global` without a folder),
or run `node src/cli.ts`. The global commands run the clone's sources, so a `git pull` updates them;
`pnpm remove -g remote-harness` uninstalls them.

## Usage

```bash
claude-remote devbox ~/projects/api                      # interactive session
claude-remote devbox ~/projects/api -- --model opus -c   # arguments after -- go to claude
claude-remote --print "run the tests" devbox ~/projects/api   # one turn, then exit with the agent's code
claude-remote --yolo devbox ~/projects/api               # no permission prompts
codex-remote devbox ~/projects/api
agy-remote --yolo --print "run the tests" devbox ~/projects/api
```

`host` is any `Host` from `~/.ssh/config` and defaults to `$REMOTE_HARNESS_HOST`. A first argument that starts with `/`,
`~` or `.` is the directory, which defaults to the remote home. A path under your local home that the shell expanded is
read as the same path under the remote home.

| Option | Claude Code | Codex | Antigravity |
| --- | --- | --- | --- |
| `--print <prompt>`, `-p <prompt>` | `claude -p` | `codex exec --skip-git-repo-check` | `agy -p` (needs `--yolo`: in print mode agy refuses every tool it would ask about) |
| `--yolo` or `REMOTE_HARNESS_YOLO=1` | `--dangerously-skip-permissions`, without its warning dialog | `--dangerously-bypass-approvals-and-sandbox` | `--dangerously-skip-permissions` |

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `REMOTE_HARNESS_HOST` | none | Default SSH host. |
| `REMOTE_HARNESS_SSH` | `ssh` | SSH command with extra options, such as `ssh -F ~/.ssh/work`. Split on whitespace. |
| `REMOTE_HARNESS_HOME` | `~/.remote-harness` | Where session folders and generated configs live. |
| `REMOTE_HARNESS_ENV` | none | A remote shell command whose environment `bash` commands run with, loaded once per session, such as `NO_TMUX=1 zsh -ic`. If it fails, `bash` uses the login environment and the first call says why. |
| `REMOTE_HARNESS_CLAUDE`, `REMOTE_HARNESS_CODEX`, `REMOTE_HARNESS_AGY` | `claude`, `codex`, `agy` | The agent executables. |
| `REMOTE_HARNESS_AGY_CONFIG_DIR` | `~/.gemini/antigravity-cli` | Where `agy` keeps the `settings.json` whose permissions and trusted workspaces the session keeps. |
| `REMOTE_HARNESS_YOLO` | unset | `1`, `true` or `yes` acts as `--yolo`. |

An empty value counts as unset. On Linux and macOS clients, connections reuse one SSH master connection for 10 minutes
through `ControlMaster`. Windows OpenSSH does not support this.

## Security

There is no command policy. The agent can run any command the SSH account can run on the remote machine. Use an account
without root or sudo rights, on machines you control. `--yolo` removes the prompts that would stop a command before it
runs; use it only with a remote host and project you trust.

With `REMOTE_HARNESS_ENV`, every command inherits what your shell startup files export, often API keys and tokens. The
session prompt and the server tell the agent not to print them, but that is an instruction, not a control.

## Limitations

- `bash` does not keep `cd` or exported variables between calls, and uses the environment from session start.
- If the SSH connection drops, the `remote` and `fs` servers fail. In Claude Code, reconnect them with `/mcp`.
- The remote project's instruction files, skills, hooks and MCP servers are not loaded; that is the point of this
  harness. Use remote-coding-agent when you need them.
- Antigravity's built-in tools cannot be removed, only denied: the model still sees `run_command` and `write_file`.
- In Git Bash on Windows, an absolute remote path such as `/srv/app` is converted to a Windows path before Node sees it.
  Use `~/...`, run from PowerShell or cmd, or set `MSYS_NO_PATHCONV=1`.

## Development

```bash
pnpm run verify     # tsc, biome, node --test
pnpm run test:mod   # the status row mod, with claude plugin test
```

Tests use `tests/fake-ssh.mjs`, which runs the "remote" command locally with bash, so no SSH server is needed. CI runs
`verify` on Ubuntu and Windows with Node 22 and 24 for every push to `main` and every pull request. See
[CONTRIBUTING.md](CONTRIBUTING.md) for the layout and how to send a change, and [CHANGELOG.md](CHANGELOG.md) for what
changed in each version.

## Releasing

Run **Actions → Prepare release** on `main` with `patch`, `minor`, `major` or an exact version. It runs CI, moves the
Unreleased notes in `CHANGELOG.md` under the new version, commits and tags `vX.Y.Z`, and publishes a GitHub release
with those notes and source archives. A pushed `v*.*.*` tag publishes the same way. Details are in
[CONTRIBUTING.md](CONTRIBUTING.md#releasing).

A release archive installs like a clone: extract it, then run `pnpm install` and `pnpm add -g link:.` in that folder.

## License

MIT. See [LICENSE](LICENSE).
