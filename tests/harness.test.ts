import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { harnessServers, type Prepared, prepareHost } from "../src/host.ts";
import { parseCommandLine } from "../src/launch.ts";
import { setting } from "../src/remote.ts";
import { watchStatus } from "../src/status.ts";

const fwd = (p: string) => p.replaceAll("\\", "/");
// realpath gives the long form of a Windows 8.3 temp path (C:/Users/RUNNER~1), as the remote shell reports it.
const tmp = (name: string) => fwd(realpathSync.native(mkdtempSync(join(tmpdir(), name))));
const fakeHome = tmp("rh-home-");
const root = tmp("rh-project-");
const env = {
  REMOTE_HARNESS_HOME: tmp("rh-sessions-"),
  REMOTE_HARNESS_SSH: `node ${fwd(join(import.meta.dirname, "fake-ssh.mjs"))}`,
  RH_FAKE_HOME: fakeHome,
};
Object.assign(process.env, env);
// The user's own shell settings would change how the servers start and how command lines read.
for (const k of ["ENV", "HOST", "YOLO"]) delete process.env[`REMOTE_HARNESS_${k}`];

/**
 * The remote shell's path for a local one. Git Bash on Windows prints paths in its own form (/tmp/..., /c/...), so
 * there only the last part is compared.
 */
const samePath = (remote: string, local: string) =>
  process.platform === "win32"
    ? assert.equal(remote.split("/").at(-1), local.split("/").at(-1))
    : assert.equal(remote, local);

/** Connects an MCP client the way the agent would, from an entry of the generated MCP config. */
async function connect(server: { command: string; args: string[]; env?: Record<string, string> }) {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StdioClientTransport({ ...server, env: { ...getDefaultEnvironment(), ...env, ...server.env } }),
  );
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}, signal?: AbortSignal) {
  const res = await client.callTool({ name, arguments: args }, { signal });
  return { text: (res.content as { text: string }[])[0].text, isError: Boolean(res.isError) };
}

let prepared: Prepared;
let remote: Client;
before(async () => {
  prepared = await prepareHost("fake", root);
  remote = await connect(harnessServers({ host: "fake", root }, prepared.home, prepared.server, "claude").remote);
});
after(() => remote.close());

test("prepareHost resolves the project and the home, and copies the server once", async () => {
  samePath(prepared.root, root);
  samePath(prepared.home, fakeHome);
  const cache = join(fakeHome, ".cache", "remote-harness");
  const files = readdirSync(cache);
  assert.equal(files.length, 1);
  assert.match(files[0], /^server-[0-9a-f]{12}\.mjs$/);
  assert.ok(prepared.server.endsWith(`/.cache/remote-harness/${files[0]}`));
  const source = readFileSync(join(import.meta.dirname, "..", "src", "remote-server.mjs"), "utf8");
  assert.equal(readFileSync(join(cache, files[0]), "utf8"), source);
  // An unchanged server is not sent again, and no temporary file stays behind.
  const mtime = statSync(join(cache, files[0])).mtimeMs;
  assert.equal((await prepareHost("fake", root)).server, prepared.server);
  assert.equal(statSync(join(cache, files[0])).mtimeMs, mtime);
  assert.deepEqual(readdirSync(cache), files);
});

test("prepareHost reads ~ and ~/dir as the remote home, and names a directory that is not there", async () => {
  mkdirSync(join(fakeHome, "proj"), { recursive: true });
  assert.equal((await prepareHost("fake")).root, prepared.home);
  assert.equal((await prepareHost("fake", "~/proj")).root, `${prepared.home}/proj`);
  await assert.rejects(prepareHost("fake", "~/missing"), /cannot open ~\/missing on fake/);
});

test("harnessServers start bash and the filesystem server over ssh in the project", () => {
  const r = { host: "devbox", root: "/srv/app" };
  const server = "/home/u/.cache/remote-harness/server-x.mjs";
  const codex = harnessServers(r, "/home/u", server, "codex");
  for (const s of [codex.remote, codex.fs]) {
    assert.equal(s.command, "node", "REMOTE_HARNESS_SSH names the ssh command");
    assert.ok(s.args.includes("devbox"));
    assert.ok(s.args.includes("BatchMode=yes"));
    assert.match(String(s.args.at(-1)), /^cd '\/srv\/app' && exec bash -lc /);
  }
  assert.match(String(codex.remote.args.at(-1)), /REMOTE_HARNESS_AGENT=codex/);
  assert.match(String(codex.remote.args.at(-1)), /server-x\.mjs/);
  assert.match(String(codex.fs.args.at(-1)), /@modelcontextprotocol\/server-filesystem@2\.4\.3/);
  for (const dir of ["/srv/app", "/home/u", "/tmp"]) assert.ok(String(codex.fs.args.at(-1)).includes(dir));
  const claude = harnessServers(r, "/home/u", server, "claude");
  assert.doesNotMatch(String(claude.remote.args.at(-1)), /REMOTE_HARNESS_AGENT/);
  process.env.REMOTE_HARNESS_ENV = "zsh -ic";
  try {
    assert.match(String(harnessServers(r, "/home/u", server, "claude").remote.args.at(-1)), /zsh -ic/);
  } finally {
    delete process.env.REMOTE_HARNESS_ENV;
  }
});

