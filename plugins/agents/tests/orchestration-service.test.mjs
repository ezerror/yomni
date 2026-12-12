import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { OrchestrationService } from "../src/orchestration-service.ts";

class Execution {
  runs = new Map();
  instructions = new Map();
  mail = new Map();
  async binding() {
    return { roles: [{ id: "reviewer", name: "Reviewer" }] };
  }
  async launch(input, prepared) {
    this.instructions.set(input.dispatchId, input.task);
    const binding = {
      projectId: input.projectId,
      sessionId: "worker-" + input.dispatchId,
      runId: "run-" + input.dispatchId,
    };
    await prepared(binding);
    this.runs.set(input.dispatchId, { outcome: "running", body: "", binding });
    return binding;
  }
  async inspect(id) {
    return this.runs.get(id);
  }
  async transcript(id) {
    assert.ok(this.runs.has(id));
    return [{ role: "assistant", content: "Checked the current release." }];
  }
  async stop(id) {
    this.runs.get(id).outcome = "cancelled";
  }
  async deliver(id, mid, body) {
    this.mail.set(mid, { id, body });
  }
  async deliverCoordinator(projectId, id, mid, body) {
    this.mail.set(mid, { id, body });
  }
}
async function installation(t) {
  const dir = await mkdtemp(join(tmpdir(), "yomni-orchestration-test-"));
  const execution = new Execution();
  const node = new OrchestrationService(dir, execution);
  await node.load();
  t.after(async () => {
    await node.close();
    await rm(dir, { recursive: true, force: true });
  });
  return { node, execution };
}
async function freePort() {
  const socket = createServer();
  await new Promise((resolve) => socket.listen(0, "127.0.0.1", resolve));
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  return port;
}
test("remote assignment stays in its paired team and relays a worker question, answer and final report", async (t) => {
  const home = await installation(t);
  const remote = await installation(t);
  const source = { projectId: "build", sessionId: "coordinator" };
  const dest = { projectId: "test", sessionId: "receiving-team" };
  const invite = await remote.node.peers.pair(dest, {
    type: "invite",
    host: "127.0.0.1",
    port: await freePort(),
    name: "Build",
  });
  const {
    peers: [peer],
  } = await home.node.peers.pair(source, {
    type: "connect",
    name: "Verifier",
    invitation: invite.invitation,
  });
  await home.node.mutate(source, {
    type: "createRun",
    id: "r",
    title: "Release review",
  });
  await home.node.mutate(source, {
    type: "createTask",
    id: "a",
    runId: "r",
    title: "Check",
    spec: "Review this change",
    target: {
      kind: "peer",
      peerId: peer.id,
      roleId: "reviewer",
      worktree: "current",
      mode: "chat",
    },
  });
  await home.node.mutate(source, {
    type: "openGate",
    id: "choice",
    taskId: "a",
    question: "Which build?",
  });
  await home.node.mutate(source, {
    type: "resolveGate",
    gateId: "choice",
    resolution: "Build 72",
  });
  await home.node.mutate(source, { type: "start", taskId: "a" });
  await home.node.refreshAll();
  const [incoming] = remote.node.snapshot(dest).tasks;
  assert.equal(incoming.status, "ready");
  assert.match(incoming.spec, /Which build\?\nBuild 72/);
  assert.equal(remote.execution.runs.size, 0);
  await assert.rejects(
    remote.node.mutate(dest, { type: "start", taskId: incoming.id }),
    /receiving team/,
  );
  await remote.node.mutate(dest, { type: "start", taskId: incoming.id }, true);
  await remote.node.refreshAll();
  const [attempt] = remote.node.snapshot(dest).dispatches;
  const worker = {
    projectId: dest.projectId,
    sessionId: attempt.binding.sessionId,
  };
  for (let i = 0; i < 7; i++)
    await remote.node.worker(
      worker,
      { type: "send", body: `Progress ${i}` },
      `progress-${i}`,
    );
  await remote.node.worker(
    worker,
    { type: "ask", body: "Which release?" },
    "first-question",
  );
  await home.node.refreshAll();
  await home.node.refreshAll();
  const question = home.node
    .snapshot(source)
    .messages.find((m) => m.kind === "question");
  assert.equal(question.body, "Which release?");
  await home.node.mutate(source, {
    type: "answer",
    messageId: question.id,
    body: "The current release.",
  });
  await home.node.refreshAll();
  await remote.node.refreshAll();
  assert.ok(
    [...remote.execution.mail.values()].some(
      (m) => m.id === attempt.id && m.body === "The current release.",
    ),
  );
  await remote.node.worker(
    worker,
    { type: "report", outcome: "succeeded", body: "Checks passed." },
    "report-1",
  );
  await home.node.refreshAll();
  await home.node.refreshAll();
  const result = home.node.snapshot(source);
  assert.equal(result.tasks[0].status, "completed");
  assert.equal(result.messages.filter((m) => m.kind === "message").length, 7);
  assert.deepEqual(await home.node.open(source, "a"), {
    transcript: [
      { role: "assistant", content: "Checked the current release." },
    ],
  });
  assert.equal(result.messages.filter((m) => m.kind === "report").length, 1);
  assert.ok(
    [...home.execution.mail.values()].some(
      (m) => m.id === source.sessionId && m.body.includes("Checks passed."),
    ),
  );
  await home.node.mutate(source, {
    type: "createTask",
    id: "b",
    runId: "r",
    title: "Summarize",
    spec: "Write a summary",
    deps: ["a"],
  });
  await home.node.refreshAll();
  await home.node.refreshAll();
  const followUp = home.node
    .snapshot(source)
    .tasks.find((task) => task.id === "b");
  assert.match(
    home.execution.instructions.get(followUp.currentDispatchId),
    /Result from Check:\nChecks passed\./,
  );
});
