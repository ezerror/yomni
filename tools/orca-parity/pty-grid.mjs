import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { sourceCommit } from "../../apps/desktop/tests/desktop/orca-functional-cases.mjs";
import { git, sha256 } from "./catalog.mjs";
import { fixedScreens, mixedScreen } from "./pty-grid-inputs.mjs";

const { values } = parseArgs({
  options: {
    orca: { type: "string" },
    output: { type: "string" },
    samples: { type: "string", default: "0" },
    seed: { type: "string", default: "1" },
    strict: { type: "boolean", default: true },
    "raw-xterm": { type: "boolean", default: false },
  },
});
const samples = Number(values.samples);
const seed = Number(values.seed);
assert(Number.isSafeInteger(samples) && samples >= 0, "--samples must be a non-negative integer");
assert(Number.isSafeInteger(seed) && seed > 0 && Number.isSafeInteger(seed + samples), "Invalid initial seed");

const root = fileURLToPath(new URL("../../", import.meta.url));
const host = join(root, "apps", "desktop");
const require = createRequire(join(host, "package.json"));
const { build } = require("esbuild");
const { Terminal } = require("@xterm/headless");
const ref = resolve(values.orca ?? join(root, "../reference-repos/orca"));
const sourcePath = "src/main/daemon/emulation/testing/serialize-grid-cell-descriptors.ts";
const source = git(ref, "show", sourceCommit + ":" + sourcePath);
const dest = resolve(values.output ?? join(host, "artifacts", "desktop"));
await mkdir(dest, { recursive: true });
const dir = await mkdtemp(join(dest, "pty-grid-"));
console.log(dir);

// Load the pinned comparison code from the Git object even if the reference
// checkout has moved. Both sides render with the host's actual xterm version.
const file = join(dir, "compare.cjs");
await build({
  stdin: {
    contents:
      source +
      '\nexport {PtyScreen} from "./src/main/processes/pty-screen";' +
      '\nexport {prepareTerminalReflow} from "@yomni/plugin-sdk/terminal-reflow";' +
      '\nexport {writeReplayFrame} from "../../plugins/terminal/ui/terminal-scrollback";',
    loader: "ts",
    resolveDir: host,
  },
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  outfile: file,
});
const { PtyScreen, writeReplayFrame, prepareTerminalReflow, compareBufferRows, cellDescriptor, CLIPPED } = require(file);
const write = (term, data) => new Promise((resolve) => term.write(data, resolve));
function terminal(cols, rows) {
  return new Terminal({
    cols,
    rows,
    allowProposedApi: true,
    scrollback: 2000,
    logLevel: "off",
    ...(process.platform === "win32" ? { windowsPty: { backend: "conpty" }, reflowCursorLine: true } : {}),
  });
}

// The reference trims trailing default-blank rows before its clipped-wide
// cell comparison. Report those raw differences separately. Identify a
// clipped last cell facing a one-column blank, and check every other cell.
function trailingClips(diff, expected, actual, cols, rows) {
  // The first discarded row may be blank, with the actual clipped glyph
  // further down. Check all rows, including those the reference trimmed.
  if (diff.stage !== "visible" || diff.actual !== undefined || expected.type !== "alternate") return [];
  const blank = cellDescriptor(undefined, 0, cols);
  const clips = [];
  for (let y = 0; y < rows; y++) {
    const a = expected.getLine(expected.baseY + y),
      b = actual.getLine(actual.baseY + y);
    if (!a || !b) return [];
    for (let x = 0; x < cols; x++) {
      const left = cellDescriptor(a, x, cols),
        right = cellDescriptor(b, x, cols);
      if (y >= diff.row && right !== blank) return [];
      if (left === right) continue;
      const cell = b.getCell(x);
      if (
        left !== CLIPPED ||
        x !== cols - 1 ||
        y < diff.row ||
        cell?.getWidth() !== 1 ||
        cell.getChars() !== "" ||
        right !== blank
      )
        return [];
      clips.push(y);
    }
  }
  return clips;
}

function compare(source, replay) {
  const { cols, rows } = source;
  const a = source.buffer.active,
    b = replay.buffer.active;
  const diffs = [];
  const mismatch = (stage, left, right) => {
    if (JSON.stringify(left) !== JSON.stringify(right)) diffs.push({ stage, expected: left, actual: right });
  };
  const visible = compareBufferRows("visible", a, a.baseY, a.baseY + rows, b, b.baseY, b.baseY + rows, cols);
  const normal = compareBufferRows(
    "normal",
    source.buffer.normal,
    0,
    source.buffer.normal.length,
    replay.buffer.normal,
    0,
    replay.buffer.normal.length,
    cols,
  );
  if (visible) diffs.push(visible);
  if (normal) diffs.push(normal);
  mismatch("buffer", a.type, b.type);
  mismatch("cursor", [a.cursorX, a.cursorY], [b.cursorX, b.cursorY]);
  const wraps = (t) => Array.from({ length: rows }, (_, y) => !!t.getLine(t.baseY + y)?.isWrapped);
  mismatch("wraps", wraps(a), wraps(b));
  const modes = (t) => {
    const { synchronizedOutputMode, ...selected } = t.modes;
    return selected;
  };
  mismatch("modes", modes(source), modes(replay));
  return { diffs, clips: diffs.length === 1 ? trailingClips(diffs[0], a, b, cols, rows) : [] };
}

