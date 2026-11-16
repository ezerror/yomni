import { it, expect, vi } from "vitest";
import { mkdtemp, writeFile, readdir, rm } from "node:fs/promises";
import { readFile, rename } from "@yomni/plugin-sdk/workspace-fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { writeJson } from "../src/main/infrastructure/atomic-json";
import { setLayerEnabled } from "../src/main/plugins/composition-store";
vi.mock("@yomni/plugin-sdk/workspace-fs", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@yomni/plugin-sdk/workspace-fs")>();
  return {
    ...actual,
    readFile: vi.fn(actual.readFile),
    rename: vi.fn(actual.rename),
  };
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
it.runIf(process.platform === "win32")(
  "survives replacement contention longer than the old retry window",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "yomni-json-long-retry-"));
    const actual =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    const path = join(root, "draft.json");
    let attempts = 0;
    vi.mocked(rename).mockImplementation(async (from, to) => {
      attempts++;
      if (attempts <= 7)
        throw Object.assign(new Error("busy"), {
          code: "EPERM",
          syscall: "rename",
        });
      return actual.rename(from, to);
    });
    try {
      await writeFile(path, '{"old":true}');
      await writeJson(path, { next: true });
      expect(attempts).toBe(8);
      expect(JSON.parse(await actual.readFile(path, "utf8"))).toEqual({
        next: true,
      });
      expect(await readdir(root)).toEqual(["draft.json"]);
    } finally {
      vi.mocked(rename).mockReset().mockImplementation(actual.rename);
      await rm(root, { recursive: true, force: true });
    }
  },
);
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
it("preserves the previous composition layer when replacement fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-layer-fail-"));
  try {
    const path = join(root, "config.yml");
    const original =
      "# user comment\nversion: 1\nprofiles:\n  default:\n    plugins:\n      example.plugin:\n        enabled: true\n";
    await writeFile(path, original);
    vi.mocked(rename).mockRejectedValue(
      Object.assign(new Error("denied"), { code: "EACCES" }),
    );
    await expect(
      setLayerEnabled(path, "default", "example.plugin", false),
    ).rejects.toThrow("denied");
    expect(await readFile(path, "utf8")).toBe(original);
    expect(await readdir(root)).toEqual(["config.yml"]);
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
it("does not overwrite an existing composition layer when reading it fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-layer-read-fail-"));
  try {
    const path = join(root, "config.yml");
    const original = "# keep this user configuration\nversion: 1\n";
    await writeFile(path, original);
    vi.mocked(readFile).mockRejectedValueOnce(
      Object.assign(new Error("read denied"), { code: "EACCES" }),
    );
    await expect(
      setLayerEnabled(path, "default", "example.plugin", false),
    ).rejects.toThrow("read denied");
    expect(await readFile(path, "utf8")).toBe(original);
    expect(await readdir(root)).toEqual(["config.yml"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("does not rewrite a malformed composition layer", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-layer-parse-fail-"));
  try {
    const path = join(root, "config.yml");
    const original = "# keep this user configuration\nprofiles: [\n";
    await writeFile(path, original);
    await expect(
      setLayerEnabled(path, "default", "example.plugin", false),
    ).rejects.toThrow("Invalid composition layer");
    expect(await readFile(path, "utf8")).toBe(original);
    expect(await readdir(root)).toEqual(["config.yml"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("can remove the same plugin override repeatedly without leaving a scalar", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-layer-remove-repeat-"));
  try {
    const path = join(root, "config.yml");
    await setLayerEnabled(path, "default", "example.plugin", true);
    await setLayerEnabled(path, "default", "example.plugin", null);
    await setLayerEnabled(path, "default", "example.plugin", null);
    expect(await readFile(path, "utf8")).not.toContain("example.plugin");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
