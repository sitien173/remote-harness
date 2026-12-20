import { spawn } from "node:child_process";

export interface Remote {
  host: string;
  /** Absolute project directory on the remote host. Empty means the login directory. */
  root: string;
}

export interface RunResult {
  code: number;
  stdout: Buffer;
  stderr: Buffer;
}

/** A user setting: the environment variable REMOTE_HARNESS_<name>. An empty value counts as unset. */
export const setting = (name: string): string | undefined => process.env[`REMOTE_HARNESS_${name}`] || undefined;

/** Quotes a string for a POSIX shell. */
export const q = (s: string): string => `'${s.replaceAll("'", "'\\''")}'`;

/** Runs script in a bash login shell, so PATH matches an interactive ssh login: nvm, ~/.local/bin. */
export const login = (script: string): string => `exec bash -lc ${q(script)}`;

/**
 * ssh argv up to and including the host. REMOTE_HARNESS_SSH replaces the ssh binary and may add options, for example
 * "ssh -F /path/config". Connections are multiplexed where OpenSSH supports it.
 */
export function sshArgv(host: string): string[] {
  const base = (setting("SSH") ?? "ssh").split(/\s+/).filter(Boolean);
  const mux =
    process.platform === "win32"
      ? []
      : ["-o", "ControlMaster=auto", "-o", "ControlPath=~/.ssh/remote-harness-%C", "-o", "ControlPersist=600"];
  // Keepalives notice a dead link on the long-lived MCP sessions.
  return [...base, "-T", "-o", "BatchMode=yes", "-o", "ServerAliveInterval=30", ...mux, host];
}

/**
 * A stdio MCP server entry that starts over ssh in r.root, in a login shell. Other fields, such as timeout, stay.
 */
export function sshStdio(
  r: Remote,
  server: { command: string; args?: string[]; env?: Record<string, string> } & Record<string, unknown>,
): Record<string, unknown> & { command: string; args: string[] } {
  const { command, args = [], env = {}, ...rest } = server;
  const vars = Object.entries(env).map(([k, v]) => `${k}=${v}`);
  const argv = [...(vars.length ? ["env", ...vars] : []), command, ...args].map(q).join(" ");
  const [cmd, ...ssh] = sshArgv(r.host);
  return { ...rest, command: cmd, args: [...ssh, `cd ${q(r.root)} && ${login(`exec ${argv}`)}`] };
}

/** Runs a POSIX shell script on the remote host, inside r.root when set. */
export function run(
  r: Remote,
  script: string,
  opts: { input?: string | Buffer; timeoutMs?: number } = {},
): Promise<RunResult> {
  const [cmd, ...args] = sshArgv(r.host);
  const remote = r.root ? `cd ${q(r.root)} && ${script}` : script;
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, [...args, remote], { stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (c: Buffer) => out.push(c));
    child.stderr.on("data", (c: Buffer) => err.push(c));
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          err.push(Buffer.from(`\n[timed out after ${opts.timeoutMs} ms]`));
          child.kill();
        }, opts.timeoutMs)
      : undefined;
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 124, stdout: Buffer.concat(out), stderr: Buffer.concat(err) });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(opts.input ?? "");
  });
}
