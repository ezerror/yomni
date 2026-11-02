import { expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PluginRuntime } from "../../../packages/plugin-host/src/runtime";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";
import type { ToolContext } from "@anypal/contracts/agent";

it("activates migrated pets and voice with real declarations and command dispatch", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-runtime-plugins-"));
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
      new Set(["pal.content", "pal.pets", "pal.voice-input"]),
    );
    expect(
      runtime
        .list()
        .filter((entry) =>
          ["pal.pets", "pal.voice-input"].includes(entry.manifest.id),
        )
        .map((entry) => ({
          id: entry.manifest.id,
          state: entry.state,
          error: entry.error,
        })),
    ).toEqual([
      { id: "pal.pets", state: "active", error: undefined },
      { id: "pal.voice-input", state: "active", error: undefined },
    ]);
    expect(runtime.commands.list("p").map((command) => command.id)).toEqual([
      "pal.pets.show",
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
        "pal.pets",
        "pal.pets.snapshot",
        {},
        context,
        { id: "settings", locale: "zh-CN", sessionId: "s" },
        ["pal.pets.snapshot"],
      ),
    ).toMatchObject({
      pets: [{ name: "小橘", version: 3, builtin: true }],
      error: undefined,
    });
    await expect(
      runtime.commands.executeBound(
        "pal.voice-input",
        "pal.voice-input.transcribe",
        { locale: "zh-CN", query: "你好 世界", audioTask: "polish" },
        context,
        { id: "microphone", locale: "zh-CN", sessionId: "s" },
        ["pal.voice-input.transcribe"],
      ),
    ).resolves.toEqual([{ type: "insertText", text: "你好世界" }]);
    await runtime.reconcile(new Set());
    expect(runtime.commands.list("p")).toEqual([]);
  } finally {
    await runtime.reconcile(new Set());
    await rm(root, { recursive: true, force: true });
  }
});
