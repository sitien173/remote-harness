import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { AGY_ALLOW, AGY_DENY, agyArgs, agySession } from "../src/agy.ts";
import { claudeArgs, claudePrompt, claudeSession, LOCAL_TOOLS, STATUS_MOD, trustClaudeProject } from "../src/claude.ts";
import { codexArgs, codexHome, codexPrompt, codexSession, toml } from "../src/codex.ts";
import type { Prepared } from "../src/host.ts";

const fwd = (p: string) => p.replaceAll("\\", "/");
const tmp = (name: string) => fwd(realpathSync.native(mkdtempSync(join(tmpdir(), name))));
const env = {
  REMOTE_HARNESS_HOME: tmp("rh-agents-sessions-"),
  REMOTE_HARNESS_SSH: "ssh",
  REMOTE_HARNESS_AGY_CONFIG_DIR: tmp("rh-agy-config-"),
  // Keep the real ~/.claude.json and ~/.codex out of the tests.
  CLAUDE_CONFIG_DIR: tmp("rh-claude-config-"),
  CODEX_HOME: tmp("rh-codex-home-"),
};
Object.assign(process.env, env);
delete process.env.REMOTE_HARNESS_ENV;

const P: Prepared = { root: "/srv/app", home: "/home/u", server: "/home/u/.cache/remote-harness/server-abc.mjs" };
type Server = { command: string; args: string[] } & Record<string, unknown>;
const lastArg = (s: Server) => String(s.args.at(-1));

test("claudeSession writes the remote and fs servers, flag settings and an empty session folder", () => {
  const s = claudeSession("devbox", P);
  assert.ok(s.dir.startsWith(join(env.REMOTE_HARNESS_HOME, "claude")));
  assert.deepEqual(readdirSync(s.dir), []);
  const { mcpServers } = JSON.parse(readFileSync(s.mcpConfig, "utf8")) as { mcpServers: Record<string, Server> };
  assert.deepEqual(Object.keys(mcpServers).sort(), ["fs", "remote"]);
  assert.equal(mcpServers.remote.timeout, 3_660_000);
  for (const server of Object.values(mcpServers)) {
    assert.equal(server.command, "ssh");
    assert.ok(server.args.includes("devbox"));
    assert.match(lastArg(server), /^cd '\/srv\/app' && exec bash -lc /);
  }
  assert.match(lastArg(mcpServers.remote), /server-abc\.mjs/);
  assert.deepEqual(JSON.parse(readFileSync(s.settings, "utf8")), {});
  const y = claudeSession("devbox", P, { yolo: true });
  assert.deepEqual(JSON.parse(readFileSync(y.settings, "utf8")), { skipDangerousModePermissionPrompt: true });
});

test("claudeArgs turns off the local tools, allows the remote ones and adds the mod, --yolo and --print", () => {
  const base = { mcpConfig: "m.json", settings: "s.json", prompt: "be remote" };
  const a = claudeArgs({ ...base, mod: STATUS_MOD, extra: ["--model", "opus"] });
  const after = (flag: string) => a[a.indexOf(flag) + 1];
  assert.equal(after("--mcp-config"), "m.json");
  assert.equal(after("--settings"), "s.json");
  assert.equal(after("--append-system-prompt"), "be remote");
  assert.equal(after("--disallowedTools"), LOCAL_TOOLS.join(","));
  for (const t of ["Bash", "PowerShell", "Read", "Edit", "Write", "Glob", "Grep", "NotebookEdit"])
    assert.ok(LOCAL_TOOLS.includes(t), t);
  assert.equal(after("--allowedTools"), "mcp__remote,mcp__fs");
  assert.equal(after("--plugin-dir"), STATUS_MOD);
  assert.ok(existsSync(join(STATUS_MOD, ".claude-plugin", "plugin.json")));
  assert.deepEqual(a.slice(-2), ["--model", "opus"]);
  assert.ok(!a.includes("--dangerously-skip-permissions"));
  const p = claudeArgs({ ...base, yolo: true, print: "run the tests" });
  assert.ok(p.includes("--dangerously-skip-permissions"));
  assert.ok(!p.includes("--plugin-dir"));
  assert.deepEqual(p.slice(-2), ["-p", "run the tests"]);
});