async function roundTrip(input) {
  const { cols, rows, resize, before, after, suffix } = input;
  const expected = terminal(cols, rows);
  const screen = new PtyScreen(
    cols,
    rows,
    () => {},
    () => {},
  );
  let actual;
  try {
    screen.write(before, false);
    await write(expected, before);
    if (resize) {
      if (!values["raw-xterm"]) prepareTerminalReflow(expected, resize[0]);
      expected.resize(...resize);
      screen.resize(...resize);
    }
    screen.write(after, false);
    await write(expected, after);
    const cursor = before.length + after.length;
    const frame = JSON.parse(JSON.stringify(await screen.snapshot(cursor)));
    assert(
      frame && frame.cols === expected.cols && frame.rows === expected.rows && frame.cursor === cursor,
      "Missing or stale frame",
    );
    actual = terminal(frame.cols, frame.rows);
    await new Promise((done) => writeReplayFrame(actual, (data, _end, cb) => actual.write(data, cb), frame, "", done));
    const initial = compare(expected, actual);
    await Promise.all([write(expected, suffix), write(actual, suffix)]);
    const next = compare(expected, actual);
    if (!initial.diffs.length && !next.diffs.length) {
      const widened = cols > frame.cols;
      if (widened) {
        // A clipped wide character may look identical to a blank in a
        // narrow pane. Compare it again after exposing the entire row.
        if (!values["raw-xterm"]) prepareTerminalReflow(expected, cols);
        prepareTerminalReflow(actual, cols);
        expected.resize(cols, frame.rows);
        actual.resize(cols, frame.rows);
        for (const [phase, data] of [
          ["widen", ""],
          ["edit", "\x1b[?6l\x1b[r\x1b[1;1H..!"],
          ["shell", expected.buffer.active.type === "alternate" ? "\x1b[?1049l$ " : "\r\n$ "],
        ]) {
          if (data) await Promise.all([write(expected, data), write(actual, data)]);
          const { diffs } = compare(expected, actual);
          if (diffs.length) return { id: input.id, status: "failed", widened, phase, diffs, input };
        }
      }
      return { id: input.id, status: "exact", widened };
    }
    const detail = { id: input.id, initial: initial.diffs, continued: next.diffs, input };
    if (
      !initial.clips.length ||
      (next.diffs.length && !next.clips.length) ||
      next.clips.some((y) => !initial.clips.includes(y))
    )
      return { ...detail, status: "failed" };
    // A clip must not mask any cursor drift, turn into a wrapped line or
    // survive an overwrite. Compare again before and after leaving the TUI.
    const checks = [];
    if (next.clips.length) {
      const commands = [
        "\x1b[?6l\x1b[r" + next.clips.map((y) => "\x1b[" + (y + 1) + ";1H\x1b[2KX").join(""),
        "\x1b[?1049l$ ",
      ];
      for (const command of commands) {
        await Promise.all([write(expected, command), write(actual, command)]);
        checks.push(compare(expected, actual).diffs);
      }
    }
    return {
      ...detail,
      clippedRows: initial.clips,
      continuedClips: next.clips,
      overwriteAndReturn: checks,
      status: checks.some((diffs) => diffs.length) ? "failed" : "clipped-blank",
    };
  } finally {
    actual?.dispose();
    expected.dispose();
    screen.dispose();
  }
}

const fixed = fixedScreens();
let index = 0;
const count = fixed.length + samples;
const results = [];
async function run() {
  while (index < count) {
    const i = index++;
    const input = fixed[i] ?? mixedScreen(seed + i - fixed.length);
    try {
      results[i] = await roundTrip(input);
    } catch (error) {
      results[i] = { id: input.id, status: "failed", error: String(error), input };
    }
  }
}
await Promise.all(Array.from({ length: 48 }, run));
assert.equal(new Set(results.map((r) => r.id)).size, count);
const summary = {
  sourceCommit,
  sourcePath,
  sourceSha: sha256(source),
  yomni: git(root, "rev-parse", "HEAD"),
  platform: process.platform,
  liveResize: values["raw-xterm"] ? "unmodified-xterm" : "yomni",
  fixed: fixed.length,
  samples,
  seed,
  total: count,
  widened: results.filter((r) => r.widened).length,
  exact: results.filter((r) => r.status === "exact").length,
  clippedBlank: results.filter((r) => r.status === "clipped-blank").length,
  continuedClips: results.filter((r) => r.continuedClips?.length).length,
  strict: values.strict,
  passed: results.every((r) => r.status === "exact"),
  failed: results.filter((r) => r.status !== "exact").length,
};
await writeFile(join(dir, "report.json"), JSON.stringify({ summary, results }, null, 2) + "\n", { flag: "wx" });
console.log(JSON.stringify(summary));
if (!summary.passed) process.exitCode = 1;
