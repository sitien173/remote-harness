import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { harnessServers, type Prepared, sessionPaths } from "./host.ts";
import { remotePrompt } from "./prompt.ts";

/** Local tools that would touch the local disk or shell. The remote MCP tools replace them. */
export const LOCAL_TOOLS = ["Bash", "PowerShell", "Read", "Edit", "Write", "Glob", "Grep", "NotebookEdit", "LSP"];

/** The remote-status mod: the remote branch, worktree and tmux windows above the prompt. */
export const STATUS_MOD = resolve(import.meta.dirname, "../mod");

/** The system prompt that tells Claude how to work on the remote project. */
export function claudePrompt(host: string, root: string, dir: string, home: string): string {
  return remotePrompt({
    agent: "Claude Code",
    host,
    root,
    dir,
    home,
    names: { bash: "mcp__remote__bash", fs: "mcp__fs__" },
    localTools: `Local ${LOCAL_TOOLS.slice(0, -1).join(", ")} and ${LOCAL_TOOLS.at(-1)} are disabled.`,
  });
}

/**
 * Writes the session's MCP config, with the remote and fs servers, and its flag settings. Returns the session's
 * local paths; dir, the working directory, is created empty.
 */
export function claudeSession(host: string, p: Prepared, { yolo = false }: { yolo?: boolean } = {}) {
  const r = { host, root: p.root };
  const paths = sessionPaths(r, "claude");
  mkdirSync(paths.dir, { recursive: true });
  const h = harnessServers(r, p.home, p.server, "claude");
  // Claude Code aborts idle stdio tool calls after 30 minutes; a per-server timeout above the 60 minute bash limit
  // lifts that.
  const servers = { remote: { ...h.remote, timeout: 3_660_000 }, fs: h.fs };
  writeFileSync(paths.mcpConfig, JSON.stringify({ mcpServers: servers }, null, 2));
  // --yolo starts Claude Code with --dangerously-skip-permissions; this skips its one-time warning dialog.
  writeFileSync(paths.settings, JSON.stringify(yolo ? { skipDangerousModePermissionPrompt: true } : {}, null, 2));
  return paths;
}

/** claude arguments that make the session work on the remote project. */
export function claudeArgs(o: {
  mcpConfig: string;
  settings: string;
  prompt: string;
  /** The status mod's folder, for interactive sessions. */
  mod?: string;
  yolo?: boolean;
  print?: string;
  extra?: string[];
}): string[] {
  return [
    ...["--mcp-config", o.mcpConfig],
    ...["--disallowedTools", LOCAL_TOOLS.join(",")],
    ...["--allowedTools", "mcp__remote,mcp__fs"],
    ...["--settings", o.settings],
    ...["--append-system-prompt", o.prompt],
    ...(o.mod ? ["--plugin-dir", o.mod] : []),
    ...(o.yolo ? ["--dangerously-skip-permissions"] : []),
    ...(o.extra ?? []),
    ...(o.print === undefined ? [] : ["-p", o.print]),
  ];
}

/**
 * Marks dirs as trusted in Claude Code's global config (~/.claude.json, or .claude.json in CLAUDE_CONFIG_DIR), as
 * accepting the trust dialog there would (projects["<dir>"].hasTrustDialogAccepted), so the session folder opens
 * without it. Only those project entries change; the file is replaced in one rename. Returns false when the file does
 * not exist yet.
 */
export function trustClaudeProject(...dirs: string[]): boolean {
  const file = join(process.env.CLAUDE_CONFIG_DIR ?? homedir(), ".claude.json");
  if (!existsSync(file)) return false;
  const config = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  const projects = (config.projects ?? {}) as Record<string, Record<string, unknown>>;
  // Claude Code has used both spellings of a Windows drive letter as a key.
  const keys = [
    ...new Set(
      dirs.flatMap((dir) => {
        const slashed = resolve(dir).replaceAll("\\", "/");
        return [
          slashed,
          slashed.replace(/^[A-Z]:/, (d) => d.toLowerCase()),
          slashed.replace(/^[a-z]:/, (d) => d.toUpperCase()),
        ];
      }),
    ),
  ];
  if (keys.every((k) => projects[k]?.hasTrustDialogAccepted === true)) return true;
  for (const k of keys) projects[k] = { ...projects[k], hasTrustDialogAccepted: true };
  config.projects = projects;
  const tmp = `${file}.remote-harness-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(config, null, 2));
  renameSync(tmp, file);
  return true;
}
