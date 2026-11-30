import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConversationRunSnapshot } from "@yomni/contracts/plugin-conversation-runs";
import { afterEach, expect, it, vi } from "vitest";
import type { GroupInteraction, GroupMember } from "../shared/group-chat";
import {
  GroupChatService,
  type GroupChatPorts,
} from "../src/group-chat-service";

const fixtures: { path: string; services: GroupChatService[] }[] = [];
const selection = { profileId: "test", modelId: "work-model" };
const builder = { id: "builder", name: "Builder", avatar: "builder-avatar" };
const checker = { id: "checker", name: "Quality Check" };
const outsider = { id: "outsider", name: "Outsider" };

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    for (const service of fixture.services) await service.dispose();
    await rm(fixture.path, { recursive: true, force: true });
  }
});

async function fixture() {
  const path = await mkdtemp(join(tmpdir(), "yomni-group-chat-"));
  const services: GroupChatService[] = [];
  fixtures.push({ path, services });
  const catalog: GroupMember[] = [builder, checker, outsider];
  const runs = new Map<
    string,
    { snapshot: ConversationRunSnapshot; interactions: GroupInteraction[] }
  >();
  const receipts = new Map<string, string>();
  let sessions = 0;
  const ports = {
    members: () => catalog,
    createSession: vi.fn(async (_groupId, _title) => `session-${++sessions}`),
    start: vi.fn(async (input) => {
      const runId = `run-${receipts.size + 1}`;
      receipts.set(input.sessionId, runId);
      runs.set(runId, {
        snapshot: { runId, status: "running", text: "" },
        interactions: [],
      });
      return { runId };
    }),
    snapshot: vi.fn(async (sessionId, runId?: string) => {
      const receipt = receipts.get(sessionId);
      if (!receipt || (runId && runId !== receipt))
        throw new Error("Unowned run");
      return runs.get(receipt)!.snapshot;
    }),
    interactions: vi.fn(async (sessionId, runId) => {
      if (receipts.get(sessionId) !== runId) throw new Error("Unowned run");
      return runs.get(runId)!.interactions;
    }),
    respond: vi.fn(async (input) => {
      if (receipts.get(input.sessionId) !== input.runId)
        throw new Error("Unowned run");
      const state = runs.get(input.runId!)!;
      state.interactions = state.interactions.filter(
        (item) => item.id !== input.id,
      );
    }),
    stop: vi.fn(async (sessionId, runId) => {
      if (receipts.get(sessionId) !== runId) throw new Error("Unowned run");
      const state = runs.get(runId)!;
      state.snapshot = { runId, status: "cancelled", text: "" };
    }),
  } satisfies GroupChatPorts;
  const open = async () => {
    const service = new GroupChatService(
      path,
      ports,
      new AbortController().signal,
    );
    services.push(service);
    await service.initialize();
    return service;
  };
  const service = await open();
  const group = await service.create({
    name: "Release team",
    memberIds: [builder.id, checker.id],
  });
  const run = (id: string) => runs.get(id)!;
  const complete = (runId: string, text: string) => {
    run(runId).snapshot = { runId, text, status: "completed" };
  };
  return {
    path,
    catalog,
    ports,
    services,
    open,
    service,
    group,
    run,
    complete,
  };
}

