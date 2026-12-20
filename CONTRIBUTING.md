# Contributing to remote-harness

Thank you for helping. This guide covers setting up, making a change, and releasing.

## Setup

You need Node.js 22.18 or later, pnpm 11, git and bash. On Windows, use Git Bash.

```bash
git clone https://github.com/sitien173/remote-harness.git
cd remote-harness
pnpm install
pnpm run verify
```

No SSH server is needed: the tests use `tests/fake-ssh.mjs`, which runs the "remote" command locally with bash. To
try a change against a real host, run the sources directly:

```bash
node src/cli.ts devbox ~/projects/api
node src/codex-cli.ts devbox ~/projects/api
node src/agy-cli.ts devbox ~/projects/api
```

## Layout

| Path | What it holds |
| --- | --- |
| `src/cli.ts`, `src/codex-cli.ts`, `src/agy-cli.ts` | The three commands |
| `src/claude.ts`, `src/codex.ts`, `src/agy.ts` | Each agent's session files and arguments |
| `src/host.ts` | The launch round trip and the two MCP server entries |
| `src/remote.ts` | SSH command lines and settings |
| `src/remote-server.mjs` | The `bash` MCP server that runs on the remote host; Node built-ins only |
| `src/prompt.ts` | The session prompt every agent gets |
| `src/status.ts`, `mod/` | The status watcher and the Claude Code mod that shows it |
| `scripts/release.mjs` | Version bumps and release notes from `CHANGELOG.md` |

## Making a change

1. Open an issue first for anything larger than a small fix, so we can agree on the approach.
2. Keep the harness small. It deliberately does not sync context, hooks, plugins or MCP servers from the remote
   project; that belongs in remote-coding-agent.
3. Add or update tests in `tests/` (and `mod/hooks/register.test.tsx` for the mod).
4. Add a line under `## [Unreleased]` in `CHANGELOG.md`, in the right group: Added, Changed, Deprecated, Removed,
   Fixed or Security.
5. Run the checks:

   ```bash
   pnpm run verify     # tsc, biome, node --test
   pnpm run test:mod   # the mod, if you changed mod/; needs Claude Code
   ```

6. Open a pull request. CI runs `verify` on Ubuntu and Windows with Node 22 and 24.

Style: Biome formats and lints (`pnpm exec biome check --write .`). Comments say why, in full sentences. Commit
messages start with a verb in the imperative and say what changes for the user.

## Releasing

Maintainers release from GitHub Actions:

1. Make sure `## [Unreleased]` in `CHANGELOG.md` lists the changes.
2. Run **Actions → Prepare release → Run workflow** on `main`, with `patch`, `minor`, `major` or an exact version
   such as `0.2.0` or `0.2.0-rc.1`. For the first release, enter `0.1.0`.
3. The workflow runs CI, moves the Unreleased notes under the new version, sets `package.json`, commits
   `Release vX.Y.Z` to `main`, tags it, and publishes a GitHub release with those notes, `.tar.gz` and `.zip`
   source archives and `SHA256SUMS.txt`. A version with a suffix becomes a prerelease.

The workflow pushes to `main` with the Actions token. If `main` is protected, allow GitHub Actions to push to it, or
release by hand: run `pnpm run release patch` (or another level), commit, then
`git tag -a vX.Y.Z -m "Release vX.Y.Z" && git push --follow-tags`. A pushed `v*.*.*` tag runs the same Release
workflow.

## License

By contributing, you agree that your contributions are licensed under the MIT License in `LICENSE`.
