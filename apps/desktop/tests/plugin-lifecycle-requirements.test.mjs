import { expect, it } from "vitest";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { x } from "tar";
import { HOST_CAPABILITIES, hostCompatibilityIssues } from "@yomni/contracts";
import { parsePluginPackage } from "@yomni/plugin-host";
import { inferHostRequirements } from "../../../packages/plugin-build/dist/requirements.mjs";
import { buildPlugin } from "../tools/plugin-build/build.mjs";
import { writePluginPackage } from "./fixtures/plugin-package.ts";

const exec = promisify(execFile);

it("packs inferred lifecycle, completion and owner leases so older hosts reject admission before activation", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-lifecycle-pack-"));
  try {
    await mkdir(join(root, "src"));
    const manifest = {
      apiVersion: 1,
      id: "example.lifecycle",
      name: "Lifecycle",
      version: "1.0.0",
      main: "dist/index.cjs",
      permissions: [],
      provides: {
        "example.lifecycle.state": { contract: "example.state", apiVersion: 1 },
      },
    };
    await writePluginPackage(root, manifest);
    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          module: "ESNext",
          moduleResolution: "Bundler",
          target: "ES2022",
          paths: {
            "@yomni/plugin-sdk": [
              resolve("../../packages/plugin-sdk/src/index.ts"),
            ],
            "@yomni/contracts": [
              resolve("../../packages/contracts/src/index.ts"),
            ],
            "@yomni/contracts/*": [resolve("../../packages/contracts/src/*")],
          },
        },
      }),
    );
    await writeFile(
      join(root, "src/index.ts"),
      `
      import type { PluginContext, PluginContributions, PluginServiceEvent } from "@yomni/plugin-sdk";
      export async function activate(context: PluginContext): Promise<PluginContributions> {
        const lifetime = context.lifetime;
        lifetime.finalize(async lease => { lease.assertActive(); void lease.signal; });
        void lifetime.revokedSignal; void lifetime.drain; void lifetime.phase;
        const terminal = { completion: true, subscribe() { return () => {}; } } satisfies PluginServiceEvent;
        return { services: { "example.lifecycle.state": {
          contract: "example.state", apiVersion: 1,
          methods: { inspect: { call: async (_input, call) => {
            const { ownerSignal: owner } = call;
            void call.authorizationSignal;
            call.finalization?.assertActive();
            return owner?.aborted ?? false;
          } } },
          events: { terminal },
        } } };
      }
    `,
    );
    const required = {
      "yomni.context.lifetime": 2,
      "yomni.services.context.ownerSignal": 1,
      "yomni.services.context.authorizationSignal": 1,
      "yomni.services.context.finalization": 1,
      "yomni.services.events.completion": 1,
    };
    expect(inferHostRequirements(root, manifest)).toMatchObject(required);
    await buildPlugin(root);
    const output = join(root, "output");
    await exec(process.execPath, [
      resolve("../../packages/plugin-build/dist/package.mjs"),
      "pack",
      root,
      "--out",
      output,
    ]);
    const archive = (await readdir(output)).find((file) =>
      file.endsWith(".tgz"),
    );
    const extracted = join(root, "extracted");
    await mkdir(extracted);
    await x({ file: join(output, archive), cwd: extracted });
    const pkg = JSON.parse(
      await readFile(join(extracted, "package/package.json"), "utf8"),
    );
    const declaration = JSON.parse(
      await readFile(join(extracted, "package/yomni-manifest.json"), "utf8"),
    );
    const packed = parsePluginPackage(pkg, declaration).manifest;
    expect(packed.requiresHost).toMatchObject(required);
    expect(hostCompatibilityIssues(packed)).toEqual([]);
    const oldHost = { ...HOST_CAPABILITIES, "yomni.context.lifetime": 1 };
    for (const key of Object.keys(required))
      if (key !== "yomni.context.lifetime") delete oldHost[key];
    expect(hostCompatibilityIssues(packed, oldHost)).toEqual(
      expect.arrayContaining(
        Object.entries(required).map(
          ([key, revision]) =>
            `Unsupported host capability: ${key}@${revision}`,
        ),
      ),
    );
    expect(declaration).not.toHaveProperty("activationScope");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
