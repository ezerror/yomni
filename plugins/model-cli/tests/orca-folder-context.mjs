import { join } from "node:path";
import { folderRules } from "../src/protocols/acp-folder-context.ts";

// The reference fixture uses its own delimiter spelling. Production uses
// "yomni" and deliberately leaves other applications' blocks intact.
const install = folderRules("orca");
const leases = new Map();
export async function writeFolderContextFile(cwd, path, _agent, text) {
  const release = await install(cwd, path, text);
  if (release) leases.set(join(cwd, path), release);
}
export async function removeFolderContextFile(cwd, path) {
  const key = join(cwd, path);
  const release = leases.get(key);
  leases.delete(key);
  await release?.();
}
