import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { compare, nextVersion, releaseChangelog, releaseNotes } from "../scripts/release.mjs";

const REPO = "https://github.com/o/r";
const FIRST = `# Changelog

Intro.

## [Unreleased]

### Added

- One thing.

[Unreleased]: https://github.com/o/r/commits/main
`;

test("versions bump by level, or to an exact version that is not lower", () => {
  assert.equal(nextVersion("0.1.0", "patch"), "0.1.1");
  assert.equal(nextVersion("0.1.3", "minor"), "0.2.0");
  assert.equal(nextVersion("0.9.3", "major"), "1.0.0");
  assert.equal(nextVersion("0.2.0-rc.1", "patch"), "0.2.0");
  assert.equal(nextVersion("0.1.0", "0.1.0"), "0.1.0", "the first release keeps the version package.json has");
  assert.equal(nextVersion("0.1.0", "v0.2.0-rc.1"), "0.2.0-rc.1");
  assert.throws(() => nextVersion("0.2.0", "0.1.9"), /lower than the current version 0\.2\.0/);
  assert.throws(() => nextVersion("0.2.0", "next"), /not a version or a bump level/);
  assert.ok(compare("1.0.0-rc.2", "1.0.0-rc.10") < 0);
  assert.ok(compare("1.0.0-rc.1", "1.0.0") < 0);
  assert.ok(compare("1.0.0-1", "1.0.0-alpha") < 0);
  assert.equal(compare("1.2.3", "1.2.3"), 0);
});

test("the first release moves the Unreleased notes under the version and links its tag", () => {
  const out = releaseChangelog(FIRST, "0.1.0", "2026-12-20", REPO);
  assert.equal(
    out,
    `# Changelog

Intro.

## [Unreleased]

## [0.1.0] - 2026-12-20

### Added

- One thing.

[Unreleased]: https://github.com/o/r/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/o/r/releases/tag/v0.1.0
`,
  );
  assert.equal(releaseNotes(out, "0.1.0"), "### Added\n\n- One thing.");
});

test("a later release compares with the one before, and newest links come first", () => {
  const first = releaseChangelog(FIRST, "0.1.0", "2026-12-20", REPO);
  const withMore = first.replace("## [Unreleased]\n", "## [Unreleased]\n\n### Fixed\n\n- A bug.\n");
  const out = releaseChangelog(withMore, "0.1.1", "2026-12-21", REPO);
  assert.match(
    out,
    /## \[Unreleased\]\n\n## \[0\.1\.1\] - 2026-12-21\n\n### Fixed\n\n- A bug\.\n\n## \[0\.1\.0\] - 2026-12-20/,
  );
  assert.match(
    out,
    /\[Unreleased\]: https:\/\/github\.com\/o\/r\/compare\/v0\.1\.1\.\.\.HEAD\n\[0\.1\.1\]: https:\/\/github\.com\/o\/r\/compare\/v0\.1\.0\.\.\.v0\.1\.1\n\[0\.1\.0\]: /,
  );
  assert.equal(releaseNotes(out, "0.1.1"), "### Fixed\n\n- A bug.");
  assert.equal(releaseNotes(out, "0.1.0"), "### Added\n\n- One thing.");
});

test("a release needs notes under Unreleased and a version without a section", () => {
  const first = releaseChangelog(FIRST, "0.1.0", "2026-12-20", REPO);
  assert.throws(() => releaseChangelog(first, "0.1.1", "2026-12-21", REPO), /nothing under ## \[Unreleased\]/);
  const more = first.replace("## [Unreleased]\n", "## [Unreleased]\n\n- x\n");
  assert.throws(() => releaseChangelog(more, "0.1.0", "2026-12-21", REPO), /already has a section for 0\.1\.0/);
  assert.throws(() => releaseNotes(first, "9.9.9"), /no section for 9\.9\.9/);
});

test("the bump command updates package.json's version and the changelog, keeping package.json's layout", () => {
  const dir = mkdtempSync(join(tmpdir(), "rh-release-"));
  const pkg = `{\n  "name": "x",\n  "version": "0.1.0",\n  "repository": { "type": "git", "url": "git+${REPO}.git" }\n}\n`;
  writeFileSync(join(dir, "package.json"), pkg);
  writeFileSync(join(dir, "CHANGELOG.md"), FIRST);
  const script = join(import.meta.dirname, "..", "scripts", "release.mjs");
  const bump = spawnSync(process.execPath, [script, "bump", "minor"], { cwd: dir, encoding: "utf8" });
  assert.equal(bump.status, 0, bump.stderr);
  assert.equal(bump.stdout, "0.2.0\n");
  assert.equal(readFileSync(join(dir, "package.json"), "utf8"), pkg.replace('"0.1.0"', '"0.2.0"'));
  assert.match(readFileSync(join(dir, "CHANGELOG.md"), "utf8"), /^## \[0\.2\.0\] - \d{4}-\d\d-\d\d$/m);
  const notes = spawnSync(process.execPath, [script, "notes", "v0.2.0"], { cwd: dir, encoding: "utf8" });
  assert.equal(notes.stdout, "### Added\n\n- One thing.\n");
  const again = spawnSync(process.execPath, [script, "bump", "patch"], { cwd: dir, encoding: "utf8" });
  assert.equal(again.status, 1);
  assert.match(again.stderr, /^release: nothing under ## \[Unreleased\]/);
});
