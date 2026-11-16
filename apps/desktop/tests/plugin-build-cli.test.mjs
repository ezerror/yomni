import { afterEach, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";

const compiler = resolve("../../packages/plugin-build/dist/build.mjs");
const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    const inside = relative(resolve(tmpdir()), root);
    if (
      inside.startsWith("..") ||
      isAbsolute(inside) ||
      !inside.startsWith("yomni-build-cli-")
    )
      throw new Error("Invalid CLI fixture cleanup");
    await rm(root, { recursive: true, force: true });
  }
});

it.each(["frontend", "node"])(
  "builds a %s-only plugin through the public CLI and reports its output",
  async (runtime) => {
    const root = await mkdtemp(join(tmpdir(), "yomni-build-cli-"));
    roots.push(root);
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({
        name: "yomni-cli-fixture",
        version: "1.0.0",
        type: "module",
        ...(runtime === "node" ? { exports: "./dist/index.cjs" } : {}),
        yomni: {
          id: `test.${runtime}`,
          apiVersion: 1,
          runtime,
          manifest: "./yomni-manifest.json",
        },
      }),
    );
    await writeFile(
      join(root, "yomni-manifest.json"),
      JSON.stringify({
        title: "CLI fixture",
        permissions: [],
        ...(runtime === "frontend"
          ? {
              frontend: "main",
              frontends: { main: { root: "dist/ui", entry: "index.html" } },
            }
          : {}),
      }),
    );
    if (runtime === "frontend") {
      await mkdir(join(root, "ui"));
      await writeFile(
        join(root, "ui/index.html"),
        '<script src="main.js"></script>',
      );
      await writeFile(
        join(root, "ui/main.js"),
        'document.body.dataset.fixture="ready";',
      );
    } else {
      await mkdir(join(root, "src"));
      await writeFile(
        join(root, "src/index.ts"),
        "export const activate = () => ({});",
      );
    }
    const { stdout, stderr } = await promisify(execFile)(
      process.execPath,
      [compiler, root],
      {
        cwd: root,
        windowsHide: true,
      },
    );
    const output = runtime === "frontend" ? "dist/ui" : "dist/index.cjs";
    expect(stdout).toBe(
      `built test.${runtime}@1.0.0 -> ${output}${runtime === "frontend" ? " (+1 frontend files)" : ""}\n`,
    );
    expect(stderr).toBe("");
    const content = await readFile(
      join(root, output, ...(runtime === "frontend" ? ["main.js"] : [])),
      "utf8",
    );
    expect(content).toContain(runtime === "frontend" ? "ready" : "activate");
  },
);
