#!/usr/bin/env node
import { codexArgs, codexCommand, codexPrompt, codexSession, hasProfile } from "./codex.ts";
import { prepareHost } from "./host.ts";
import { fail, launchAgent, parseCommandLine, RUN_OPTIONS } from "./launch.ts";

const NAME = "codex-remote";
const USAGE = `Usage: codex-remote [options] [ssh-host] [remote-dir] [-- codex-args...]

Starts Codex on this machine with its file and shell tools on the remote project.

${RUN_OPTIONS}`;

const { host, dir, extra, yolo, print } = parseCommandLine(process.argv.slice(2), USAGE);

try {
  const p = await prepareHost(host, dir);
  const s = codexSession(host, p);
  if (hasProfile(extra))
    console.error(`${NAME}: your -p replaces profile ${s.profile}, so Codex may ask whether to trust ${s.dir}.`);
  launchAgent({
    name: NAME,
    command: codexCommand(),
    args: codexArgs(s.servers, codexPrompt(host, p.root, s.dir, p.home), extra, { profile: s.profile, yolo, print }),
    cwd: s.dir,
  });
} catch (e) {
  fail(NAME, e);
}
