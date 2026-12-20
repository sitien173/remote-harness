import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, posix, resolve } from "node:path";
import { q, type Remote, run, setting, sshStdio } from "./remote.ts";
import type { Agent } from "./remote-server.mjs";

export type { Agent };

/** The bash MCP server, copied to the remote host and started there over one SSH session. */
const REMOTE_SERVER = resolve(import.meta.dirname, "remote-server.mjs");
/** File tools: the official filesystem MCP server, run on the remote host over one SSH session. */
export const FS_PACKAGE = "@modelcontextprotocol/server-filesystem@2.4.3";

/** Where session folders and generated configs live on this machine. */
export const toolHome = () => setting("HOME") ?? join(homedir(), ".remote-harness");

/**
 * Local files for a session on a remote project. dir is the agent's working directory: an empty folder (Antigravity
 * gets its MCP config and session guidance there), never a copy of the project.
 */
export function sessionPaths(r: Remote, agent: Agent) {
  const slug = `${r.host}${r.root}`.replace(/[^\w.-]+/g, "_");
  const dir = join(toolHome(), agent, slug);
  return {
    dir,
    mcpConfig: `${dir}.mcp.json`,
    settings: `${dir}.settings.json`,
    /** Kept current by the status watcher; the remote-status mod reads it. */
    status: `${dir}.status.json`,
  };
}

/** What the session needs to know about the remote host. */
export interface Prepared {
  /** The project directory: absolute and symlink-free. */
  root: string;
  home: string;
  /** Where remote-server.mjs is on the remote host. */
  server: string;
}

/** A shell expression for dir as typed: ~ and ~/... mean the remote home. */
const dirExpr = (dir = "~") => (dir === "~" ? '"$HOME"' : dir.startsWith("~/") ? `"$HOME"/${q(dir.slice(2))}` : q(dir));

/**
 * One SSH round trip before the session: resolves dir on host, reads the remote home, copies remote-server.mjs to
 * ~/.cache/remote-harness there (named by its content hash, so an unchanged file is not sent again) and checks that
 * the login shell finds node, which both remote MCP servers need.
 */
export async function prepareHost(host: string, dir?: string): Promise<Prepared> {
  const code = readFileSync(REMOTE_SERVER);
  const name = `.cache/remote-harness/server-${createHash("sha256").update(code).digest("hex").slice(0, 12)}.mjs`;
  const script = [
    `root=$(cd ${dirExpr(dir)} && pwd -P) || exit 3`,
    'cd "$HOME" && pwd -P && printf \'%s\\n\' "$root" || exit 4',
    `f=${name}; [ -f "$f" ] || { mkdir -p .cache/remote-harness && cat > "$f.$$" && mv "$f.$$" "$f"; } || exit 4`,
    // Not exec: the script goes on to report the result.
    `bash -lc ${q("command -v node")} >/dev/null 2>&1 || exit 5`,
  ].join("\n");
  const res = await run({ host, root: "" }, script, { input: code });
  const stderr = res.stderr.toString("utf8").trim();
  if (res.code === 3) throw new Error(`cannot open ${dir ?? "~"} on ${host}: ${stderr}`);
  if (res.code === 5)
    throw new Error(
      `node is not on the login PATH of ${host} (bash -lc). The remote tools need Node.js 18 or later there.`,
    );
  const [home = "", root = ""] = res.stdout
    .toString("utf8")
    .split("\n")
    .map((l) => l.trim());
  if (res.code || !home || !root) throw new Error(`cannot prepare ${host} (exit ${res.code}): ${stderr}`);
  return { root, home, server: posix.join(home, name) };
}

/**
 * The two MCP servers every session gets, in the neutral { command, args, env } shape each agent's config takes:
 * remote (bash, on the remote host over one SSH session) and fs (the filesystem MCP server, on the remote host).
 */
export function harnessServers(r: Remote, home: string, server: string, agent: Agent) {
  const envCmd = setting("ENV");
  // It loads REMOTE_HARNESS_ENV itself, and falls back to the login environment when that fails.
  const remote = sshStdio(r, {
    command: "node",
    args: [server, "bash", r.host, ...(envCmd ? [envCmd] : [])],
    ...(agent === "claude" ? {} : { env: { REMOTE_HARNESS_AGENT: agent } }),
  });
  // A global install starts faster than npx. Allowed: the project, the remote home and /tmp.
  const fsStart = `command -v mcp-server-filesystem >/dev/null 2>&1 && exec mcp-server-filesystem "$@" || exec npx -y ${FS_PACKAGE} "$@"`;
  const fs = sshStdio(r, { command: "sh", args: ["-c", fsStart, "sh", ...new Set([r.root, home || r.root, "/tmp"])] });
  return { remote, fs };
}
