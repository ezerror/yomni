import { it, expect, vi } from "vitest";
import {
  mkdtemp,
  readFile,
  writeFile,
  readdir,
  rename,
  rm,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { writeJson } from "../apps/desktop/src/main/infrastructure/atomic-json";
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, rename: vi.fn(actual.rename) };
});
it("retries transient Windows replacement conflicts without deleting the old file", async () => {
  const root = await mkdtemp(join(tmpdir(), "df-json-retry-"));
  try {
    const path = join(root, "state.json");
    await writeFile(path, '{"old":true}');
    vi.mocked(rename).mockRejectedValueOnce(
      Object.assign(new Error("busy"), { code: "EPERM" }),
    );
    if (process.platform === "win32") {
      await writeJson(path, { next: true });
      expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ next: true });
    } else {
      await expect(writeJson(path, { next: true })).rejects.toThrow("busy");
      expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ old: true });
    }
    expect(await readdir(root)).toEqual(["state.json"]);
  } finally {
    vi.mocked(rename).mockReset();
    const actual =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    vi.mocked(rename).mockImplementation(actual.rename);
    await rm(root, { recursive: true, force: true });
  }
});
it("permanent replacement failure preserves the original and cleans its own temporary file", async () => {
  const root = await mkdtemp(join(tmpdir(), "df-json-fail-"));
  try {
    const path = join(root, "state.json");
    await writeFile(path, '{"old":true}');
    vi.mocked(rename).mockRejectedValue(
      Object.assign(new Error("denied"), { code: "EACCES" }),
    );
    await expect(writeJson(path, { next: true })).rejects.toThrow("denied");
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ old: true });
    expect(await readdir(root)).toEqual(["state.json"]);
  } finally {
    vi.mocked(rename).mockReset();
    const actual =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    vi.mocked(rename).mockImplementation(actual.rename);
    await rm(root, { recursive: true, force: true });
  }
});
