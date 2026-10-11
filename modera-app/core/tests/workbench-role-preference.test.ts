import { expect, test, vi } from "vitest";
import {
  readWorkbenchRole,
  workbenchRoleKey,
  writeWorkbenchRole,
} from "../apps/desktop/src/renderer/src/features/chat/workbench-role";

test("role defaults are isolated by project, contribution and canvas and contain only an identity", () => {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  });
  try {
    const key = workbenchRoleKey("p", "canvas", "one");
    writeWorkbenchRole(key, "reviewer");
    expect(data.get(key)).toBe("reviewer");
    expect(readWorkbenchRole(key)).toBe("reviewer");
    for (const args of [
      ["q", "canvas", "one"],
      ["p", "other", "one"],
      ["p", "canvas", "two"],
    ])
      expect(
        readWorkbenchRole(workbenchRoleKey(args[0]!, args[1]!, args[2]!)),
      ).toBeUndefined();
    expect(workbenchRoleKey("a:b", "c", "d")).not.toBe(
      workbenchRoleKey("a", "b:c", "d"),
    );
    expect(() => writeWorkbenchRole(key, "invalid role")).toThrow();
    data.set(key, '{"tools":["write"]}');
    expect(readWorkbenchRole(key)).toBeUndefined();
    writeWorkbenchRole(key);
    expect(data.has(key)).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});
