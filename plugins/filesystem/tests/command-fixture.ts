import { activate } from "../src";
import { fileCommandTestHost } from "./test-host";
import type { PluginContext } from "@anypal/contracts";

export async function activateForTest(
  options: Partial<PluginContext> & {
    storagePath: string;
    signal: AbortSignal;
    readDirectories?: string[];
  },
) {
  return fileCommandTestHost().activate(activate, options);
}
