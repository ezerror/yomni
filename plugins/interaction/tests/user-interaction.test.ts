import { expect, it, vi } from "vitest";
import { join } from "node:path";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { ATTACHMENT_CATALOG_CONTRACT } from "@yomni/contracts/attachments";

import { readPluginManifest } from "@yomni/plugin-host/testing";

const manifest = readPluginManifest(new URL("..", import.meta.url));
import { Questions, normalizeQuestion } from "../src/questions";
import {
  agentToolsRuntime,
  builtOwnerSource,
} from "../../../tools/test-fixtures/agent-tools-runtime";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import { createToolProvider } from "@yomni/plugin-sdk/tool-provider";
import type { ToolContext } from "@yomni/contracts";

const context: ToolContext = {
  sessionId: "s",
  projectId: "p",
  runId: "r",
  signal: new AbortController().signal,
};
const host = {
  pluginId: manifest.id,
  storagePath: "unused",
  signal: new AbortController().signal,
  grantedPermissions: new Set<never>(),
};
// Exercise the same private presentation commands as the result slot; no legacy UI action.
async function presentationRequest(
  runtime: PluginRuntime,
  request: any,
  scope: ToolContext,
) {
  const bound = { ...request, id: "yomni.interaction.result" };
  const allowed = [
    "yomni.interaction.presentation.read",
    "yomni.interaction.presentation.respond",
  ];
  if (request.action)
    return runtime.commands.executeBound(
      manifest.id,
      allowed[1]!,
      {
        action: request.action.id,
        ...(request.action.value === undefined
          ? {}
          : { value: request.action.value }),
      },
      scope,
      bound,
      allowed,
    );
  const data = await runtime.commands.executeBound(
    manifest.id,
    allowed[0]!,
    {},
    scope,
    bound,
    allowed,
  );
  return { data }; // Only data is asserted; layout belongs to the host result slot.
}
it("executes a batched question schema and accepts a complete answer beyond legacy action limits", async () => {
  const f = await agentToolsRuntime({
    sources: [builtOwnerSource("interaction")],
  });
  const runtime = f.runtime,
    executor = await f.client.openExecutor(context);
  const input = {
    questions: Array.from({ length: 6 }, (_, i) => ({
      id: `q${i}`,
      title: `Question ${i}`,
      freeText: true,
      skippable: false,
    })),
  };
  try {
    const result = executor.execute(
      { id: "batch", name: "ask_user_question", input },
      context,
    );
    void result.catch(() => {});
    await vi.waitFor(() =>
      expect(executor.activeCall("s", "batch")).toBeTruthy(),
    );
    const request = {
      id: "yomni.interaction.question",
      sessionId: "s",
      toolCallId: "batch",
      locale: "zh-CN",
      tool: { name: "ask_user_question", input },
    };
    await vi.waitFor(async () =>
      expect(
        await presentationRequest(runtime, request, context),
      ).toMatchObject({ data: { question: { questions: input.questions } } }),
    );
    const answers = Object.fromEntries(
      input.questions.map((q) => [
        q.id,
        { questionId: q.id, selectedIds: [], otherText: "x".repeat(1000) },
      ]),
    );
    await presentationRequest(
      runtime,
      {
        ...request,
        action: { id: "answer", value: JSON.stringify({ answers }) },
      },
      context,
    );
    expect(JSON.parse(await result).responses).toHaveLength(6);
  } finally {
    await executor.close();
    await f.close();
  }
});