it("requires roster membership and serializes addressed recipients in one durable attributed transcript", async () => {
  const { catalog, ports, service, group, complete, open } = await fixture();
  await expect(
    service.create({ name: "One", memberIds: [builder.id] }),
  ).rejects.toThrow("Choose 2 to 6");
  await expect(
    service.send({ id: group.id, content: "@Outsider work", selection }),
  ).rejects.toThrow("belongs to this group");
  await expect(
    service.send({
      id: group.id,
      content: "work",
      memberIds: [outsider.id],
      selection,
    }),
  ).rejects.toThrow("belongs to this group");
  expect((await service.get(group.id)).messages).toEqual([]);

  const user =
    "@Builder make the report. @Quality Check verify it. @Builder use CSV.";
  const accepted = await service.send({
    id: group.id,
    content: user,
    selection,
  });
  expect(accepted).toMatchObject({
    messages: [{ content: user }],
    active: { member: builder, pending: [checker] },
  });
  await expect(
    service.send({ id: group.id, content: "Second turn", selection }),
  ).rejects.toThrow("stop it first");
  await expect(
    service.update(group.id, {
      name: "New name",
      memberIds: [builder.id, outsider.id],
    }),
  ).rejects.toThrow("stop it first");
  await vi.waitFor(() => expect(ports.start).toHaveBeenCalledTimes(1));
  expect(ports.start).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({
      sessionId: "session-1",
      executor: { source: "yomni.app-assistants.source", id: builder.id },
      idempotencyKey: `${accepted.messages[0]!.id}:${builder.id}`,
      content: expect.stringContaining(user),
      selection,
    }),
  );
  expect(ports.start.mock.calls[0]![0].content).not.toContain(
    "Earlier group posts",
  );

  complete("run-1", "Wrote triage.csv");
  await vi.waitFor(() => expect(ports.start).toHaveBeenCalledTimes(2));
  expect(ports.createSession.mock.calls.map(([id]) => id)).toEqual([
    group.id,
    group.id,
  ]);
  expect(ports.start).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      sessionId: "session-2",
      executor: { source: "yomni.app-assistants.source", id: checker.id },
      content: expect.stringContaining(
        '{"sender":"Builder","message":"Wrote triage.csv"}',
      ),
    }),
  );
  complete("run-2", "Verified four rows");
  await vi.waitFor(async () =>
    expect((await service.get(group.id)).active).toBeUndefined(),
  );
  catalog[0] = { ...builder, name: "Build owner" };
  await service.dispose();
  const restarted = await open();
  expect(await restarted.get(group.id)).toMatchObject({
    members: [{ name: "Build owner" }, checker],
    messages: [
      { content: user },
      { member: builder, content: "Wrote triage.csv" },
      { member: checker, content: "Verified four rows" },
    ],
  });
  expect(ports.start).toHaveBeenCalledTimes(2);
});

it("lets explicit selection override mentions, defaults to the first member and expands everyone in roster order", async () => {
  const { service, group, ports, complete } = await fixture();
  const outcomes = [
    {
      content: "review this note for @OutsideOrg",
      memberIds: [checker.id, checker.id],
      expected: [checker.id],
    },
    {
      content: "forward this note for ops@example.com",
      expected: [builder.id],
    },
    {
      content: "@everyone compare outputs",
      expected: [builder.id, checker.id],
    },
  ];
  let index = 0;
  for (const { expected, ...input } of outcomes) {
    await service.send({ ...input, id: group.id, selection });
    for (const recipient of expected) {
      index++;
      await vi.waitFor(() => expect(ports.start).toHaveBeenCalledTimes(index));
      expect(ports.start.mock.calls[index - 1]![0].executor?.id).toBe(
        recipient,
      );
      complete(`run-${index}`, "Done");
    }
    await vi.waitFor(async () =>
      expect((await service.get(group.id)).active).toBeUndefined(),
    );
  }
});

