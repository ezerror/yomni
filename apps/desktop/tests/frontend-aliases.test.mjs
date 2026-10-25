import { expect, it } from "vitest";
import { frontendAliases } from "../../../packages/plugin-build/src/frontend-aliases.mjs";
import { resolve } from "node:path";

it("substitutes exact modules only, leaving public subpath imports untouched", () => {
  let onResolve;
  const root = resolve("fixture");
  frontendAliases(root, { shiki: "./ui/shiki.ts" }).setup({
    onResolve: (_, handler) => {
      onResolve = handler;
    },
  });
  expect(onResolve({ path: "shiki" })).toEqual({
    path: resolve(root, "ui/shiki.ts"),
  });
  expect(onResolve({ path: "shiki/core" })).toBeUndefined();
});
it("rejects escaping paths and preserves host React/SDK imports", () => {
  expect(() =>
    frontendAliases(resolve("fixture"), { lib: "./../escape.ts" }),
  ).toThrow("escapes");
  for (const name of [
    "react",
    "react/jsx-runtime",
    "react-dom",
    "@anypal/ui",
    "@anypal/plugin-sdk",
  ])
    expect(() =>
      frontendAliases(resolve("fixture"), { [name]: "./ui/shim.ts" }),
    ).toThrow("reserved");
});
