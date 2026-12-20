import { expect, test } from "claude-code/testing";

const STATUS = {
  host: "devbox",
  path: "~/projects/api",
  tmuxSession: "api",
  branch: "main",
  dirty: 2,
  ahead: 1,
  behind: 0,
  worktree: "fix-ui",
  tmux: "zsh,server",
};

const ABOVE = {
  plugin: "remote-status",
  component: "AbovePrompt",
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 3,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 3 },
    view: {},
  },
} as const;

// biome-ignore lint/suspicious/noExplicitAny: the test harness's hook registrar
function remoteSession(on: any, status: Record<string, unknown> = STATUS) {
  on("session.start", (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }));
  on("fs.read", (_: unknown, e: { path: string }) => {
    expect(e.path).toMatch(/[\\/]sessions[\\/]x\.status\.json$/);
    return { value: JSON.stringify(status) };
  });
  on("clock.every", () => ({ value: undefined }));
}

test("the row shows host, path, branch, changes, worktree and tmux windows", async ($, on) => {
  remoteSession(on);
  await $.session.start({ cwd: "/sessions/x", surface: "terminal", isInteractive: true });
  for (const surface of ["terminal", "desktop"] as const) {
    const ui = await $.ui.mount({ ...ABOVE, surface });
    expect((await ui.find({ type: "Text", text: /devbox/ }))?.text).toBe("devbox:~/projects/api");
    expect((await ui.find({ type: "Text", text: /main/ }))?.text).toBe("⎇ main ↑1");
    expect((await ui.find({ type: "Text", text: /●/ }))?.text).toBe("●2");
    expect((await ui.find({ type: "Text", text: /worktree/ }))?.text).toBe("worktree fix-ui");
    expect((await ui.find({ type: "Text", text: /tmux/ }))?.text).toBe("tmux api: zsh,server");
    expect(await ui.find({ type: "Text", text: /offline/ })).toBeUndefined();
    await ui.unmount();
  }
});

test("the row says offline when the watcher's connection has ended", async ($, on) => {
  remoteSession(on, { host: "devbox", path: "/srv/app", tmuxSession: "app", offline: true });
  await $.session.start({ cwd: "/sessions/x", surface: "terminal", isInteractive: true });
  const ui = await $.ui.mount({ ...ABOVE, surface: "terminal" });
  expect((await ui.find({ type: "Text", text: /devbox/ }))?.text).toBe("devbox:/srv/app");
  expect((await ui.find({ type: "Text", text: /offline/ }))?.text).toBe("offline");
  await ui.unmount();
});

test("outside a claude-remote session the row stays away", async ($, on) => {
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("fs.read", () => {
    throw new Error("ENOENT");
  });
  on("clock.every", () => ({ value: undefined }));
  on("ui.render", ($, e) => {
    const { Text } = $.ui.resolve(e);
    return <Text>engine</Text>;
  });
  await $.session.start({ cwd: "/plain", surface: "terminal", isInteractive: true });
  const ui = await $.ui.mount({ ...ABOVE, surface: "terminal" });
  expect((await ui.find({ type: "Text" }))?.text).toBe("engine");
  await ui.unmount();
});