it("relays only the exact active approval and stopping cannot launch a pending recipient", async () => {
  const { service, group, ports, run } = await fixture();
  await service.send({ id: group.id, content: "@everyone work", selection });
  await vi.waitFor(() => expect(ports.start).toHaveBeenCalledTimes(1));
  const approved: GroupInteraction = {
    id: "allow-write",
    kind: "approval",
    title: "Write report",
    requestDetails: { toolName: "write_file", input: { path: "triage.csv" } },
  };
  run("run-1").interactions = [approved];
  await vi.waitFor(async () =>
    expect((await service.get(group.id)).active?.interactions).toEqual([
      approved,
    ]),
  );
  await expect(
    service.respond({ id: group.id, interactionId: "forged", value: true }),
  ).rejects.toThrow("no longer available");
  await expect(
    service.respond({
      id: group.id,
      interactionId: approved.id,
      value: "always",
    }),
  ).rejects.toThrow("Approve or reject");
  expect(ports.respond).not.toHaveBeenCalled();
  await service.respond({
    id: group.id,
    interactionId: approved.id,
    value: "approve",
  });
  expect(ports.respond).toHaveBeenCalledExactlyOnceWith({
    sessionId: "session-1",
    runId: "run-1",
    id: approved.id,
    value: "approve",
  });
  expect((await service.get(group.id)).active?.interactions).toEqual([]);
  const stopped = await service.stop(group.id);
  expect(stopped).toMatchObject({
    messages: [
      { content: "@everyone work" },
      { member: builder, content: "", status: "cancelled" },
    ],
  });
  expect(stopped.messages.at(-1)?.retryable).toBeUndefined();
  await expect(
    service.retry(group.id, stopped.messages.at(-1)!.id),
  ).rejects.toThrow("cannot be retried");
  expect(ports.stop).toHaveBeenCalledExactlyOnceWith("session-1", "run-1");
  expect(ports.start).toHaveBeenCalledTimes(1);
  expect((await service.get(group.id)).active).toBeUndefined();
});

it("recovers an ambiguous durable receipt after restart without replaying its execution", async () => {
  const { path, service, group, ports, open } = await fixture();
  await service.send({ id: group.id, content: "@everyone work", selection });
  await vi.waitFor(() =>
    expect(ports.snapshot).toHaveBeenCalledWith("session-1", "run-1"),
  );
  await service.dispose();

  const store = join(path, "group-chats.json");
  const saved = JSON.parse(await readFile(store, "utf8"));
  delete saved[0].turn.runId;
  delete saved[0].turn.directory;
  await writeFile(store, JSON.stringify(saved), "utf8");
  const restarted = await open();
  await vi.waitFor(() =>
    expect(ports.snapshot).toHaveBeenCalledWith("session-1"),
  );
  await vi.waitFor(() =>
    expect(
      ports.snapshot.mock.calls.filter((call) => call[1] === "run-1"),
    ).toHaveLength(2),
  );
  expect((await restarted.get(group.id)).active?.member).toEqual(builder);
  await restarted.stop(group.id);
  expect(ports.stop).toHaveBeenCalledExactlyOnceWith("session-1", "run-1");
  expect(ports.start).toHaveBeenCalledTimes(1);
  expect((await restarted.get(group.id)).messages.at(-1)).toMatchObject({
    member: builder,
    status: "cancelled",
  });
});

