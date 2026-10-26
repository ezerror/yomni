import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createDevHostLifecycle } from "./dev-host-lifecycle.mjs";

test("closing a host ends the session", async () => {
  const exits = [];
  const lifecycle = createDevHostLifecycle((code) => exits.push(code));
  const child = spawn(process.execPath, ["-e", "process.exit(0)"]);
  lifecycle.track(child);
  await once(child, "exit");
  assert.deepEqual(exits, [0]);
});

test("source restart preserves the session; closing the replacement ends it", async () => {
  const exits = [];
  const lifecycle = createDevHostLifecycle((code) => exits.push(code));
  const old = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
  lifecycle.track(old);
  lifecycle.restarting(old);
  old.kill();
  await once(old, "exit");
  assert.deepEqual(exits, []);
  const replacement = spawn(process.execPath, ["-e", "process.exit(7)"]);
  lifecycle.track(replacement);
  await once(replacement, "exit");
  assert.deepEqual(exits, [7]);
});

test("signal termination ends the session unless a restart was requested", async () => {
  const exits = [];
  const lifecycle = createDevHostLifecycle((...args) => exits.push(args));
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
  lifecycle.track(child);
  child.kill("SIGTERM");
  await once(child, "exit");
  assert.equal(exits.length, 1);
});
