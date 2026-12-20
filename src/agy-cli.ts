#!/usr/bin/env node
import { agyArgs, agyCommand, agySession } from "./agy.ts";
import { prepareHost } from "./host.ts";
import { fail, launchAgent, parseCommandLine, RUN_OPTIONS } from "./launch.ts";

const NAME = "agy-remote";
const USAGE = `Usage: agy-remote [options] [ssh-host] [remote-dir] [-- agy-args...]

Starts the Antigravity CLI on this machine with its file and shell tools on the remote project.

${RUN_OPTIONS}`;

const { host, dir, extra, yolo, print } = parseCommandLine(process.argv.slice(2), USAGE);

try {
  const p = await prepareHost(host, dir);
  const s = agySession(host, p);
  // In print mode Antigravity denies every tool it would ask about, allow rules or not, so the remote tools need --yolo.
  if (print !== undefined && !yolo && !extra.includes("--dangerously-skip-permissions"))
    console.error(
      `${NAME}: --print without --yolo: Antigravity refuses tools it would ask about, the remote ones too.`,
    );
  launchAgent({ name: NAME, command: agyCommand(), args: agyArgs(s.settings, extra, { yolo, print }), cwd: s.dir });
} catch (e) {
  fail(NAME, e);
}
