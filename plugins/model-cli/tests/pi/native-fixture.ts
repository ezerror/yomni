import { mkdtemp } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import type { AgentRuntimeDependencies } from "@yomni/contracts";
import { NativePiRuntime } from "../../src/pi/native-runtime";
import { PiPackageStore } from "../../src/pi/package-store";

export const externalPi = resolve("../../node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");

export async function nativeRuntime(dependencies: AgentRuntimeDependencies) {
  const storage = await mkdtemp(join(tmpdir(), "yomni-pi-runtime-"));
  const assets = resolve("assets/pi");
  return new NativePiRuntime(dependencies, {
    storage,
    assets,
    packages: new PiPackageStore(
      join(storage, "native"),
      async () => externalPi,
      () => join(storage, "cli-home"),
    ),
    approve: async () => false,
    interaction: async () => undefined,
  });
}
