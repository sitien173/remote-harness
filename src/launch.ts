import { type ChildProcess, spawn } from "node:child_process";
import { homedir } from "node:os";
import { setting } from "./remote.ts";

/** What claude-remote, codex-remote and agy-remote read from their command line. */
export interface CommandLine {
  host: string;
  /** The remote directory as typed, with a local home the shell expanded mapped back to ~. */
  dir?: string;
  /** Arguments after --, passed to the agent unchanged. */
  extra: string[];
  /** --yolo, or REMOTE_HARNESS_YOLO=1: the agent's own switch that skips every permission prompt. */
  yolo: boolean;
  /** --print <prompt>: one non-interactive turn with this prompt, then exit with the agent's exit code. */
  print?: string;
}

/** The part of the usage text all three commands share. */
export const RUN_OPTIONS = `ssh-host is a Host from ~/.ssh/config. It defaults to $REMOTE_HARNESS_HOST.
remote-dir starts with /, ~ or . and defaults to the remote home directory.

Options (before --):
  --print <prompt>, -p <prompt>   run one prompt non-interactively and exit (claude -p, codex exec, agy -p)
  --yolo                          skip every permission prompt with the agent's own bypass switch; also
                                  REMOTE_HARNESS_YOLO=1. Only for a remote host and project you trust.
  -h, --help                      show this help

Arguments after -- go to the agent unchanged.`;

const usageError = (message: string, usage: string): never => {
  console.error(`${message}\n\n${usage}`);
  process.exit(2);
};

/**
 * Parses [--yolo] [--print <prompt>] [ssh-host] [remote-dir] [-- agent-args...]. The host defaults to
 * REMOTE_HARNESS_HOST. Prints usage and exits on --help, a missing host or an unknown option.
 */
export function parseCommandLine(argv: string[], usage: string): CommandLine {
  const dash = argv.indexOf("--");
  const mine = dash < 0 ? argv : argv.slice(0, dash);
  const extra = dash < 0 ? [] : argv.slice(dash + 1);
  let yolo = ["1", "true", "yes"].includes((setting("YOLO") ?? "").toLowerCase());
  let print: string | undefined;
  const rest: string[] = [];
  for (let i = 0; i < mine.length; i++) {
    const a = mine[i];
    if (a === "-h" || a === "--help") {
      console.log(usage);
      process.exit(0);
    } else if (a === "--yolo") yolo = true;
    else if (a === "--print" || a === "-p") {
      print = mine[++i];
      if (print === undefined) usageError(`${a} needs a prompt`, usage);
    } else if (a.startsWith("--print=")) print = a.slice("--print=".length);
    else if (a.startsWith("-")) usageError(`unknown option ${a}; pass the agent's own options after --`, usage);
    else rest.push(a);
  }
  const isDir = (s?: string) => s !== undefined && /^([/~.]|[A-Za-z]:[\\/])/.test(s);
  const named = rest[0] !== undefined && !isDir(rest[0]);
  const [host, typed, ...stray] = named ? rest : [setting("HOST"), ...rest];
  if (stray.length) usageError(`unexpected argument ${stray[0]}`, usage);
  if (!host) usageError("no ssh-host given, and REMOTE_HARNESS_HOST is not set", usage);
  // PowerShell and Git Bash expand ~ to the local home directory before we see it; map that back to the remote home.
  // Git Bash writes C:\Users\me as /c/Users/me.
  const winHome = homedir().replaceAll("\\", "/").toLowerCase();
  const homes = [winHome, winHome.replace(/^([a-z]):/, "/$1")];
  const slashed = typed?.replaceAll("\\", "/");
  const localHome = homes.find((h) => slashed?.toLowerCase() === h || slashed?.toLowerCase().startsWith(`${h}/`));
  const dir = slashed && localHome ? `~${slashed.slice(localHome.length)}` : typed;
  return { host: host as string, dir, extra, yolo, print };
}

/**
 * Runs the agent in the foreground with the terminal. Exits with the agent's exit code after stopping the helper
 * processes, such as the status watcher.
 */
export function launchAgent(opts: {
  name: string;
  command: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  helpers?: ChildProcess[];
}): void {
  const helpers = opts.helpers ?? [];
  const child = spawn(opts.command, opts.args, { cwd: opts.cwd, stdio: "inherit", env: opts.env ?? process.env });
  process.on("SIGINT", () => {}); // the agent handles Ctrl+C itself
  child.on("error", (e) => {
    for (const h of helpers) h.kill();
    console.error(`${opts.name}: cannot start ${opts.command}: ${e.message}`);
    process.exit(1);
  });
  child.on("exit", (code) => {
    for (const h of helpers) h.kill();
    process.exit(code ?? 1);
  });
}

/** Ends a command with its error message. */
export function fail(name: string, e: unknown): never {
  console.error(`${name}: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}
