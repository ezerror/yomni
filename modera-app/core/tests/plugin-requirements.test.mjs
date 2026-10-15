import { it, expect } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { inferHostRequirements } from "../packages/plugin-build/dist/requirements.mjs";
it("infers specific host API members through aliases without requiring hand-written release metadata", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-requirements-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          module: "ESNext",
          moduleResolution: "Bundler",
          paths: {
            "@modera/contracts": [
              resolve("core/packages/contracts/src/index.ts"),
            ],
          },
        },
      }),
    );
    await writeFile(
      join(root, "src/index.ts"),
      `import type { PluginContext } from "@modera/contracts"; export function activate(context: PluginContext) { const pal = context.public?.({} as never); void pal?.toast.show({text:"ok"}); void pal?.tasks.list(); const api = context.localData?.imagegen; void api?.status(); const history = context.history; void history?.execute({action: "conversations"}, {} as never); }`,
    );
    const result = inferHostRequirements(root, {
      apiVersion: 1,
      id: "example.fixture",
      version: "20.0.0",
      name: "Fixture",
      main: "dist/index.cjs",
      permissions: ["network.fetch"],
      extensions: ["panel"],
    });
    expect(result).toMatchObject({
      "extension.panel": 1,
      "context.public": 1,
      "pal.toast.show": 1,
      "pal.tasks.list": 1,
      "permission.network.fetch": 1,
      "context.localData.imagegen.status": 1,
      "context.history.execute": 1,
    });
    expect(result["context.notifications.show"]).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
