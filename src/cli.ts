#!/usr/bin/env node
import { claudeArgs, claudePrompt, claudeSession, STATUS_MOD, trustClaudeProject } from "./claude.ts";
import { prepareHost } from "./host.ts";
import { fail, launchAgent, parseCommandLine, RUN_OPTIONS } from "./launch.ts";
import { setting } from "./remote.ts";
import { watchStatus } from "./status.ts";

const NAME = "claude-remote";
const USAGE = `Usage: claude-remote [options] [ssh-host] [remote-dir] [-- claude-args...]

Starts Claude Code on this machine with its file and shell tools on the remote project.

${RUN_OPTIONS}`;

const { host, dir, extra, yolo, print } = parseCommandLine(process.argv.slice(2), USAGE);

try {
  const p = await prepareHost(host, dir);
  const s = claudeSession(host, p, { yolo });
  // The session folder is the harness's own: trusted without the dialog, in print mode too.
  trustClaudeProject(s.dir);
  const interactive = print === undefined;
  launchAgent({
    name: NAME,
    command: setting("CLAUDE") ?? "claude",
    args: claudeArgs({
      mcpConfig: s.mcpConfig,
      settings: s.settings,
      prompt: claudePrompt(host, p.root, s.dir, p.home),
      mod: interactive ? STATUS_MOD : undefined,
      yolo,
      print,
      extra,
    }),
    cwd: s.dir,
    // The status row only shows in an interactive session.
    helpers: interactive ? [watchStatus(host, p.root, p.home, s.status)] : [],
  });
} catch (e) {
  fail(NAME, e);
}
