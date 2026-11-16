import declaration from "../yomni-manifest.json";
import { afterEach, expect, it, vi } from "vitest";
import type { TaskSubmit, ToolContext } from "@yomni/contracts";
import { activate } from "../src/index";
import { SpeechBackend } from "../src/backend";

afterEach(() => vi.restoreAllMocks());

it.each([
  { projectId: undefined, sessionId: "", scope: "plugin" },
  { projectId: "project", sessionId: "", scope: "project" },
  { projectId: "project", sessionId: "session", scope: "session" },
])("submits speech setup from $scope scope", async (binding) => {
  const controller = new AbortController();
  const context: ToolContext = {
    projectId: binding.projectId,
    sessionId: binding.sessionId,
    runId: "setup",
    signal: controller.signal,
  };
  let finish!: () => void;
  const result = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const submit = vi.fn(async (_input: TaskSubmit) => ({
    result: () => result,
  }));
  vi.spyOn(SpeechBackend.prototype, "ready").mockResolvedValue(false);
  const contributions = await activate({
    pluginId: "yomni.voice-input",
    grantedPermissions: new Set(declaration.permissions),
    storagePath: "unused",
    signal: controller.signal,
    config: { read: async () => ({ values: {} }) },
    public: () => ({ tasks: { submit } }),
  } as unknown as Parameters<typeof activate>[0]);
  const execute = (id: string) =>
    contributions!.commands!.find((command) => command.id === id)!.run!({}, {
      context,
      request: { id, locale: "en" },
    } as any);
  try {
    await execute("yomni.voice-input.install");
    expect(submit).toHaveBeenCalledExactlyOnceWith({
      title: "安装本地语音模型",
      command: "yomni.voice-input.install.run",
      input: {},
      scope: binding.scope,
      key: "speech-install",
      notify: "on-failure",
    });
    expect(await execute("yomni.voice-input.status")).toMatchObject({
      audioInput: { preparing: true, error: "" },
    });
    await execute("yomni.voice-input.install");
    expect(submit).toHaveBeenCalledTimes(1);
    finish();
    await vi.waitFor(async () => {
      expect(await execute("yomni.voice-input.status")).toMatchObject({
        audioInput: { preparing: false, error: "" },
      });
    });
  } finally {
    finish();
    controller.abort();
  }
});
