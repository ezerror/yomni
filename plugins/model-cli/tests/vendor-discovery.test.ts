import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { findCli } from "../src/discovery";
import { indexToolchain } from "../src/transport/toolchain-dirs";
import { resolveLaunchCandidates } from "../src/transport/launch";

let home: string;
vi.mock("node:os", async importOriginal => ({
  ...await importOriginal<typeof import("node:os")>(),
  homedir: () => home,
}));
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), "cli dirs ")); });
afterEach(async () => rm(home, { force: true, recursive: true, maxRetries: 3 }));

async function binary(directory: string, name: string) {
  await mkdir(directory, { recursive: true });
  const file = join(directory, name + (process.platform === "win32" ? ".exe" : ""));
  await writeFile(file, "fixture");
  return file;
}

it.runIf(process.platform === "win32").each([
  ["kiro-cli", "Kiro-Cli"], ["qwen", "qwen-code/bin"], ["agy", "agy/bin"], ["devin", "devin/cli/bin"],
])("discovers %s in installer locations without overriding PATH or another vendor", async (name, folder) => {
  const redirected = join(home, "local data");
  const preferred = await binary(join(redirected, folder), name!);
  const fallback = await binary(join(home, "AppData/Local", folder), name!);
  const explicit = await binary(join(home, "selected"), name!);
  const env = { LocalAppData: " " + redirected + " " };
  expect(resolveLaunchCandidates(name!, env)).toEqual([preferred, fallback]);
  expect(findCli("custom-acp", name!, env).executable).toBe(preferred);
  expect(resolveLaunchCandidates(name!, { ...env, PATH: join(home, "selected") })[0]).toBe(explicit);
  expect(resolveLaunchCandidates(explicit, env)).toEqual([explicit]);
  expect(resolveLaunchCandidates(name!, { LOCALAPPDATA: "relative" })).toEqual([fallback]);
  await binary(join(redirected, folder), "other");
  expect(resolveLaunchCandidates("other", env)).toEqual([]);
});

it("discovers a private Grok executable without searching its directory for unrelated commands", async () => {
  const env = { GROK_HOME: join(home, "private grok") };
  const file = await binary(join(env.GROK_HOME, "bin"), "grok");
  await binary(join(env.GROK_HOME, "bin"), "other");
  expect(findCli("grok", "grok", env).executable).toBe(file);
  expect(resolveLaunchCandidates("other", env)).toEqual([]);
});

it.each([["kilo", ".kilo"], ["mimo", ".mimocode"], ["kimi", ".kimi-code"]])(
  "discovers %s in the user's native bin directory", async (name, folder) => {
    const file = await binary(join(home, folder!, "bin"), name!);
    expect(findCli(name!, name!, {}).executable).toBe(file);
  });

it("indexes the catalog without changing candidate precedence or bypassing live file checks", async () => {
  const first = join(home, "first");
  const second = join(home, "second");
  const env = { PATH: [first, second].join(delimiter) };
  const a = await binary(first, "example");
  const b = await binary(second, "example");
  const index = await indexToolchain(env);
  expect(findCli("custom-acp", "example", env, index).executable).toBe(a);
  expect(findCli("custom-acp", b, env, index).executable).toBe(b);
  await rm(a);
  expect(findCli("custom-acp", "example", env, index).executable).toBe(b);
  const installed = await binary(first, "newly-installed");
  expect(findCli("custom-acp", "newly-installed", env, index).executable).toBeUndefined();
  expect(findCli("custom-acp", "newly-installed", env).executable).toBe(installed);
  expect(findCli("custom-acp", "newly-installed", env, await indexToolchain(env)).executable).toBe(installed);
});