it("resumes an unstarted automatic handoff after restart only with its saved source and attempt", async () => {
  const { path, service, group, ports, complete, open } = await fixture();
  await service.send({
    id: group.id,
    content: "Write and verify the file",
    selection,
  });
  await vi.waitFor(() => expect(ports.start).toHaveBeenCalledTimes(1));
  let abandonSession!: (error: Error) => void;
  ports.createSession.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        abandonSession = reject;
      }),
  );
  complete(
    "run-1",
    "Created the file.\nHandoff: @Quality Check Verify the file.",
  );
  await vi.waitFor(() => expect(ports.createSession).toHaveBeenCalledTimes(2));
  const disposed = service.dispose();
  abandonSession(new Error("App exited before the next session claim"));
  await disposed;

  const store = join(path, "group-chats.json");
  const saved = JSON.parse(await readFile(store, "utf8"));
  const original = saved[0].turn;
  const queued = original.recipients[0];
  expect(original.sessionId).toBeUndefined();
  expect(saved[0].messages.at(-1).dispatched).toEqual({
    rootMessageId: original.messageId,
    attemptIds: [queued.attemptId],
  });

  for (const mode of [
    "legacy",
    "changed-task",
    "stopping",
    "direct",
    "retry",
    "run-without-session",
  ]) {
    const checkpoint = structuredClone(saved);
    const room = checkpoint[0];
    if (mode === "legacy") delete room.messages.at(-1).dispatched;
    if (mode === "changed-task")
      room.turn.recipients[0].handoff.task = "Changed task";
    if (mode === "stopping") room.turn.stopping = true;
    if (mode === "direct") room.turn.recipients[0] = checker;
    if (mode === "run-without-session") room.turn.runId = "inconsistent-run";
    if (mode === "retry")
      room.turn.retry = {
        failureId: "another-failure",
        contextBeforeId: "another-failure",
      };
    await writeFile(store, JSON.stringify(checkpoint), "utf8");
    const conservative = await open();
    await vi.waitFor(async () =>
      expect((await conservative.get(group.id)).active).toBeUndefined(),
    );
    expect((await conservative.get(group.id)).messages.at(-1)?.status).toBe(
      mode === "stopping" ? "cancelled" : "interrupted",
    );
    expect(ports.start).toHaveBeenCalledTimes(1);
    await conservative.dispose();
  }

  await writeFile(store, JSON.stringify(saved), "utf8");
  const restarted = await open();
  await vi.waitFor(() => expect(ports.start).toHaveBeenCalledTimes(2));
  expect(ports.start.mock.calls[1]![0]).toMatchObject({
    idempotencyKey: queued.attemptId,
    executor: { id: checker.id },
    content: expect.stringContaining(
      'Handoff from "Builder":\nVerify the file.',
    ),
  });
  complete("run-2", "The file passed verification.");
  await vi.waitFor(async () =>
    expect((await restarted.get(group.id)).active).toBeUndefined(),
  );
  const finished = await restarted.get(group.id);
  expect(finished.messages.map((message) => message.member?.id)).toEqual([
    undefined,
    builder.id,
    checker.id,
  ]);
  expect(finished.messages[1]).not.toHaveProperty("dispatched");
  expect(finished.messages[2]).toMatchObject({ handoffFrom: builder });
}, 10_000);

it("stops a run whose start receipt arrives after the user requests cancellation", async () => {
  const { service, group, ports } = await fixture();
  const start = ports.start.getMockImplementation()!;
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  ports.start.mockImplementationOnce(async (input) => {
    const receipt = await start(input);
    await delayed;
    return receipt;
  });
  try {
    await service.send({ id: group.id, content: "@everyone work", selection });
    await vi.waitFor(() => expect(ports.start).toHaveBeenCalledTimes(1));
    expect((await service.stop(group.id)).active).toMatchObject({
      member: builder,
      pending: [],
      interactions: [],
    });
    expect(ports.stop).not.toHaveBeenCalled();
  } finally {
    release();
  }
  await vi.waitFor(async () =>
    expect((await service.get(group.id)).active).toBeUndefined(),
  );
  expect(ports.stop).toHaveBeenCalledExactlyOnceWith("session-1", "run-1");
  expect(ports.start).toHaveBeenCalledTimes(1);
});

it("keeps an unconfirmed exact receipt if observation and cancellation both fail", async () => {
  const { service, group, ports } = await fixture();
  ports.snapshot.mockRejectedValueOnce(new Error("snapshot unavailable"));
  ports.stop.mockRejectedValueOnce(new Error("stop unavailable"));
  await service.send({ id: group.id, content: "@everyone work", selection });
  await vi.waitFor(async () =>
    expect((await service.get(group.id)).active?.unavailable).toBe(true),
  );
  await expect(
    service.send({ id: group.id, content: "Retry", selection }),
  ).rejects.toThrow("stop it first");
  await service.stop(group.id);
  expect(ports.stop.mock.calls).toEqual([
    ["session-1", "run-1"],
    ["session-1", "run-1"],
  ]);
  expect(ports.start).toHaveBeenCalledTimes(1);
  expect((await service.get(group.id)).active).toBeUndefined();
});