test("each agent's prompt names its own tools, the host and the paths, and syncs nothing", () => {
  const agy = agySession("devbox", P);
  const prompts = [
    [claudePrompt("devbox", "/srv/app", "/s/x", "/home/u"), "mcp__remote__bash", "mcp__fs__"],
    [codexPrompt("devbox", "/srv/app", "/s/x", "/home/u"), "mcp__remote__bash", "mcp__fs__"],
    [readFileSync(join(agy.dir, "GEMINI.md"), "utf8"), "mcp_remote_bash", "mcp_fs_"],
  ];
  for (const [prompt, bash, fs] of prompts) {
    assert.match(prompt, /SSH host devbox at \/srv\/app\./);
    assert.ok(prompt.includes(bash));
    assert.ok(prompt.includes(`${fs}read_text_file`));
    assert.ok(prompt.includes("It allows /srv/app, /home/u and /tmp."));
    assert.match(prompt, /empty session folder, not the project/);
    assert.match(prompt, /Nothing from the remote project is loaded/);
    assert.match(prompt, /tmux new-window -d -t \$S -n server/);
    assert.doesNotMatch(prompt, /sync_context|remote-context|mirror/);
    assert.doesNotMatch(prompt, /never print the whole environment/i);
  }
  assert.match(prompts[0][0], /Local Bash, PowerShell, .* and LSP are disabled\./);
  assert.match(prompts[1][0], /Do not use apply_patch/);
  assert.match(prompts[2][0], /deny local commands \(run_command\)/);
  process.env.REMOTE_HARNESS_ENV = "zsh -ic";
  try {
    assert.match(claudePrompt("devbox", "/srv/app", "/s/x", "/home/u"), /Never print the whole environment/);
  } finally {
    delete process.env.REMOTE_HARNESS_ENV;
  }
});

test("trustClaudeProject trusts the session folder in Claude Code's global config and keeps the rest", () => {
  const file = join(env.CLAUDE_CONFIG_DIR, ".claude.json");
  rmSync(file, { force: true });
  assert.equal(trustClaudeProject("/nowhere"), false, "no config yet: nothing written");
  assert.ok(!existsSync(file));
  writeFileSync(file, JSON.stringify({ numStartups: 3, projects: { "/other": { allowedTools: ["a"] } } }));
  const dir = tmp("rh-trust-");
  assert.equal(trustClaudeProject(dir), true);
  const config = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(config.numStartups, 3);
  assert.deepEqual(config.projects["/other"], { allowedTools: ["a"] });
  assert.equal(config.projects[fwd(resolve(dir))].hasTrustDialogAccepted, true);
  // Already trusted: the file is left as it is.
  const before = readFileSync(file, "utf8");
  assert.equal(trustClaudeProject(dir), true);
  assert.equal(readFileSync(file, "utf8"), before);
});

test("toml writes strings, arrays and inline tables codex -c accepts", () => {
  assert.equal(toml('a "b"\nc\\'), '"a \\"b\\"\\nc\\\\"');
  assert.equal(
    toml({ command: "ssh", args: ["-T", "x y"], n: 3, ok: true, "a.b": "c" }),
    '{ command = "ssh", args = ["-T", "x y"], n = 3, ok = true, "a.b" = "c" }',
  );
  const args = codexArgs({ remote: { command: "ssh" } }, "be remote", ["exec", "hi"]);
  assert.deepEqual(args.slice(0, 4), ["--disable", "shell_tool", "--disable", "view_image"]);
  assert.ok(args.includes('mcp_servers.remote={ command = "ssh" }'));
  assert.ok(args.includes('developer_instructions="be remote"'));
  assert.deepEqual(args.slice(-3), ["exec", "--skip-git-repo-check", "hi"]);
  assert.deepEqual(codexArgs({}, "p", ["resume"]).slice(-1), ["resume"]);
});

