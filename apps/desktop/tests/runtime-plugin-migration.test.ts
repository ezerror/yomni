import { expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PluginRuntime } from "../../../packages/plugin-host/src/runtime";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";
import type { ToolContext } from "@yomni/contracts/agent";

it("activates migrated pets and voice with real declarations and command dispatch", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-runtime-plugins-"));
  const runtime: PluginRuntime = new PluginRuntime(
    [
      {
        context: (entry) => ({
          command: (context?: ToolContext) => {
            context ??= runtime.commands.currentContext();
            if (!context) throw new Error("No invoking operation");
            const current = context;
            return {
              execute: (id: string, input: unknown) =>
                runtime.commands.executeBound(
                  entry.source.manifest.id,
                  id,
                  input,
                  current,
                  {
                    id: entry.source.manifest.id,
                    locale: "zh-CN",
                    sessionId: "s",
                  },
                  [id],
                ),
            };
          },
        }),
      },
    ],
    () => true,
    async (id) => join(root, id),
  );
  try {
    for (const name of ["content", "pets", "voice-input"])
      runtime.add(await localPluginSource(resolve(`../../plugins/${name}`)));
    await runtime.reconcile(
      new Set(["yomni.content", "yomni.pets", "yomni.voice-input"]),
    );
    expect(
      runtime
        .list()
        .filter((entry) =>
          ["yomni.pets", "yomni.voice-input"].includes(entry.manifest.id),
        )
        .map((entry) => ({
          id: entry.manifest.id,
          state: entry.state,
          error: entry.error,
        })),
    ).toEqual([
      { id: "yomni.pets", state: "active", error: undefined },
      { id: "yomni.voice-input", state: "active", error: undefined },
    ]);
    expect(runtime.commands.list("p").map((command) => command.id)).toEqual([
      "yomni.pets.show",
    ]);
    const signal = new AbortController().signal;
    const context = {
      projectId: "p",
      sessionId: "s",
      runId: "fixture",
      signal,
    };
    expect(
      await runtime.commands.executeBound(
        "yomni.pets",
        "yomni.pets.snapshot",
        {},
        context,
        { id: "settings", locale: "zh-CN", sessionId: "s" },
        ["yomni.pets.snapshot"],
      ),
    ).toMatchObject({
      pets: expect.arrayContaining([
        expect.objectContaining({ name: "小橘", version: 3, builtin: true }),
        expect.objectContaining({
          name: "Yomni Bird",
          version: 3,
          builtin: true,
        }),
      ]),
      error: undefined,
    });
    await expect(
      runtime.commands.executeBound(
        "yomni.voice-input",
        "yomni.voice-input.transcribe",
        { locale: "zh-CN", query: "你好 世界", audioTask: "polish" },
        context,
        { id: "microphone", locale: "zh-CN", sessionId: "s" },
        ["yomni.voice-input.transcribe"],
      ),
    ).resolves.toEqual([{ type: "insertText", text: "你好世界" }]);
    await runtime.reconcile(new Set());
    expect(runtime.commands.list("p")).toEqual([]);
  } finally {
    await runtime.reconcile(new Set());
    await rm(root, { recursive: true, force: true });
  }
});
