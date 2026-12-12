import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { OrchestrationPeers } from "../src/orchestration-peers.ts";

test("two independent installations pair, route into the invited team, reconnect and revoke", async (t) => {
  const address = createServer();
  await new Promise((resolve) => address.listen(0, "127.0.0.1", resolve));
  const { port } = address.address();
  await new Promise((resolve) => address.close(resolve));
  const coordinator = { projectId: "p1", sessionId: "c1" };
  const worker = { projectId: "p2", sessionId: "c2" };
  const calls = [];
  const handle = async (scope, grant, call) => {
    if (call.op === "hello")
      return { roles: [{ id: "planner", name: "Planner" }] };
    calls.push({ scope, grant, call });
    return { task: "accepted" };
  };
  const directory = await mkdtemp(join(tmpdir(), "yomni-peer-receiver-"));
  const senderDirectory = await mkdtemp(join(tmpdir(), "yomni-peer-sender-"));
  let receiver = new OrchestrationPeers(directory, handle);
  const sender = new OrchestrationPeers(senderDirectory, handle);
  await Promise.all([receiver.load(), sender.load()]);
  t.after(async () => {
    await sender.close();
    await receiver.close();
    await Promise.all(
      [directory, senderDirectory].map((path) =>
        rm(path, { recursive: true, force: true }),
      ),
    );
  });
  const { invitation, grants } = await receiver.pair(worker, {
    type: "invite",
    name: "Coordinator",
    host: "127.0.0.1",
    port,
  });
  const {
    peers: [peer],
  } = await sender.pair(coordinator, {
    type: "connect",
    name: "Build machine",
    invitation,
  });
  assert.deepEqual(Object.keys(peer).sort(), ["id", "name", "roles"]);
  await receiver.close();
  receiver = new OrchestrationPeers(directory, handle);
  await receiver.load();
  const call = {
    op: "submit",
    dispatchId: "attempt",
    roleId: "planner",
    title: "Plan",
    spec: "Plan release",
    worktree: "current",
    mode: "chat",
  };
  assert.deepEqual(await sender.call(coordinator, peer.id, call), {
    task: "accepted",
  });
  assert.deepEqual(calls, [{ scope: worker, grant: grants[0].id, call }]);
  await assert.rejects(sender.call(worker, peer.id, call));
  await receiver.pair(worker, { type: "revoke", id: grants[0].id });
  await assert.rejects(sender.call(coordinator, peer.id, call));
});
