#!/usr/bin/env node
import { mkdir, writeFile, cp, readdir, lstat } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
const args = process.argv.slice(2);
if (!args[0] || args.includes("--help")) {
  console.log(
    "npm create modera-plugin@latest my-plugin -- --repository yourname/plugin-my-plugin [--id yourname.my-plugin] [--devkit /path/to/tarballs]\nThen: cd my-plugin && npm install && npm run build && npm run pack",
  );
  process.exit(0);
}
const target = resolve(args[0]);
const option = (name, fallback) => {
  const i = args.indexOf(name);
  return i < 0 ? fallback : args[i + 1];
};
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
const id = option(
  "--id",
  repository
    ? `${owner === "modera-ai" ? "modera" : owner}.${slug}`
    : `example.${name}`,
);
if (!/^[a-z][a-z0-9.-]{0,120}$/.test(id)) throw new Error("Invalid plugin id.");
try {
  await lstat(target);
  throw new Error("Target already exists; choose a new directory.");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
const devkit = option("--devkit", "");
const dependencies = {
  "@modera/contracts": "0.1.0",
  "@modera/plugin-sdk": "0.1.0",
  "@modera/plugin-build": "0.1.0",
  typescript: "^5.9.2",
  "@types/node": "^24.3.0",
};
let tarballs = [];
if (devkit) {
  tarballs = (await readdir(resolve(devkit))).filter((name) =>
    /^modera-(contracts|plugin-sdk|plugin-build)-.*\.tgz$/.test(name),
  );
  for (const part of ["contracts", "plugin-sdk", "plugin-build"])
    if (
      tarballs.filter((name) => name.startsWith("modera-" + part + "-"))
        .length !== 1
    )
      throw new Error(
        "Devkit must contain exactly one tarball for each SDK package.",
      );
}
await mkdir(target);
await cp(fileURLToPath(new URL("../template/", import.meta.url)), target, {
  recursive: true,
});
if (devkit) {
  await mkdir(join(target, "vendor"));
  for (const filename of tarballs) {
    await cp(join(resolve(devkit), filename), join(target, "vendor", filename));
    const part = filename.match(
      /^modera-(contracts|plugin-sdk|plugin-build)-/,
    )[1];
    dependencies["@modera/" + part] = "file:vendor/" + filename;
  }
}
const pkg = {
  name,
  version: "0.1.0",
  private: true,
  type: "module",
  scripts: {
    dev: "node tools/modera-dev.mjs",
    build: "modera-plugin-build .",
    check: "tsc --noEmit",
    pack: "modera-plugin pack .",
    release: "modera-plugin release . --publish",
  },
  devDependencies: dependencies,
};
const manifest = {
  apiVersion: 1,
  id,
  name,
  description: "An independent Modera plugin.",
  version: "0.1.0",
  main: "dist/index.cjs",
  permissions: [],
  extensions: ["pal.ui.panel"],
  frontends: { main: { root: "dist/ui", entry: "index.html" } },
  tools: [
    {
      id: id.replace(/[.-]/g, "_") + "_hello",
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
manifest.activationScope = "scoped";
await writeFile(
  join(target, "plugin.json"),
  JSON.stringify(manifest, null, 2) + "\n",
);
await writeFile(
  join(target, ".gitignore"),
  "node_modules/\ndist/\nrelease/\n*.pem\n.env*\n",
);
console.log(
  `Created ${target}\ncd ${args[0]}\nnpm install\nnpm run check\nnpm run build\nnpm run pack\nImport this directory in Modera Settings > Plugins.\nPublish: commit your changes, set a GitHub origin, log in with gh auth login, then npm run release.\nRepository and version are detected automatically; no signing key is required. No publishing has occurred.`,
);
