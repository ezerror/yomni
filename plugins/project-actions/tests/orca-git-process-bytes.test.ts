import assert from "node:assert/strict";
import { test } from "node:test";
import { promisify } from "node:util";
import { execFile } from "@yomni/plugin-sdk/workspace-process";

// ORCA process-capture fixtures adapted to the SDK's local process boundary.
const run = promisify(execFile);
const stdout = Buffer.from([0, 255, 128, 10]);
const stderr = Buffer.from([128, 255, 0, 10]);
const writeBytes =
  "process.stdout.write(Buffer.from([0,255,128,10]));process.stderr.write(Buffer.from([128,255,0,10]));";
const options = {
  encoding: "buffer",
  timeout: 3000,
  windowsHide: true,
} as const;

test("ORCA Git process preserves arbitrary bytes on both streams", async () => {
  assert.deepEqual(await run(process.execPath, ["-e", writeBytes], options), {
    stdout,
    stderr,
  });
});

test("ORCA Git process preserves bytes and the nonzero exit status", async () => {
  await assert.rejects(
    run(process.execPath, ["-e", writeBytes + "process.exitCode=7"], options),
    { code: 7, stdout, stderr },
  );
});

test("ORCA Git process rejects overflow and retains the clipped stdout bytes", async () => {
  await assert.rejects(
    run(process.execPath, ["-e", writeBytes], { ...options, maxBuffer: 3 }),
    {
      code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
      stdout: stdout.subarray(0, 3),
    },
  );
});

test(
  "ORCA Git process strips a WSL process-group marker",
  {
    skip: "Yomni's process adapter has no equivalent in-band WSL process-group marker to strip.",
  },
  () => {},
);
