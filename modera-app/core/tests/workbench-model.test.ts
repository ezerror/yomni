import { expect, test, vi } from "vitest";
import {
  readWorkbenchModel,
  workbenchModelKey,
  writeWorkbenchModel,
} from "../apps/desktop/src/renderer/src/features/chat/workbench-model";

test("workbench models are scoped to project, contribution and canvas and reset to inheritance", () => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  try {
    const key = workbenchModelKey("project", "plugin.view", "canvas"),
      selection = {
        profileId: "profile",
        model: "model",
        reasoningEffort: "high" as const,
        cliReasoning: "native",
      };
    expect(readWorkbenchModel(key)).toBeUndefined();
    writeWorkbenchModel(key, selection);
    expect(readWorkbenchModel(key)).toEqual(selection);
    for (const other of [
      workbenchModelKey("other", "plugin.view", "canvas"),
      workbenchModelKey("project", "other.view", "canvas"),
      workbenchModelKey("project", "plugin.view", "other"),
    ])
      expect(readWorkbenchModel(other)).toBeUndefined();
    expect(workbenchModelKey("a:b", "c", "d")).not.toBe(
      workbenchModelKey("a", "b:c", "d"),
    );
    writeWorkbenchModel(key);
    expect(readWorkbenchModel(key)).toBeUndefined();
    for (const value of [
      "{",
      JSON.stringify({ ...selection, roleId: "forged" }),
      JSON.stringify({ ...selection, reasoningEffort: "invalid" }),
      " ".repeat(2001),
    ]) {
      values.set(key, value);
      expect(readWorkbenchModel(key)).toBeUndefined();
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

test("unavailable storage does not silently pretend a model override was saved", () => {
  vi.stubGlobal("localStorage", {
    getItem: () => {
      throw new Error("Unavailable");
    },
    setItem: () => {
      throw new Error("Unavailable");
    },
  });
  try {
    expect(readWorkbenchModel("key")).toBeUndefined();
    expect(() =>
      writeWorkbenchModel("key", {
        profileId: "p",
        model: "m",
        reasoningEffort: "none",
      }),
    ).toThrow("Unavailable");
  } finally {
    vi.unstubAllGlobals();
  }
});
