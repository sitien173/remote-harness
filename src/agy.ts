import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { harnessServers, type Prepared, sessionPaths } from "./host.ts";
import { remotePrompt, type ToolNames } from "./prompt.ts";
import { setting } from "./remote.ts";

/** Antigravity registers an eager MCP tool as mcp_<server>_<tool>. */
export const AGY_TOOLS: ToolNames = { bash: "mcp_remote_bash", fs: "mcp_fs_" };

/** Permission rules for the session: the harness's MCP tools run without asking, local commands and writes never. */
export const AGY_ALLOW = ["mcp(remote/*)", "mcp(fs/*)"];
export const AGY_DENY = ["command(*)", "write_file(*)"];

/** Filesystem tools registered eagerly, so the model sees them as tools instead of looking them up. */
const FS_TOOLS = [
  "read_text_file",
  "read_media_file",
  "read_multiple_files",
  "write_file",
  "edit_file",
  "create_directory",
  "list_directory",
  "directory_tree",
  "move_file",
  "search_files",
  "get_file_info",
];

/** Where agy keeps settings.json on this machine. */
export const agyConfigDir = () => setting("AGY_CONFIG_DIR") ?? join(homedir(), ".gemini", "antigravity-cli");

type Json = Record<string, unknown>;
const readJson = (file: string): Json => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Json) : {});

/** The session prompt for Antigravity; agy-remote writes it to GEMINI.md in the session folder. */
export function agyPrompt(host: string, root: string, dir: string, home: string): string {
  return remotePrompt({
    agent: "Antigravity",
    host,
    root,
    dir: `${dir} (it holds only this GEMINI.md and the session's .agents/mcp_config.json)`,
    home,
    names: AGY_TOOLS,
    localTools:
      "This session's permission rules deny local commands (run_command) and local file writes; local reads only see the session folder.",
  });
}

/**
 * Writes the session folder: .agents/mcp_config.json with the harness's servers and GEMINI.md with the session
 * guidance, and the --settings file that trusts the folder and adds the permission rules to the client's own.
 */
export function agySession(host: string, p: Prepared) {
  const r = { host, root: p.root };
  const { dir, settings } = sessionPaths(r, "agy");
  const dot = join(dir, ".agents");
  mkdirSync(dot, { recursive: true });
  const h = harnessServers(r, p.home, p.server, "agy");
  const eager = (names: string[]) => Object.fromEntries(names.map((n) => [n, { eager: true }]));
  const servers = {
    // bash's own limit is 60 minutes; the server timeout sits above it.
    remote: { ...h.remote, timeoutSeconds: 3660, tools: eager(["bash"]) },
    // The first start may download the filesystem server with npx.
    fs: { ...h.fs, timeoutSeconds: 600, tools: eager(FS_TOOLS) },
  };
  writeFileSync(join(dot, "mcp_config.json"), JSON.stringify({ mcpServers: servers }, null, 2));
  writeFileSync(join(dir, "GEMINI.md"), agyPrompt(host, p.root, dir, p.home));

  // --settings replaces whole keys for the session, so the client's own lists are carried over.
  const client = readJson(join(agyConfigDir(), "settings.json"));
  const perms = (client.permissions ?? {}) as Record<string, string[] | undefined>;
  const merge = (a: unknown, b: string[]) => [...new Set([...(Array.isArray(a) ? (a as string[]) : []), ...b])];
  const session = {
    // The workspace .agents/mcp_config.json loads only in a trusted workspace.
    trustedWorkspaces: merge(client.trustedWorkspaces, [dir]),
    permissions: { ...perms, allow: merge(perms.allow, AGY_ALLOW), deny: merge(perms.deny, AGY_DENY) },
  };
  writeFileSync(settings, JSON.stringify(session, null, 2));
  return { dir, settings };
}

/** agy arguments for the session. */
export function agyArgs(
  settings: string,
  extra: string[] = [],
  { yolo = false, print }: { yolo?: boolean; print?: string } = {},
) {
  return [
    ...["--settings", settings],
    ...(yolo ? ["--dangerously-skip-permissions"] : []),
    ...extra,
    ...(print === undefined ? [] : ["-p", print]),
  ];
}

/** The agy executable. */
export const agyCommand = () => setting("AGY") ?? "agy";
