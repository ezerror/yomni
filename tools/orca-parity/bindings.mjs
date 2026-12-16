import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { bindImports, exportsOf, git, importsOf, syntax } from "./catalog.mjs";

// Only these reviewed upstream test files may run automatically. The
// implementation path is inferred, and a missing/ambiguous export is fatal.
export const approved = [
  "src/main/native-chat/agent-model-catalog/agent-model-catalog-input-stamp.test.ts",
  "src/shared/agent-session/view/messages/agent-message-preview-line.test.ts",
  "src/main/acp/launch/acp-windows-install-directories.test.ts",
  "src/main/acp/acp-dialects/grok-requests.test.ts",
  "src/main/acp/requests/acp-form-elicitation.test.ts",
  "src/main/daemon/transport/framing/testing/ndjson.test.ts",
];

export async function productExports(repoRoot, scope = ["plugins", "packages", "apps/desktop"]) {
  const paths = git(repoRoot, "ls-files", "-z", "--", ...scope).split("\0")
    .filter(path => /\/src\/.*\.[cm]?[jt]sx?$/.test(path) && !/(?:\.test\.|\.spec\.|\.d\.ts$|\/(?:tests|__tests__|__fixtures__)\/)/.test(path));
  const targets = [];
  for (let i = 0; i < paths.length; i += 32) {
    const batch = await Promise.all(paths.slice(i, i + 32).map(async path => {
      const source = await readFile(join(repoRoot, path), "utf8");
      if (!source.includes("export ")) return;
      const names = exportsOf(syntax(path, source));
      if (names.size) return { path, exports: names };
    }));
    targets.push(...batch.filter(Boolean));
  }
  return targets;
}

export async function approvedSuites(repoRoot, orcaRoot) {
  const targets = await productExports(repoRoot, ["plugins/model-cli/src"]);
  return Promise.all(approved.map(async test => {
    const tree = syntax(test, await readFile(join(orcaRoot, test), "utf8"));
    const imports = importsOf(tree);
    const bindings = bindImports(imports, targets);
    assert(bindings, "Missing or ambiguous plugin exports for " + test);
    const destinations = new Set(Object.values(bindings));
    assert.equal(destinations.size, 1, "Use a dedicated bridge for multi-target suites");
    return { test, imports: Object.keys(bindings),
      target: resolve(repoRoot, [...destinations][0]).replaceAll("\\", "/") };
  }));
}
