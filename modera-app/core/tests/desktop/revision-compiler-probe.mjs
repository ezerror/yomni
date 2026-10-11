import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

// Run with the packaged Electron executable in Node mode, from outside the checkout.
const { buildCandidate } = await import(pathToFileURL(process.argv[2]).href);
const result = await buildCandidate({
  "plugin.json": JSON.stringify({
    apiVersion: 1,
    id: "test.portable-candidate",
    name: "Portable",
    version: "1.0.0",
    main: "dist/index.cjs",
    permissions: [],
  }),
  "src/index.ts":
    'import { value } from "./value"; throw new Error("MUST_NOT_EXECUTE"); export const activate = () => ({ value });',
  "src/value.ts": "export const value = 42;",
});
assert.ok(result["dist/index.cjs"].includes("42"));
console.log(
  JSON.stringify({
    passed: true,
    electron: process.versions.electron,
    node: process.versions.node,
    compiler: process.argv[2],
    cwd: process.cwd(),
    files: Object.keys(result),
  }),
);
