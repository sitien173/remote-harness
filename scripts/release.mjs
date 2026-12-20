#!/usr/bin/env node
// @ts-check
/**
 * The release helper behind .github/workflows/prepare-release.yml and release.yml. It runs from the repository root:
 *
 *   node scripts/release.mjs bump <patch|minor|major|X.Y.Z[-pre]>
 *       moves CHANGELOG.md's Unreleased notes under the new version with today's date, updates the compare links,
 *       sets the version in package.json and prints the new version
 *   node scripts/release.mjs notes <X.Y.Z>
 *       prints that version's CHANGELOG.md section, for the GitHub release
 *
 * Node built-ins only, so the workflows need no install step.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/** @param {string} v */
function parse(v) {
  const m = SEMVER.exec(v);
  if (!m) throw new Error(`not a semantic version: ${v}`);
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split(".") : [] };
}

/**
 * Orders two versions the semver way: a prerelease sorts before its release, and prerelease parts compare as numbers
 * when both are numeric, numbers before words otherwise.
 * @param {string} a @param {string} b @returns {number}
 */
export function compare(a, b) {
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] - y.core[i];
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i++) {
    const [p, q] = [x.pre[i], y.pre[i]];
    if (p === q) continue;
    const [pn, qn] = [/^\d+$/.test(p), /^\d+$/.test(q)];
    if (pn && qn) return Number(p) - Number(q);
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return x.pre.length - y.pre.length;
}

/**
 * The version a release gets: current bumped by patch, minor or major, or an exact version that is not lower. Patch on
 * a prerelease releases that version (0.2.0-rc.1 becomes 0.2.0).
 * @param {string} current @param {string} spec @returns {string}
 */
export function nextVersion(current, spec) {
  const { core, pre } = parse(current);
  const [major, minor, patch] = core;
  if (spec === "major") return `${major + 1}.0.0`;
  if (spec === "minor") return `${major}.${minor + 1}.0`;
  if (spec === "patch") return pre.length ? `${major}.${minor}.${patch}` : `${major}.${minor}.${patch + 1}`;
  const version = spec.replace(/^v/, "");
  if (!SEMVER.test(version)) throw new Error(`not a version or a bump level (patch, minor, major): ${spec}`);
  if (compare(version, current) < 0) throw new Error(`${version} is lower than the current version ${current}`);
  return version;
}

/** @param {string} s */
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where a section's body ends: at the next version heading or the link references. @param {string} text */
const sectionEnd = (text) => {
  const at = text.search(/^## \[|^\[[^\]]+\]: /m);
  return at < 0 ? text.length : at;
};

/**
 * Sets the link reference [name]: url. The Unreleased link stays first; a version's link goes right after it.
 * @param {string} text @param {string} name @param {string} url
 */
function setLink(text, name, url) {
  const line = `[${name}]: ${url}`;
  const existing = new RegExp(`^\\[${escapeRegExp(name)}\\]: .*$`, "m");
  if (existing.test(text)) return text.replace(existing, () => line);
  const unreleased = /^\[Unreleased\]: .*$/m.exec(text);
  if (unreleased && name !== "Unreleased") {
    const at = unreleased.index + unreleased[0].length;
    return `${text.slice(0, at)}\n${line}${text.slice(at)}`;
  }
  return `${text.trimEnd()}\n\n${line}\n`;
}

/**
 * Moves the notes under ## [Unreleased] into a new ## [version] - date section and points the links at the new tag.
 * Throws when there are no notes, or the version already has a section.
 * @param {string} changelog @param {string} version @param {string} date @param {string} repo
 * @returns {string}
 */
export function releaseChangelog(changelog, version, date, repo) {
  const head = /^## \[Unreleased\][^\n]*\n/m.exec(changelog);
  if (!head) throw new Error("CHANGELOG.md has no ## [Unreleased] section");
  if (new RegExp(`^## \\[${escapeRegExp(version)}\\]`, "m").test(changelog))
    throw new Error(`CHANGELOG.md already has a section for ${version}`);
  const start = head.index + head[0].length;
  const end = start + sectionEnd(changelog.slice(start));
  const notes = changelog.slice(start, end).trim();
  if (!notes) throw new Error("nothing under ## [Unreleased] in CHANGELOG.md: list the changes there first");
  const previous = /^## \[(\d[^\]]*)\]/m.exec(changelog.slice(end))?.[1];
  let out = `${changelog.slice(0, start)}\n## [${version}] - ${date}\n\n${notes}\n\n${changelog.slice(end)}`;
  out = setLink(out, "Unreleased", `${repo}/compare/v${version}...HEAD`);
  out = setLink(
    out,
    version,
    previous ? `${repo}/compare/v${previous}...v${version}` : `${repo}/releases/tag/v${version}`,
  );
  return `${out.trimEnd()}\n`;
}

/**
 * The body of a version's section.
 * @param {string} changelog @param {string} version @returns {string}
 */
export function releaseNotes(changelog, version) {
  const head = new RegExp(`^## \\[${escapeRegExp(version)}\\][^\\n]*\\n`, "m").exec(changelog);
  if (!head) throw new Error(`CHANGELOG.md has no section for ${version}`);
  const start = head.index + head[0].length;
  const notes = changelog.slice(start, start + sectionEnd(changelog.slice(start))).trim();
  if (!notes) throw new Error(`CHANGELOG.md's section for ${version} is empty`);
  return notes;
}

/** The repository's web URL from package.json. @param {{ repository?: string | { url?: string } }} pkg */
function repoUrl(pkg) {
  const url = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
  if (!url) throw new Error("package.json has no repository URL, which the changelog links need");
  return url.replace(/^git\+/, "").replace(/\.git$/, "");
}

/** @param {string[]} argv */
function main(argv) {
  const [command, arg] = argv;
  const root = process.cwd();
  const changelogFile = join(root, "CHANGELOG.md");
  const changelog = readFileSync(changelogFile, "utf8");
  if (command === "notes" && arg) {
    process.stdout.write(`${releaseNotes(changelog, arg.replace(/^v/, ""))}\n`);
    return;
  }
  if (command === "bump" && arg) {
    const pkgFile = join(root, "package.json");
    const pkgText = readFileSync(pkgFile, "utf8");
    const pkg = JSON.parse(pkgText);
    const version = nextVersion(pkg.version, arg);
    const date = new Date().toISOString().slice(0, 10);
    const updated = releaseChangelog(changelog, version, date, repoUrl(pkg));
    // Only the version line changes, so package.json keeps its formatting.
    writeFileSync(
      pkgFile,
      pkgText.replace(/("version"\s*:\s*)"[^"]*"/, (_, key) => `${key}"${version}"`),
    );
    writeFileSync(changelogFile, updated);
    process.stdout.write(`${version}\n`);
    return;
  }
  throw new Error("usage: release.mjs bump <patch|minor|major|X.Y.Z> | release.mjs notes <X.Y.Z>");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`release: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  }
}