it("stops the dependency chain on a real failed run and excludes the failure from future model context", async () => {
  const { service, group, ports, run, complete } = await fixture();
  await service.send({ id: group.id, content: "@everyone work", selection });
  await vi.waitFor(() => expect(ports.start).toHaveBeenCalledTimes(1));
  run("run-1").snapshot = {
    runId: "run-1",
    status: "failed",
    text: "Unverified partial output",
  };
  await vi.waitFor(async () =>
    expect((await service.get(group.id)).active).toBeUndefined(),
  );
  expect((await service.get(group.id)).messages.at(-1)).toMatchObject({
    member: builder,
    status: "failed",
  });
  expect(ports.start).toHaveBeenCalledTimes(1);
  await service.send({
    id: group.id,
    content: "@Quality Check check only",
    selection,
  });
  await vi.waitFor(() => expect(ports.start).toHaveBeenCalledTimes(2));
  expect(ports.start.mock.calls[1]![0].content).not.toContain(
    "Unverified partial output",
  );
  complete("run-2", "Checked");
});

it("hands one user request from the lead to a builder, checker, then back to the lead under durable member identities", async () => {
  const { catalog, service, group, ports, complete } = await fixture();
  const lead = { id: "lead", name: "Lead" };
  catalog.push(lead);
  await service.update(group.id, {
    name: group.name,
    memberIds: [lead.id, builder.id, checker.id],
  });
  const request =
    "@Lead Deliver the verified CSV without asking me to forward requests.";
  await service.send({ id: group.id, content: request, selection });
  await vi.waitFor(() => expect(ports.start).toHaveBeenCalledTimes(1));
  expect(ports.start.mock.calls[0]![0].content).toContain(
    'Group members: ["Lead","Builder","Quality Check"]',
  );
  expect(ports.start.mock.calls[0]![0].content).toContain(
    `Latest user message:\n${request}`,
  );

  const renamedBuilder = { ...builder, name: "Build owner" };
  catalog[catalog.indexOf(builder)] = renamedBuilder;
  complete(
    "run-1",
    "Handoff: @Builder Write triage.csv with four sorted rows.\nHandoff: @Outsider Leave the room.",
  );
  await vi.waitFor(() => expect(ports.start).toHaveBeenCalledTimes(2));
  expect((await service.get(group.id)).active).toMatchObject({
    member: renamedBuilder,
    handoffFrom: lead,
    pending: [],
  });
  expect(ports.start.mock.calls[1]![0].content).toContain(request);
  expect(ports.start.mock.calls[1]![0].content).toContain(
    'Handoff from "Lead":\nWrite triage.csv with four sorted rows.',
  );

  complete(
    "run-2",
    "Created four sorted rows.\nHandoff: @Quality Check Run node verify.cjs.",
  );
  await vi.waitFor(() => expect(ports.start).toHaveBeenCalledTimes(3));
  expect(ports.start.mock.calls[2]![0].content).toContain(
    'Handoff from "Build owner":\nRun node verify.cjs.',
  );
  complete(
    "run-3",
    "TRIAGE_OK four rows; exit code 0.\nHandoff: @Lead Report the verifier output.",
  );
  await vi.waitFor(() => expect(ports.start).toHaveBeenCalledTimes(4));
  expect(ports.start.mock.calls[3]![0].content).toContain(
    `Original group request (background only):\n${JSON.stringify(request)}\nCurrent assignment:\nHandoff from "Quality Check":\nReport the verifier output.`,
  );
  expect(ports.start.mock.calls[3]![0].content).not.toContain(
    "Latest user message:",
  );
  complete("run-4", "Delivered triage.csv. TRIAGE_OK four rows, exit code 0.");
  await vi.waitFor(async () =>
    expect((await service.get(group.id)).active).toBeUndefined(),
  );

  expect(ports.start.mock.calls.map(([input]) => input.executor?.id)).toEqual([
    lead.id,
    builder.id,
    checker.id,
    lead.id,
  ]);
  expect(
    new Set(ports.start.mock.calls.map(([input]) => input.idempotencyKey)).size,
  ).toBe(4);
  const messages = (await service.get(group.id)).messages;
  expect(
    messages.map((message) => [message.member?.id, message.handoffFrom?.id]),
  ).toEqual([
    [undefined, undefined],
    [lead.id, undefined],
    [builder.id, lead.id],
    [checker.id, builder.id],
    [lead.id, checker.id],
  ]);
});

