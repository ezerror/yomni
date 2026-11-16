import { expect, it } from "vitest";
import { createRequire } from "node:module";
import { buildCandidate } from "../../../packages/plugin-build/dist/build.mjs";

it("binds imported yomni in candidate builds without executing source during compilation", async () => {
  const output = await buildCandidate({
    "package.json": JSON.stringify({
      name: "candidate-example",
      version: "1.0.0",
      type: "commonjs",
      exports: "./dist/index.cjs",
      yomni: {
        id: "example.candidate",
        apiVersion: 1,
        runtime: "node",
        manifest: "./yomni-manifest.json",
      },
      devDependencies: { "@yomni/plugin-sdk": "0.1.0" },
    }),
    "yomni-manifest.json": JSON.stringify({
      title: "Candidate",
      permissions: [],
    }),
    "src/index.ts": `import { yomni } from "@yomni/plugin-sdk";
      export function activate() { return { commands: [{ id: "example.candidate.read", title: "Read", requiredPermissions: [], inputSchema: {type: "object"}, run: async () => yomni.pluginId }] }; }`,
  });
  const instantiate = () => {
    const module = { exports: {} };
    new Function("module", "exports", "require", output["dist/index.cjs"])(
      module,
      module.exports,
      createRequire(import.meta.url),
    );
    return module.exports;
  };
  for (const id of ["example.one", "example.two"]) {
    const result = await instantiate().activate({
      pluginId: id,
      signal: new AbortController().signal,
      grantedPermissions: new Set(),
      storagePath: "unused",
    });
    expect(await result.commands[0].run({}, {})).toBe(id);
  }
  await expect(
    buildCandidate({
      "package.json": output["package.json"],
      "yomni-manifest.json": output["yomni-manifest.json"],
      "src/index.ts": 'import "../../outside"; export function activate() {}',
    }),
  ).rejects.toThrow("escapes snapshot");
});
