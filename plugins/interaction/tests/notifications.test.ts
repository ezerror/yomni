import { afterEach, expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, isAbsolute } from "node:path";
import { PluginRuntime } from "@yomni/plugin-host";
import {
  NOTIFICATIONS_PENDING,
  NOTIFICATIONS_QUERY,
} from "@yomni/contracts/notifications-entry";
import { NotificationsClient } from "@yomni/plugin-sdk/notifications";
import { builtSource } from "../../../tools/test-fixtures/run-owner";
import { Questions } from "../src/questions";
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "yomni-question-notification-"));
  const enabled = new Set(["yomni.notifications", "example.questions"]);
  const runtime = new PluginRuntime(
    [],
    (id) => enabled.has(id),
    async (id) => join(root, id),
  );
  cleanup.push(async () => {
    await runtime.close();
    const path = relative(tmpdir(), root);
    if (!path || path.startsWith("..") || isAbsolute(path))
      throw Error("Unexpected fixture directory");
    await rm(root, { recursive: true, force: true });
  });
  runtime.add(await builtSource("notifications"));
  let questions!: Questions;
  runtime.add({
    manifest: {
      id: "example.questions",
      name: "Questions",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.notifications.show", "yomni.notifications.read"],
      declarations: {},
      consumes: {
        notificationPending: { ...NOTIFICATIONS_PENDING, autoBind: true },
        query: { ...NOTIFICATIONS_QUERY, autoBind: true },
      },
    },
    load: async () => ({
      activate: async (host) => {
        questions = new Questions(host);
        return {};
      },
    }),
  });
  await runtime.reconcile(enabled);
  expect(
    runtime
      .list()
      .filter((row) => row.state !== "active")
      .map((row) => row.error),
  ).toEqual([]);
  const client = new NotificationsClient({
    query: runtime.serviceHandle("example.questions", "query")!,
  });
  const controller = new AbortController();
  const context = {
    projectId: "project",
    sessionId: "00000000-0000-4000-8000-000000000001",
    runId: "run",
    toolCallId: "call",
    signal: controller.signal,
  };
  return { questions, client, controller, context, enabled, runtime };
}
test("a real answer settles its ordinary pending notification without a notification approval", async () => {
  const f = await fixture();
  const answer = f.questions.ask(
    { questions: [{ title: "Choose", options: ["One"] }] },
    f.context,
  );
  await expect
    .poll(async () => (await f.client.snapshot()).items[0]?.pending)
    .toBe(true);
  f.questions.respond(
    "call",
    JSON.stringify({
      answers: {
        "q-0": { questionId: "q-0", selectedIds: ["o-0"], otherText: "" },
      },
    }),
    f.context,
  );
  await expect(answer).resolves.toMatchObject({
    answered: true,
    answers: ["One"],
  });
  await expect
    .poll(async () => (await f.client.snapshot()).items[0]?.pending)
    .toBe(false);
  expect((await f.client.snapshot()).items[0]).toMatchObject({
    source: "example.questions",
    projectId: "project",
    target: { type: "conversation", sessionId: f.context.sessionId },
  });
});
test("notification only navigates; explicit chat cancellation settles the question", async () => {
  const f = await fixture();
  const answer = f.questions.ask(
    {
      questions: [
        { title: "Choose", options: ["One", "Two"], multiSelect: true },
      ],
    },
    f.context,
  );
  await expect
    .poll(async () => (await f.client.snapshot()).items.length)
    .toBe(1);
  expect((await f.client.snapshot()).items[0]).not.toHaveProperty(
    "interaction",
  );
  f.questions.respond("call", undefined, f.context, true);
  await expect(answer).resolves.toMatchObject({
    cancelled: true,
    answered: false,
  });
  await expect
    .poll(async () => (await f.client.snapshot()).items[0]?.pending)
    .toBe(false);
});
test("run cancellation releases pending notification while the question source remains enabled", async () => {
  const f = await fixture();
  const answer = f.questions.ask(
    { questions: [{ title: "Choose" }] },
    f.context,
  );
  await expect
    .poll(async () => (await f.client.snapshot()).items[0]?.pending)
    .toBe(true);
  f.controller.abort();
  await expect(answer).resolves.toMatchObject({
    cancelled: true,
    answered: false,
  });
  await expect
    .poll(async () => (await f.client.snapshot()).items[0]?.pending)
    .toBe(false);
  expect(f.runtime.available("example.questions")).toBe(true);
});
