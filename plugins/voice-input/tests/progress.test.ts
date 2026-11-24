import declaration from "../yomni-manifest.json";
import { expect, it, vi } from "vitest";
import { activate } from "../src/index";
import { SpeechBackend, type InstallProgress } from "../src/backend";

it("publishes preparation progress, retains a bounded error, and clears it on retry", async () => {
  let report: ((progress: InstallProgress) => void) | undefined;
  let fail: ((error: Error) => void) | undefined;
  let task: Promise<void> | undefined;
  const install = vi
    .spyOn(SpeechBackend.prototype, "install")
    .mockImplementation(async (_python, _signal, _source, update) => {
      report = update;
      await new Promise<void>((_resolve, reject) => {
        fail = reject;
      });
    });
  const ready = vi
    .spyOn(SpeechBackend.prototype, "ready")
    .mockResolvedValue(false);
  const signal = new AbortController().signal;
  const invalidateUi = vi.fn();
  const updateTask = vi.fn();
  let contributions: Awaited<ReturnType<typeof activate>>;
  const host = {
    pluginId: "yomni.voice-input",
    grantedPermissions: new Set(declaration.permissions),
    storagePath: "unused",
    signal,
    invalidateUi,
    config: { read: async () => ({ values: {} }) },
    command: (context: any) => ({
      execute: (id: string, input: unknown) =>
        contributions!.commands!.find((command) => command.id === id)!.run!(
          input,
          { context, request: { id, locale: "zh-CN" } } as any,
        ),
    }),
    public: (context: any) => ({
      tasks: {
        submit: async (spec: any) => {
          task = Promise.resolve(
            contributions!.commands!.find(
              (command) => command.id === spec.command,
            )!.run!(spec.input, {
              context,
              request: { id: spec.command, locale: "zh-CN" },
              task: { signal, update: updateTask },
            } as any),
          );
          return { result: () => task };
        },
      },
    }),
  } as unknown as Parameters<typeof activate>[0];
  try {
    contributions = await activate(host);
    const ui = contributions!.renderers![0]!;
    const context = { projectId: "p", sessionId: "", runId: "ui", signal };
    const request = {
      projectId: "p",
      sessionId: "",
      id: ui.id,
      locale: "zh-CN",
    };
    await contributions!
      .commands!.find((command) => command.id === "yomni.voice-input.install")!
      .run({}, { context, request } as any);
    report!({
      stage: "download",
      file: "model.int8.onnx",
      completed: 42,
      total: 100,
    });
    expect(updateTask).toHaveBeenLastCalledWith({
      completed: 42,
      total: 100,
      unit: "bytes",
      message: "下载模型 · model.int8.onnx",
    });
    expect(await ui.render(request, context)).toMatchObject({
      live: true,
      audioInput: {
        preparing: true,
        progress: { label: "下载语音模型", completed: 42, total: 100 },
      },
    });
    fail!(new Error("fetch failed", { cause: { code: "ETIMEDOUT" } }));
    await task!.catch(() => {});
    await Promise.resolve();
    await Promise.resolve();
    expect(await ui.render(request, context)).toMatchObject({
      live: false,
      audioInput: { preparing: false, error: "fetch failed (ETIMEDOUT)" },
    });
    install.mockImplementation(async () => {
      ready.mockResolvedValue(true);
    });
    await contributions!
      .commands!.find((command) => command.id === "yomni.voice-input.install")!
      .run({}, { context, request } as any);
    await task!.catch(() => {});
    await Promise.resolve();
    await Promise.resolve();
    expect(await ui.render(request, context)).toMatchObject({
      audioInput: { ready: true, preparing: false, error: "" },
    });
    expect(invalidateUi).toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
  }
});