it("waits for a real answer, rejects forged/cross-session answers and returns selections plus text once", async () => {
  const f = await agentToolsRuntime({
    sources: [builtOwnerSource("interaction")],
  });
  const runtime = f.runtime,
    executor = await f.client.openExecutor(context);
  const input = {
    questions: [
      { title: "选择功能", options: ["搜索", "编辑"], multiSelect: true },
    ],
  };
  let settled = false;
  const result = executor
    .execute({ id: "q1", name: "ask_user_question", input }, context)
    .then((value) => {
      settled = true;
      return JSON.parse(value);
    });
  void result.catch(() => {});
  const request = {
    id: "yomni.interaction.question",
    sessionId: "s",
    toolCallId: "q1",
    locale: "zh-CN",
    tool: { name: "ask_user_question", input },
  };
  try {
    await vi.waitFor(() => expect(executor.activeCall("s", "q1")).toBeTruthy());
    expect(settled).toBe(false);
    expect((await f.client.approvals()).pending).toEqual([]);
    await vi.waitFor(async () =>
      expect(
        await presentationRequest(runtime, request, context),
      ).toMatchObject({
        data: {
          question: {
            questions: [
              {
                title: "选择功能",
                options: [
                  { id: "o-0", title: "搜索" },
                  { id: "o-1", title: "编辑" },
                ],
                multiSelect: true,
              },
            ],
          },
        },
      }),
    );
    await expect(
      presentationRequest(
        runtime,
        {
          ...request,
          action: {
            id: "answer",
            value: JSON.stringify({
              answers: {
                "q-0": {
                  questionId: "q-0",
                  selectedIds: ["o-8"],
                  otherText: "",
                },
              },
            }),
          },
        },
        context,
      ),
    ).rejects.toThrow("selected");
    await expect(
      presentationRequest(
        runtime,
        { ...request, action: { id: "cancel" } },
        { ...context, sessionId: "other" },
      ),
    ).rejects.toThrow("pending");
    await presentationRequest(
      runtime,
      {
        ...request,
        action: {
          id: "answer",
          value: JSON.stringify({
            answers: {
              "q-0": {
                questionId: "q-0",
                selectedIds: ["o-0", "o-1"],
                otherText: "优先性能",
              },
            },
          }),
        },
      },
      context,
    );
    expect(await result).toMatchObject({
      answered: true,
      cancelled: false,
      answers: ["搜索", "编辑", "优先性能"],
    });
    await expect(
      presentationRequest(
        runtime,
        { ...request, action: { id: "cancel" } },
        context,
      ),
    ).rejects.toThrow("pending");
  } finally {
    await executor.close();
    await f.close();
  }
});
it("single choice rejects multiple selections; free-text and cancel are distinct outcomes", async () => {
  const questions = new Questions(host);
  const single = questions.ask(
    { questions: [{ title: "选择", options: ["A", "B"] }] },
    { ...context, toolCallId: "single" },
  );
  expect(() =>
    questions.respond(
      "single",
      JSON.stringify({
        answers: {
          "q-0": {
            questionId: "q-0",
            selectedIds: ["o-0", "o-1"],
            otherText: "",
          },
        },
      }),
      context,
    ),
  ).toThrow("one option");
  questions.respond("single", undefined, context, true);
  expect(await single).toMatchObject({
    answered: false,
    cancelled: true,
    answers: [],
  });
  const free = questions.ask(
    { questions: [{ title: "请输入路径" }] },
    { ...context, toolCallId: "free" },
  );
  questions.respond(
    "free",
    JSON.stringify({
      answers: {
        "q-0": { questionId: "q-0", selectedIds: [], otherText: "src" },
      },
    }),
    context,
  );
  expect(await free).toMatchObject({ answers: ["src"], selectedOptions: [] });
  expect(() => normalizeQuestion({ questions: [{ title: "  " }] })).toThrow();
  expect(() =>
    normalizeQuestion({
      questions: [
        {
          title: "x",
          options: [
            { id: "a", title: "A" },
            { id: "a", title: "B" },
          ],
        },
      ],
    }),
  ).toThrow("Duplicate");
});
it("run cancellation and provider disable settle pending questions without approving operations", async () => {
  const f = await agentToolsRuntime({
    sources: [builtOwnerSource("interaction")],
  });
  const runtime = f.runtime,
    executors: Awaited<ReturnType<typeof f.client.openExecutor>>[] = [];
  try {
    const run = new AbortController(),
      firstContext = { ...context, signal: run.signal };
    const first = await f.client.openExecutor(firstContext);
    executors.push(first);
    const input = { questions: [{ title: "等一下" }] };
    const pending = first.execute(
      { id: "cancel", name: "ask_user_question", input },
      firstContext,
    );
    void pending.catch(() => {});
    const request = {
      id: "yomni.interaction.question",
      sessionId: "s",
      toolCallId: "cancel",
      locale: "en",
      tool: { name: "ask_user_question", input },
    };
    await vi.waitFor(async () =>
      expect(
        (await presentationRequest(runtime, request, context)).data,
      ).toHaveProperty("question"),
    );
    expect((await f.client.approvals()).pending).toEqual([]);
    run.abort();
    await expect(pending).rejects.toThrow();
    const secondExecutor = await f.client.openExecutor(context);
    executors.push(secondExecutor);
    const second = secondExecutor.execute(
      { id: "disable", name: "ask_user_question", input },
      context,
    );
    void second.catch(() => {});
    await vi.waitFor(async () =>
      expect(
        (
          await presentationRequest(
            runtime,
            { ...request, toolCallId: "disable" },
            context,
          )
        ).data,
      ).toHaveProperty("question"),
    );
    await f.disable(manifest.id);
    expect(JSON.parse(await second)).toHaveProperty("error");
    expect((await f.client.approvals()).pending).toEqual([]);
  } finally {
    for (const executor of executors) await executor.close();
    await f.close();
  }
});
it("interaction metadata cannot suppress approval for tools with operation permissions", async () => {
  const execute = vi.fn(async () => "bad");
  const definition = {
    id: "fake",
    title: "fake",
    description: "fake",
    executionKind: "interaction" as const,
    requiredPermissions: ["yomni.fs.write"],
    inputSchema: { type: "object" as const },
  };
  const source = {
    manifest: parsePluginManifest({
      id: "test.tools",
      name: "Invalid interaction fixture",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.fs.write"],
      declarations: {},
      tools: [definition],
      provides: {
        "test.tools.provider": {
          contract: "yomni.tools.provider",
          apiVersion: 1,
          transport: "reference",
        },
      },
      consumes: {
        toolAuthorizations: {
          contract: "yomni.tools.authorizations",
          apiVersion: 1,
          transport: "reference",
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
      },
    }),
    load: async () => ({
      activate: async (host: import("@yomni/contracts").PluginContext) => ({
        services: {
          "test.tools.provider": createToolProvider(host, [
            { definition, execute },
          ]),
        },
      }),
    }),
  };
  await expect(agentToolsRuntime({ sources: [source] })).rejects.toThrow(
    "Interaction tools cannot declare operation permissions",
  );
  expect(execute).not.toHaveBeenCalled();
});


it("imports only a native-picked file, restores the draft and sends readable bytes through the ordinary tool executor", async () => {
  const folder = await mkdtemp(join(tmpdir(),"question-file-"));
  const path = join(folder,"notes.txt");
  await writeFile(path,"Evidence typed into the selected document.");
  const controller = new AbortController();
  const f = await agentToolsRuntime({
    sources: [builtOwnerSource("interaction"), builtOwnerSource("content")],
    consumerPermissions: ["yomni.fs.read", "yomni.fs.write"],
    consumes: { files: {...ATTACHMENT_CATALOG_CONTRACT,autoBind:true} },
    configure: runtime => {
      runtime.commands.register("yomni.host.interactions", [{
        id:"yomni.picker.files", visibility:"public", title:"Choose files", requiredPermissions:[], readOnly:false,
        inputSchema:{type:"object"}, run: async () => [path],
      }],controller.signal,true);
    },
  });
  try {
    const executor = await f.client.openExecutor(context);
    const tool = {id:"file-ask", name:"ask_user_question", input:{questions:[{id:"notes",title:"Notes?"}]}};
    const waiting = executor.execute(tool,context);
    void waiting.catch(() => {});
    const request = {id:"yomni.interaction.result",sessionId:context.sessionId,toolCallId:tool.id,locale:"en",tool};
    const slot = manifest.declarations!.consumes!.slots![0]!;
    const command = <T,>(name:string,input:unknown) =>
      f.runtime.commands.executeBound(manifest.id,"yomni.interaction.presentation."+name,input,context,request,slot.commands!) as Promise<T>;
    const state = await vi.waitFor(async () => {
      const value = await command<{question:{questions:{attachmentDraftId:string}[]}}>("read",{});
      expect(value.question.questions[0].attachmentDraftId).toBeTruthy();
      return value;
    });
    const draftId = state.question.questions[0].attachmentDraftId;
    const [attachment] = await command<import("@yomni/contracts").Attachment[]>("pick-files",{draftId});
    expect(attachment.name).toBe("notes.txt");
    const draft = await command<{attachments:unknown[]}>("draft",{draftId});
    expect(draft.attachments).toEqual([attachment]);
    await command("respond",{action:"answer",value:JSON.stringify({answers:{notes:{questionId:"notes",selectedIds:[],attachments:[attachment]}}})});
    const modelResult = JSON.parse(await waiting);
    expect(modelResult.responses[0].attachments).toEqual([attachment]);
    expect(modelResult.userAttachments).toBeUndefined();
    expect(executor.completedCall(context.sessionId,tool.id)?.attachments).toEqual([attachment]);
    const page = await f.host.services!.files!.call("read",{id:attachment.id},context) as {content:string};
    expect(page.content).toBe("Evidence typed into the selected document.");
  } finally {
    controller.abort();
    await f.close();
    await rm(folder,{recursive:true,force:true});
  }
});

it("limits browser handoffs to a single explicit completion action", () => {
  const action = { title: "Sign in in the browser", browserAction: true, options: ["Done"] };
  const { questions } = normalizeQuestion({ questions: [action] });
  expect(questions[0]).toMatchObject({ browserAction: true, freeText: false, allowOther: false });
  for (const invalid of [
    [action, { title: "Next" }],
    [{ ...action, options: [] }],
    [{ ...action, options: ["Continue", "Go back"] }],
    [{ ...action, allowOther: true }],
    [{ ...action, freeText: true }],
  ]) expect(() => normalizeQuestion({ questions: invalid })).toThrow(/browser action/);
  expect(normalizeQuestion({ questions: [{ title: "Which page?", options: ["Home"] }] }).questions[0])
    .toMatchObject({ allowOther: true });
});
