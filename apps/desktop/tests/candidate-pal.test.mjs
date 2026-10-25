import { expect, it } from "vitest";
import { createRequire } from "node:module";
import { buildCandidate } from "../../../packages/plugin-build/dist/build.mjs";

it("binds imported pal in candidate builds without executing source during compilation", async () => {
  const output = await buildCandidate({
    "package.json": JSON.stringify({
      name: "candidate-example",
      version: "1.0.0",
      type: "commonjs",
      exports: "./dist/index.cjs",
      pal: {
        id: "example.candidate",
        apiVersion: 1,
        runtime: "node",
        manifest: "./pal-manifest.json",
      },
      devDependencies: { "@anypal/plugin-sdk": "0.1.0" },
    }),
    "pal-manifest.json": JSON.stringify({
      title: "Candidate",
      permissions: [],
    }),
    "src/index.ts": `import { pal } from "@anypal/plugin-sdk";
      export function activate() { return { commands: [{ id: "example.candidate.read", title: "Read", requiredPermissions: [], inputSchema: {type: "object"}, run: async () => pal.pluginId }] }; }`,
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
      "pal-manifest.json": output["pal-manifest.json"],
      "src/index.ts": 'import "../../outside"; export function activate() {}',
    }),
  ).rejects.toThrow("escapes snapshot");
});