test("the remote server has bash only, and says where it runs", async () => {
  assert.deepEqual(
    (await remote.listTools()).tools.map((t) => t.name),
    ["bash"],
  );
  assert.match(remote.getInstructions() ?? "", /^bash runs on SSH host fake in .* the mcp__fs__\* tools/);
});

test("bash runs in the project root and reports the exit code", async () => {
  writeFileSync(join(root, "b.txt"), "hello");
  const res = await call(remote, "bash", { command: 'cat b.txt; echo " it\'s"; echo oops >&2; exit 3' });
  assert.equal(res.isError, true);
  assert.match(res.text, /hello it's/);
  assert.match(res.text, /oops/);
  assert.match(res.text, /\[exit 3\]$/);
  const ok = await call(remote, "bash", { command: "cat; echo done" });
  assert.deepEqual(ok, { text: "done\n", isError: false });
});

test("bash stops at the timeout, on cancel, and clips long output", async () => {
  const slow = await call(remote, "bash", { command: "sleep 5", timeout_ms: 300 });
  assert.equal(slow.isError, true);
  assert.match(slow.text, /^\[timed out after 300 ms\]\n\[exit 124\]$/);
  await assert.rejects(call(remote, "bash", { command: "sleep 5" }, AbortSignal.timeout(300)));
  const long = await call(remote, "bash", { command: "head -c 100000 /dev/zero | tr '\\0' a; echo; echo END" });
  assert.match(long.text, /^a{15000}\n\[\.\.\. \d+ bytes cut \.\.\.\]\n/);
  assert.match(long.text, /END\n$/);
  assert.ok(long.text.length < 31_000);
  const bad = await call(remote, "bash", { command: "true", timeout_ms: 0 });
  assert.equal(bad.isError, true);
});

test("an Antigravity session's server names Antigravity's tools", async () => {
  const client = await connect(harnessServers({ host: "fake", root }, prepared.home, prepared.server, "agy").remote);
  try {
    assert.match(client.getInstructions() ?? "", /the mcp_fs_\* tools/);
  } finally {
    await client.close();
  }
});

/** Starts the remote server with REMOTE_HARNESS_ENV set to cmd. */
async function startWithEnv(cmd: string) {
  process.env.REMOTE_HARNESS_ENV = cmd;
  try {
    return await connect(harnessServers({ host: "fake", root }, prepared.home, prepared.server, "claude").remote);
  } finally {
    delete process.env.REMOTE_HARNESS_ENV;
  }
}

// Skipped on Windows: Git Bash prints PATH as /c/..., which Node on Windows cannot use to find bash.
test("REMOTE_HARNESS_ENV loads the environment bash commands run with", {
  skip: process.platform === "win32",
}, async () => {
  // Startup files that print to stdout must not leak into the environment or the MCP stream.
  const client = await startWithEnv("echo noise; FOO='a b' bash -c");
  try {
    const res = await call(client, "bash", { command: 'printf "%s|%s" "$FOO" "$PWD"' });
    assert.deepEqual(res, { text: `a b|${root}`, isError: false });
    assert.match(client.getInstructions() ?? "", /never print the whole environment/);
  } finally {
    await client.close();
  }
});

test("a failing REMOTE_HARNESS_ENV falls back to the login environment and says so once", async () => {
  const client = await startWithEnv("exit 3;");
  try {
    const first = await call(client, "bash", { command: "echo ran" });
    assert.match(first.text, /^\[remote-harness: REMOTE_HARNESS_ENV "exit 3;" failed \(exit 3\)[^\n]*\]\nran\n$/);
    assert.equal((await call(client, "bash", { command: "echo ran" })).text, "ran\n");
  } finally {
    await client.close();
  }
});

test("the status watcher reports the remote branch, changes and worktree", async () => {
  const repo = tmp("rh-status-");
  const git = (...args: string[]) => spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  git("init", "-q", "-b", "trunk");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init");
  writeFileSync(join(repo, "a.txt"), "x");
  const worktree = fwd(join(repo, "..", `${repo.split("/").at(-1)}-wt`));
  git("worktree", "add", "-q", "-b", "side", worktree);

  const file = join(env.REMOTE_HARNESS_HOME, "status-test.json");
  const status = () => JSON.parse(readFileSync(file, "utf8"));
  const watch = async (dir: string, done: (s: Record<string, unknown>) => boolean) => {
    const child = watchStatus("fake", dir, "", file);
    for (let i = 0; i < 100 && !done(status()); i++) await new Promise((r) => setTimeout(r, 100));
    child.kill();
    // The loop behind the fake ssh holds the pipe open; closing our end ends it at its next write.
    child.stdout?.destroy();
  };
  await watch(repo, (s) => s.branch !== undefined);
  assert.deepEqual(
    { ...status(), offline: undefined },
    {
      host: "fake",
      path: repo,
      tmuxSession: repo.split("/").at(-1),
      branch: "trunk",
      dirty: 1,
      ahead: 0,
      behind: 0,
      worktree: "",
      tmux: "",
      offline: undefined,
    },
  );
  await watch(worktree, (s) => s.branch === "side");
  assert.equal(status().worktree, worktree.split("/").at(-1));
  // A path under the remote home is shown from ~.
  const home = repo.split("/").slice(0, -1).join("/");
  const child = watchStatus("fake", repo, home, file);
  child.kill();
  assert.equal(status().path, `~/${repo.split("/").at(-1)}`);
});

test("parseCommandLine reads its options before -- and passes the rest to the agent", () => {
  const a = parseCommandLine(["--yolo", "-p", "do it", "h", "/r", "--", "--model", "x"], "usage");
  assert.deepEqual(a, { host: "h", dir: "/r", extra: ["--model", "x"], yolo: true, print: "do it" });
  assert.equal(parseCommandLine(["h", "--print=hi"], "usage").print, "hi");
  // After --, the same words belong to the agent.
  assert.deepEqual(parseCommandLine(["h", "--", "-p", "x", "--yolo"], "usage").extra, ["-p", "x", "--yolo"]);
  // A local home the shell expanded is mapped back to the remote one.
  assert.equal(parseCommandLine(["h", join(homedir(), "proj")], "usage").dir, "~/proj");
  process.env.REMOTE_HARNESS_HOST = "envhost";
  process.env.REMOTE_HARNESS_YOLO = "1";
  try {
    assert.deepEqual(parseCommandLine(["~/app"], "usage"), {
      host: "envhost",
      dir: "~/app",
      extra: [],
      yolo: true,
      print: undefined,
    });
    assert.equal(parseCommandLine([], "usage").host, "envhost");
  } finally {
    delete process.env.REMOTE_HARNESS_HOST;
    delete process.env.REMOTE_HARNESS_YOLO;
  }
});

test("parseCommandLine stops with usage on an unknown option, a stray argument or no host", () => {
  const launch = pathToFileURL(join(import.meta.dirname, "..", "src", "launch.ts")).href;
  const parse = (argv: string[]) =>
    spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { parseCommandLine } from ${JSON.stringify(launch)}; parseCommandLine(${JSON.stringify(argv)}, "USAGE");`,
      ],
      { encoding: "utf8" },
    );
  for (const [argv, message] of [
    [["--model", "x", "h"], /unknown option --model; pass the agent's own options after --/],
    [["h", "/r", "extra"], /unexpected argument extra/],
    [[], /no ssh-host given/],
  ] as const) {
    const res = parse([...argv]);
    assert.equal(res.status, 2, res.stderr);
    assert.match(res.stderr, message);
    assert.match(res.stderr, /USAGE/);
  }
  const help = parse(["--help"]);
  assert.equal(help.status, 0);
  assert.equal(help.stdout, "USAGE\n");
});

test("settings read REMOTE_HARNESS_*, and an empty value counts as unset", () => {
  try {
    process.env.REMOTE_HARNESS_CLAUDE = "my-claude";
    assert.equal(setting("CLAUDE"), "my-claude");
    process.env.REMOTE_HARNESS_CLAUDE = "";
    assert.equal(setting("CLAUDE"), undefined);
  } finally {
    delete process.env.REMOTE_HARNESS_CLAUDE;
  }
});