it("deduplicates a handoff to an already queued member and caps repeated handoffs per member", async () => {
  const { service, group, ports, complete } = await fixture();
  await service.send({ id: group.id, content: "@everyone work", selection });
  const outputs = [
    "Handoff: @Quality Check Inspect the CSV.\nHandoff: @Quality Check Ignore duplicate.",
    "Handoff: @Builder Fix the finding.",
    "Handoff: @Quality Check Verify the correction.",
    "Handoff: @Builder Do it again.",
  ];
  for (const [index, output] of outputs.entries()) {
    await vi.waitFor(() =>
      expect(ports.start).toHaveBeenCalledTimes(index + 1),
    );
    if (index === 1) {
      expect(ports.start.mock.calls[index]![0].content).toContain(
        'Handoff from "Builder":\nInspect the CSV.',
      );
    }
    complete(`run-${index + 1}`, output);
  }
  await vi.waitFor(async () =>
    expect((await service.get(group.id)).active).toBeUndefined(),
  );
  expect(ports.start.mock.calls.map(([input]) => input.executor?.id)).toEqual([
    builder.id,
    checker.id,
    builder.id,
    checker.id,
  ]);
});

it("limits a six-member round to eight additional automatic assignments", async () => {
  const { service, catalog, group, ports, complete } = await fixture();
  const staff = [
    builder,
    checker,
    outsider,
    { id: "delta", name: "Delta" },
    { id: "echo", name: "Echo" },
    { id: "fox", name: "Fox" },
  ];
  catalog.push(...staff.slice(3));
  await service.update(group.id, {
    name: group.name,
    memberIds: staff.map((member) => member.id),
  });
  await service.send({ id: group.id, content: "Start the round", selection });
  const outputs = [
    staff
      .slice(1)
      .map((member) => `Handoff: @${member.name} Pick up the next step.`)
      .join("\n"),
    "Handoff: @Builder Check the file again.",
    "Handoff: @Quality Check Check the file again.",
    "Handoff: @Outsider Check the file again.",
    "Handoff: @Delta The automatic round is exhausted by now.",
    "Done",
    "Done",
    "Done",
    "Done",
  ];
  for (const [index, output] of outputs.entries()) {
    await vi.waitFor(() =>
      expect(ports.start).toHaveBeenCalledTimes(index + 1),
    );
    complete(`run-${index + 1}`, output);
  }
  await vi.waitFor(async () =>
    expect((await service.get(group.id)).active).toBeUndefined(),
  );
  expect(ports.start.mock.calls.map(([input]) => input.executor?.id)).toEqual(
    [...staff, ...staff.slice(0, 3)].map((member) => member.id),
  );
}, 10_000);

