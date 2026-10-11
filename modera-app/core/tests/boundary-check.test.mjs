import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const script = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../tools/boundary-check.mjs",
);
let root;
function put(path, text) {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
}
function run(target = root) {
  try {
    return {
      status: 0,
      output: execFileSync(process.execPath, [script, "--root", target], {
        encoding: "utf8",
        stdio: "pipe",
      }),
    };
  } catch (error) {
    return {
      status: error.status,
      output: String(error.stdout) + String(error.stderr),
    };
  }
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "modera-boundary-"));
  put("core/apps/internal.ts", "export const secret = 1;");
  put("core/tests/helper.ts", "export const helper = 1;");
  put("core/packages/sdk/index.ts", "export interface PublicApi {}");
  put("plugins/sample/src/index.ts", "export const plugin = 1;");
});
afterEach(() => {
  const inside = relative(resolve(tmpdir()), resolve(root));
  if (
    isAbsolute(inside) ||
    inside.startsWith("..") ||
    !inside.startsWith("modera-boundary-")
  )
    throw new Error(
      "Refusing cleanup outside the boundary test temporary directory",
    );
  rmSync(root, { recursive: true, force: true });
});

it.each([
  ['import { secret } from "../../../core/apps/internal";', "core/apps"],
  ['export { helper } from "../../../core/tests/helper";', "core/tests"],
  ['const internal = require("../../../core/apps/internal");', "core/apps"],
  ['const internal = import("../../../core/apps/internal");', "core/apps"],
  [
    'type Internal = import("../../../core/apps/internal").Secret;',
    "core/apps",
  ],
  ['import internal = require("../../../core/apps/internal");', "core/apps"],
])("rejects a plugin crossing through %s", (source, target) => {
  put("plugins/sample/src/index.ts", source);
  const result = run();
  expect(result.status).toBe(1);
  expect(result.output).toContain("plugins/sample/src/index.ts");
  expect(result.output).toContain(target);
});

it("rejects absolute imports", () => {
  const target = join(root, "core/apps/internal.ts").replaceAll("\\", "/");
  put("plugins/sample/src/index.ts", `import ${JSON.stringify(target)};`);
  expect(run().status).toBe(1);
});

it("rejects Agent adapter or retired kernel dependencies in the generic substrate", () => {
  put("core/packages/agent-host/src/index.ts", "export class AgentAdapter {}");
  put("core/packages/kernel/src/index.ts", "export class RetiredKernel {}");
  put(
    "core/packages/plugin-host/src/runtime.ts",
    'import "../../agent-host/src/index"; import "../../kernel/src/index";',
  );
  const result = run();
  expect(result.status).toBe(1);
  expect(result.output).toContain("generic substrate");
  expect(result.output).toContain("retired kernel");
});

it("resolves aliases in both directions instead of trusting package-shaped names", () => {
  put(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        baseUrl: ".",
        paths: {
          "@private/*": ["core/apps/*"],
          "@plugin/*": ["plugins/sample/src/*"],
        },
      },
    }),
  );
  put("plugins/sample/src/index.ts", 'import "@private/internal";');
  put("core/apps/consumer.ts", 'export * from "@plugin/index";');
  const result = run();
  expect(result.status).toBe(1);
  expect(result.output).toContain("Boundary violations: 2");
  expect(result.output).toContain("@private/internal");
  expect(result.output).toContain("@plugin/index");
});

it("resolves installed package entry points that point back into the workspace", () => {
  put(
    "node_modules/private-app/package.json",
    JSON.stringify({
      name: "private-app",
      types: "../../core/apps/internal.ts",
    }),
  );
  put("plugins/sample/src/index.ts", 'import "private-app";');
  const result = run();
  expect(result.status).toBe(1);
  expect(result.output).toContain("private-app");
});

it("allows public packages, data paths, comments and ordinary strings", () => {
  put(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        baseUrl: ".",
        paths: { "@public/sdk": ["core/packages/sdk/index.ts"] },
      },
    }),
  );
  put(
    "plugins/sample/src/index.ts",
    'import type { PublicApi } from "@public/sdk";',
  );
  put(
    "core/apps/consumer.ts",
    [
      'const directory = "../../plugins/sample";',
      '// import "../../plugins/sample/src/index";',
      "const example = 'require(\"../../plugins/sample/src/index\")';",
    ].join("\n"),
  );
  const result = run();
  expect(result.status).toBe(0);
  expect(result.output).toContain("Boundary check passed");
});

it("reports development tooling debt without silently changing the existing policy", () => {
  put("core/tools/preview.ts", 'import "../../plugins/sample/src/index";');
  const result = run();
  expect(result.status).toBe(0);
  expect(result.output).toContain("Debt: 1 plugin-source import");
});

it("does not claim success for an incorrect scan root", () => {
  const result = run(join(root, "plugins"));
  expect(result.status).not.toBe(0);
  expect(result.output).not.toContain("Boundary check passed");
});

it("fails instead of skipping malformed TypeScript configuration", () => {
  put("tsconfig.json", '{ "compilerOptions": ');
  const result = run();
  expect(result.status).not.toBe(0);
  expect(result.output).not.toContain("Boundary check passed");
});
