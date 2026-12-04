import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, isAbsolute, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it, vi } from "vitest";
import { OctopMemoryWorker } from "../src/octop-memory-worker";

const roots: string[] = [];
const workers: OctopMemoryWorker[] = [];
afterEach(async () => {
  const retiring = workers.splice(0);
  for (const worker of retiring) worker.close();
  await Promise.all(retiring.map((worker) => worker.waitForClose()));
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) {
    const inside = relative(resolve(tmpdir()), resolve(root));
    if (!inside || inside.startsWith("..") || isAbsolute(inside))
      throw new Error("Unexpected resource test directory");
    await rm(root, {
      force: true,
      recursive: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
});

it("copies the ordinary plugin resource tree and runs its Python/SQLite/engine without system Python", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-assistant-resource-"));
  roots.push(root);
  const resources = join(
    root,
    "installed-plugin",
    ...Array(6).fill("nested-npm-package-resource"),
    "runtime",
  );
  const prepared = await promisify(execFile)(
    process.execPath,
    [resolve("tools/prepare-runtime.mjs"), resources],
    { windowsHide: true },
  );
  expect(JSON.parse(prepared.stdout)).toMatchObject({
    version: "3.13.18",
    engine: "1.0.2",
  });
  const lock = JSON.parse(
    await readFile(join(resources, "runtime-lock.json"), "utf8"),
  );
  const target = lock.python.targets[`${process.platform}-${process.arch}`];
  expect(
    await readFile(join(resources, "python/python/python313.zip")).then(
      (bytes) => bytes.subarray(0, 2).toString(),
    ),
  ).toBe("PK");
  expect(await readFile(join(resources, "vendor/LICENSE"), "utf8")).toContain(
    "Permission is hereby granted",
  );
  expect(
    await readFile(join(resources, "python/python/LICENSE.txt"), "utf8"),
  ).toContain("PYTHON SOFTWARE FOUNDATION LICENSE");
  expect(
    await readFile(join(resources, "THIRD_PARTY_NOTICES"), "utf8"),
  ).toContain("bundled plugin package");
  vi.stubEnv("PATH", "");
  vi.stubEnv("PYTHONHOME", join(root, "missing-python"));
  vi.stubEnv("PYTHONPATH", join(root, "missing-modules"));
  if (process.platform === "win32")
    expect(join(resources, "python", target.executable).length).toBeGreaterThan(
      260,
    );
  const worker = new OctopMemoryWorker(
    join(resources, "python", target.executable),
    join(resources, "worker.py"),
    join(root, "data", "memory.sqlite"),
    "resource_test",
    join(root, "workspace"),
    async () => '{"candidates":[]}',
  );
  workers.push(worker);
  expect(await worker.request("handshake")).toMatchObject({
    engine: "octop-memory",
    version: "1.0.2",
    python: "3.13.18",
  });
}, 30000);
