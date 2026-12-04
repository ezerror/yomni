import { mkdtemp } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { AgentRuntimeDependencies } from "@yomni/contracts";
import { NativePiRuntime } from "../src/native-runtime";
import { PiPackageStore } from "../src/package-store";

export const externalPi = resolve("../../node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");

export async function nativeRuntime(dependencies: AgentRuntimeDependencies) {
  const storage = await mkdtemp("D:/pals/pal-test-temp/pi-runtime-");
  const assets = resolve("assets");
  return new NativePiRuntime(dependencies, {
    storage,
    assets,
    packages: new PiPackageStore(
      join(storage, "native"),
      async () => externalPi,
    ),
    approve: async () => false,
    interaction: async () => undefined,
  });
}