it("retries a failed handoff after restart with its original source and selection, without repeating or waking any other member", async () => {
  const { service, group, ports, run, complete, open } = await fixture();
  await service.update(group.id, {
    name: group.name,
    memberIds: [builder.id, checker.id, outsider.id],
  });
  const userRequest = "Original request: write and verify triage.csv.";
  await service.send({
    id: group.id,
    content: userRequest,
    memberIds: [builder.id, checker.id, outsider.id],
    selection,
  });
  await vi.waitFor(() => expect(ports.start).toHaveBeenCalledTimes(1));
  const handoff = "Run node verify.cjs before reporting.";
  complete("run-1", `CSV saved.\nHandoff: @Quality Check ${handoff}`);
  await vi.waitFor(() => expect(ports.start).toHaveBeenCalledTimes(2));
  run("run-2").snapshot = {
    runId: "run-2",
    status: "failed",
    text: "Unverified verifier output",
  };
  await vi.waitFor(async () =>
    expect((await service.get(group.id)).active).toBeUndefined(),
  );
  await service.dispose();
  const restarted = await open();
  const failed = (await restarted.get(group.id)).messages.at(-1)!;
  expect(failed).toMatchObject({
    member: checker,
    status: "failed",
    handoffFrom: builder,
    retryable: true,
  });
  expect(failed).not.toHaveProperty("retry");

  const unrelated = "Unrelated later request";
  await restarted.send({
    id: group.id,
    content: unrelated,
    memberIds: [outsider.id],
    selection: { ...selection, modelId: "another-model" },
  });
  await vi.waitFor(() => expect(ports.start).toHaveBeenCalledTimes(3));
  complete("run-3", "Unrelated answer");
  await vi.waitFor(async () =>
    expect((await restarted.get(group.id)).active).toBeUndefined(),
  );

  const retry = await restarted.retry(group.id, failed.id);
  expect(retry.active).toMatchObject({
    member: checker,
    pending: [],
    handoffFrom: builder,
    retrying: true,
  });
  expect(retry.messages).toHaveLength(5);
  await expect(restarted.retry(group.id, failed.id)).rejects.toThrow(
    "stop it first",
  );
  await vi.waitFor(() => expect(ports.start).toHaveBeenCalledTimes(4));
  const retryRun = ports.start.mock.calls[3]![0];
  expect(retryRun.executor?.id).toBe(checker.id);
  expect(retryRun.selection).toEqual(selection);
  expect(retryRun.idempotencyKey).not.toBe(
    ports.start.mock.calls[1]![0].idempotencyKey,
  );
  expect(retryRun.content).toContain(userRequest);
  expect(retryRun.content).toContain(`Handoff from "Builder":\n${handoff}`);
  expect(retryRun.content).not.toContain(unrelated);
  expect(retryRun.content).not.toContain("Unverified verifier output");
  complete(
    "run-4",
    "Verified four rows.\nHandoff: @Builder Do not wake on retry.",
  );
  await vi.waitFor(async () =>
    expect((await restarted.get(group.id)).active).toBeUndefined(),
  );
  const verified = (await restarted.get(group.id)).messages;
  expect(
    verified
      .filter((message) => !message.member)
      .map((message) => message.content),
  ).toEqual([userRequest, unrelated]);
  expect(verified.find((message) => message.id === failed.id)).toMatchObject({
    status: "failed",
  });
  expect(
    verified.find((message) => message.id === failed.id)?.retryable,
  ).toBeUndefined();
  expect(verified.at(-1)).toMatchObject({
    member: checker,
    handoffFrom: builder,
  });
  await expect(restarted.retry(group.id, failed.id)).rejects.toThrow(
    "cannot be retried",
  );
  expect(ports.start.mock.calls.map(([input]) => input.executor?.id)).toEqual([
    builder.id,
    checker.id,
    outsider.id,
    checker.id,
  ]);
}, 10_000);

it("lets the user retry an interrupted member and keeps an explicit stop ineligible for retry", async () => {
  const { service, group, ports, run } = await fixture();
  await service.send({ id: group.id, content: "@everyone work", selection });
  await vi.waitFor(() => expect(ports.start).toHaveBeenCalledTimes(1));
  run("run-1").snapshot = { runId: "run-1", status: "interrupted", text: "" };
  await vi.waitFor(async () =>
    expect((await service.get(group.id)).active).toBeUndefined(),
  );
  const interrupted = (await service.get(group.id)).messages.at(-1)!;
  expect(interrupted).toMatchObject({ status: "interrupted", retryable: true });
  await service.retry(group.id, interrupted.id);
  await vi.waitFor(() =>
    expect(ports.snapshot).toHaveBeenCalledWith("session-2", "run-2"),
  );
  const stopped = (await service.stop(group.id)).messages.at(-1)!;
  expect(stopped).toMatchObject({ status: "cancelled" });
  expect(stopped.retryable).toBeUndefined();
  expect(ports.start.mock.calls.map(([input]) => input.executor?.id)).toEqual([
    builder.id,
    builder.id,
  ]);
});