test("codexArgs turns --yolo into Codex's bypass switch and --print into codex exec", () => {
  const y = codexArgs({}, "p", ["-m", "x"], { yolo: true, print: "go" });
  assert.ok(y.includes("--dangerously-bypass-approvals-and-sandbox"));
  assert.deepEqual(y.slice(-5), ["exec", "--skip-git-repo-check", "-m", "x", "go"]);
  assert.deepEqual(codexArgs({}, "p", ["exec", "--json"], { print: "go" }).slice(-4), [
    "exec",
    "--skip-git-repo-check",
    "--json",
    "go",
  ]);
  assert.ok(!codexArgs({}, "p").includes("--dangerously-bypass-approvals-and-sandbox"));
});

test("codexSession trusts its session folder in a profile and serves the remote tools", () => {
  const s = codexSession("devbox", P);
  assert.ok(s.dir.startsWith(join(env.REMOTE_HARNESS_HOME, "codex")));
  const profile = readFileSync(join(codexHome(), `${s.profile}.config.toml`), "utf8");
  assert.ok(profile.includes(`[projects.${toml(resolve(s.dir))}]`));
  assert.match(profile, /trust_level = "trusted"/);
  assert.deepEqual(readdirSync(codexHome()), [`${s.profile}.config.toml`], "config.toml is never written");
  assert.deepEqual(Object.keys(s.servers).sort(), ["fs", "remote"]);
  assert.equal(s.servers.remote.tool_timeout_sec, 3660);
  assert.equal(s.servers.fs.default_tools_approval_mode, "approve");
  assert.match(lastArg(s.servers.remote as Server), /REMOTE_HARNESS_AGENT=codex/);
  assert.deepEqual(codexArgs(s.servers, "p", [], { profile: s.profile }).slice(0, 2), ["-p", s.profile]);
  // A profile of the user's own wins.
  assert.ok(!codexArgs(s.servers, "p", ["--profile=mine"], { profile: s.profile }).includes(s.profile));
});

test("agySession writes the session's MCP config, guidance and settings, keeping the client's own lists", () => {
  writeFileSync(
    join(env.REMOTE_HARNESS_AGY_CONFIG_DIR, "settings.json"),
    JSON.stringify({
      trustedWorkspaces: ["/w"],
      permissions: { allow: ["mcp(x/*)"], deny: ["command(rm*)"], ask: ["y"] },
    }),
  );
  try {
    const s = agySession("devbox", P);
    assert.ok(s.dir.startsWith(join(env.REMOTE_HARNESS_HOME, "agy")));
    assert.deepEqual(readdirSync(s.dir).sort(), [".agents", "GEMINI.md"]);
    const { mcpServers } = JSON.parse(readFileSync(join(s.dir, ".agents", "mcp_config.json"), "utf8"));
    assert.deepEqual(Object.keys(mcpServers).sort(), ["fs", "remote"]);
    assert.deepEqual(mcpServers.remote.tools, { bash: { eager: true } });
    assert.equal(mcpServers.remote.timeoutSeconds, 3660);
    assert.deepEqual(mcpServers.fs.tools.read_text_file, { eager: true });
    assert.match(lastArg(mcpServers.remote), /REMOTE_HARNESS_AGENT=agy/);
    const settings = JSON.parse(readFileSync(s.settings, "utf8"));
    assert.deepEqual(settings.trustedWorkspaces, ["/w", s.dir]);
    assert.deepEqual(settings.permissions, {
      allow: ["mcp(x/*)", ...AGY_ALLOW],
      deny: ["command(rm*)", ...AGY_DENY],
      ask: ["y"],
    });
    assert.deepEqual(agyArgs(s.settings, ["--model", "m"], { yolo: true, print: "go" }), [
      "--settings",
      s.settings,
      "--dangerously-skip-permissions",
      "--model",
      "m",
      "-p",
      "go",
    ]);
  } finally {
    rmSync(join(env.REMOTE_HARNESS_AGY_CONFIG_DIR, "settings.json"), { force: true });
  }
});
