# Changelog

All notable changes to remote-harness are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). New entries go under Unreleased; the Prepare release
workflow moves them under the version it releases.

## [Unreleased]

## [0.1.1] - 2026-12-20

The first release. remote-harness is remote-coding-agent without its context sync: the remote project's instruction
files, skills, hooks, MCP servers and plugins are not loaded.

### Added

- `claude-remote`, `codex-remote` and `agy-remote`: run Claude Code, Codex or the Antigravity CLI on this machine
  with their file and shell tools on a remote project over SSH, in an empty local session folder.
- The `remote` MCP server with a `bash` tool on the remote host, over one SSH session: a 60 minute limit, output kept
  to the first and last 15000 bytes, cancel that stops the whole process group, and `REMOTE_HARNESS_ENV` for the
  user's shell environment.
- The `fs` MCP server: the official filesystem MCP server on the remote host, allowed the project, the remote home
  and `/tmp`.
- One SSH round trip at launch that resolves the directory, copies the server and checks for `node`.
- `--print` and `--yolo` for every agent, and trust of the session folder without a dialog.
- The `remote-status` mod: the remote host, path, branch, changes, worktree and tmux windows above the Claude Code
  prompt.
- MIT license, a contributing guide, CI on Ubuntu and Windows, and release workflows driven by this changelog.

[Unreleased]: https://github.com/sitien173/remote-harness/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/sitien173/remote-harness/releases/tag/v0.1.1
