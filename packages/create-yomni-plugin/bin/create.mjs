#!/usr/bin/env node
import { mkdir, writeFile, cp, lstat } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
const args = process.argv.slice(2);
if (!args[0] || args.includes("--help")) {
  console.log(
    "npm create yomni-plugin@latest my-plugin -- --repository yourname/plugin-my-plugin [--id yourname.my-plugin]\nThen: cd my-plugin && npm install && npm run build && npm run pack",
  );
  process.exit(0);
}
const target = resolve(args[0]);
const option = (name, fallback) => {
  const i = args.indexOf(name);
  return i < 0 ? fallback : args[i + 1];
};
if (args.includes("--devkit"))
  throw new Error(
    "--devkit is no longer supported; use @yomni packages or run sync:devkit -- <directory> --local from a Yomni checkout.",
  );
const name = target.split(/[\\/]/).pop();
if (!/^[a-z][a-z0-9-]{0,60}$/.test(name))
  throw new Error("Use a lowercase project folder name.");
const repository = option("--repository", "");
if (
  repository &&
  !/^[a-zA-Z0-9][a-zA-Z0-9-]*\/[a-zA-Z0-9_.-]+$/.test(repository)
)
  throw new Error("Use OWNER/REPO for --repository.");
const owner = repository.split("/")[0].toLowerCase();
const slug = name.replace(/^plugin-/, "");
const id = option("--id", repository ? `${owner}.${slug}` : `example.${name}`);
if (!/^[a-z][a-z0-9.-]{0,120}$/.test(id)) throw new Error("Invalid plugin id.");
try {
  await lstat(target);
  throw new Error("Target already exists; choose a new directory.");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
const dependencies = {
  "@yomni/contracts": "0.1.0",
  "@yomni/plugin-sdk": "0.1.0",
  "@yomni/plugin-build": "0.1.0",
  typescript: "^5.9.2",
  "@types/node": "^24.3.0",
};
await mkdir(target);
await cp(fileURLToPath(new URL("../template", import.meta.url)), target, {
  recursive: true,
});
const pkg = {
  name,
  version: "0.1.0",
  type: "module",
  exports: "./dist/index.cjs",
  description: "An independent Yomni plugin.",
  yomni: { id, apiVersion: 1, runtime: "node", manifest: "./yomni-manifest.json" },
  files: ["dist", "yomni-manifest.json"],
  scripts: {
    dev: "node tools/yomni-dev.mjs",
    build: "yomni-plugin-build .",
    check: "tsc --noEmit && tsc --noEmit -p ui/jsconfig.json",
    pack: "yomni-plugin pack .",
    release: "npm publish",
  },
  devDependencies: dependencies,
};
const manifest = {
  title: name,
  permissions: [],
  requiresHost: { "yomni.ui.named-slots": 1 },
  declarations: {
    consumes: {
      slots: [{
        id: id + ".panel",
        target: { slot: "yomni.app-conversations.panels", version: 1 },
        content: { renderer: id + ".panel" },
      }],
    },
  },
  frontends: { main: { root: "dist/ui", entry: "index.html" } },
  tools: [
    {
      id: id.replaceAll(".", "_").replaceAll("-", "_") + "_hello",
      title: "Say hello",
      description: "Return a greeting when requested.",
      inputSchema: {
        type: "object",
        properties: { message: { type: "string", maxLength: 200 } },
        required: ["message"],
        additionalProperties: false,
      },
      requiredPermissions: [],
    },
  ],
};
await writeFile(
  join(target, "package.json"),
  JSON.stringify(pkg, null, 2) + "\n",
);
await writeFile(
  join(target, "yomni-manifest.json"),
  JSON.stringify(manifest, null, 2) + "\n",
);
await writeFile(
  join(target, ".gitignore"),
  "node_modules/\ndist/\nrelease/\n*.pem\n.env*\n",
);
console.log(
  `Created ${target}\ncd ${args[0]}\nnpm install\nnpm run check\nnpm run build\nnpm run pack\nImport the npm tarball in Settings > Plugins.\nPublish the npm package with npm run release after reviewing its contents. No publishing has occurred.`,
);
