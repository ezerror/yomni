import { execFileSync } from "node:child_process";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const target = path.join(
  root,
  "artifacts",
  "ui-package-check",
  new Date().toISOString().replace(/[:.]/g, "-"),
);
await mkdir(target, { recursive: true });
function npm(args, cwd) {
  if (process.platform === "win32")
    return execFileSync("cmd.exe", ["/d", "/s", "/c", "npm", ...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  return execFileSync("npm", args, { cwd, encoding: "utf8" });
}
const packed = npm(
  ["pack", "--json", "--pack-destination", target],
  path.join(root, "modera-ui"),
);
await writeFile(path.join(target, "pack-output.json"), packed);
// prepack output can precede JSON; locate the final array.
const packages = JSON.parse(packed.slice(packed.indexOf("[\n")));
const tarball = path.join(target, packages[0].filename);
await writeFile(
  path.join(target, "package.json"),
  JSON.stringify(
    {
      name: "independent-ui-consumer",
      private: true,
      type: "module",
      dependencies: {
        "@modera/ui": `file:${tarball.replaceAll("\\", "/")}`,
        react: "^19.3.0",
        "react-dom": "^19.3.0",
      },
    },
    null,
    2,
  ),
);
await writeFile(
  path.join(target, "install.log"),
  npm(["install", "--ignore-scripts"], target),
);
await writeFile(
  path.join(target, "verify.mjs"),
  `import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createElement} from 'react';
import {renderToString} from 'react-dom/server';
import {UiProvider,Button} from '@modera/ui';
import {ToolResult} from '@modera/ui/agent';
import {catalog} from '@modera/ui/catalog';
const html=renderToString(createElement(UiProvider,null,createElement(Button,null,'Independent'),createElement(ToolResult,{title:'External tool',state:'success',summary:'Works without Modera'})));
assert.ok(html.includes('Independent')&&html.includes('External tool'));
assert.ok(catalog.length>=18);
assert.ok(readFileSync(import.meta.resolve('@modera/ui/styles.css').replace('file:///',''),'utf8').includes('mu-button'));
console.log('PASS: installed packed package, React SSR, public exports, CSS, catalog.');
`,
);
// Use URL for cross-platform stylesheet reads.
let verify = await readFile(path.join(target, "verify.mjs"), "utf8");
verify = verify.replace(
  "import.meta.resolve('@modera/ui/styles.css').replace('file:///','')",
  "new URL(import.meta.resolve('@modera/ui/styles.css'))",
);
await writeFile(path.join(target, "verify.mjs"), verify);
const output = execFileSync(process.execPath, ["verify.mjs"], {
  cwd: target,
  encoding: "utf8",
});
await writeFile(path.join(target, "result.txt"), output);
console.log(output.trim());
console.log(`Evidence: ${target}`);
