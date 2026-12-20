import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { harnessServers, type Prepared, sessionPaths } from "./host.ts";
import { remotePrompt, type ToolNames } from "./prompt.ts";
import { setting } from "./remote.ts";

/** Codex names an MCP tool mcp__<server>__<tool>. */
export const CODEX_TOOLS: ToolNames = { bash: "mcp__remote__bash", fs: "mcp__fs__" };

/** A value as TOML, for `codex -c key=value`. Strings use JSON escapes, which TOML basic strings share. */
export function toml(v: unknown): string {
  if (typeof v === "string") return JSON.stringify(v).replaceAll("\u007f", "\\u007f");
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return `[${v.map(toml).join(", ")}]`;
  if (v && typeof v === "object") {
    const entries = Object.entries(v).filter(([, x]) => x !== undefined);
    const key = (k: string) => (/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k));
    return `{ ${entries.map(([k, x]) => `${key(k)} = ${toml(x)}`).join(", ")} }`;
  }
  throw new Error(`cannot write ${typeof v} as TOML`);
}

/** Where Codex keeps its configuration on this machine. */
export const codexHome = () => process.env.CODEX_HOME ?? join(homedir(), ".codex");

/**
 * Writes the Codex profile for sessions in this folder, <CODEX_HOME>/remote-harness-<host>-<hash>.config.toml, and
 * returns its name for `codex -p`. It trusts the session folder, so Codex does not ask. A profile is the one place
 * this can go for a session: -c cannot name a project whose path has a dot in it. config.toml is never written.
 */
function writeProfile(host: string, root: string, dir: string): string {
  const name = `remote-harness-${host.replace(/[^\w-]/g, "-")}-${createHash("sha256").update(dir).digest("hex").slice(0, 8)}`;
  const body = [
    `# Written by codex-remote for ${host}:${root} on each start: trusts its session folder.`,
    "",
    // Codex keys projects by the native path: backslashes on Windows.
    `[projects.${toml(resolve(dir))}]`,
    'trust_level = "trusted"',
  ];
  mkdirSync(codexHome(), { recursive: true });
  writeFileSync(join(codexHome(), `${name}.config.toml`), `${body.join("\n")}\n`);
  return name;
}

/** The session folder, the MCP servers in Codex's shape, and the profile that trusts the folder. */
export function codexSession(host: string, p: Prepared) {
  const r = { host, root: p.root };
  const { dir } = sessionPaths(r, "codex");
  mkdirSync(dir, { recursive: true });
  const h = harnessServers(r, p.home, p.server, "codex");
  // The harness's own tools need no approval prompt, as claude-remote does for mcp__remote and mcp__fs.
  const approve = { default_tools_approval_mode: "approve" };
  const servers: Record<string, Record<string, unknown>> = {
    // bash's own limit is 60 minutes; the per-call timeout sits above it so Codex does not abort first.
    remote: { ...h.remote, startup_timeout_sec: 60, tool_timeout_sec: 3660, ...approve },
    // The first start may download the filesystem server with npx.
    fs: { ...h.fs, startup_timeout_sec: 180, tool_timeout_sec: 600, ...approve },
  };
  return { dir, servers, profile: writeProfile(host, p.root, dir) };
}

/** The session prompt for Codex. */
export function codexPrompt(host: string, root: string, dir: string, home: string): string {
  return remotePrompt({
    agent: "Codex",
    host,
    root,
    dir,
    home,
    names: CODEX_TOOLS,
    localTools:
      "Your local shell tool is turned off for this session. Do not use apply_patch or any other local edit: it would change the local session folder, not the project.",
  });
}

/** Whether codex arguments choose a profile of their own; Codex takes one. */
export const hasProfile = (extra: string[]) =>
  extra.some((a) => a === "-p" || a === "--profile" || a.startsWith("--profile="));

/**
 * codex arguments that make the session work on the remote project: the local shell off, the harness prompt as
 * developer instructions and the MCP servers, all as -c overrides that last for this session only, and the profile
 * that trusts the session folder.
 */
export function codexArgs(
  servers: Record<string, unknown>,
  prompt: string,
  extra: string[] = [],
  { profile, yolo = false, print }: { profile?: string; yolo?: boolean; print?: string } = {},
): string[] {
  // --print runs one turn with codex exec, after any exec options the user gave.
  const given =
    print === undefined
      ? extra
      : extra[0] === "exec" || extra[0] === "e"
        ? [...extra, print]
        : ["exec", ...extra, print];
  // codex exec refuses a directory outside a git repository unless told otherwise; the session folder is one.
  const sub = given[0] === "exec" || given[0] === "e";
  const rest =
    sub && !given.includes("--skip-git-repo-check") ? [given[0], "--skip-git-repo-check", ...given.slice(1)] : given;
  return [
    // The profile trusts the session folder, unless the user chose a profile of their own.
    ...(profile && !hasProfile(extra) ? ["-p", profile] : []),
    ...(yolo ? ["--dangerously-bypass-approvals-and-sandbox"] : []),
    // view_image would show local files; remote images come through mcp__fs__read_media_file.
    ...["--disable", "shell_tool", "--disable", "view_image"],
    ...["-c", `developer_instructions=${toml(prompt)}`],
    ...Object.entries(servers).flatMap(([name, s]) => ["-c", `mcp_servers.${name}=${toml(s)}`]),
    ...rest,
  ];
}

/** The codex executable. */
export const codexCommand = () => setting("CODEX") ?? "codex";
