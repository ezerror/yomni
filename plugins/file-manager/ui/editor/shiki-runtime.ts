// A local Shiki bundle using its public core/engine/language entry points.
// The diff renderer already supplies resolved languages and themes to the core.
export * from "shiki/core";
export { createHighlighterCore as createHighlighter } from "shiki/core";
export { createJavaScriptRegexEngine, createOnigurumaEngine } from "./js-engine";

export const bundledLanguages = {
  java: () => import("shiki/langs/java.mjs"),
  c: () => import("shiki/langs/c.mjs"),
  csharp: () => import("shiki/langs/csharp.mjs"),
  php: () => import("shiki/langs/php.mjs"),
  lua: () => import("shiki/langs/lua.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  docker: () => import("shiki/langs/docker.mjs"),

  javascript: () => import("shiki/langs/javascript.mjs"),
  // Live edit sessions tokenize in the editor, bypassing the read-only worker.
  typescript: () => import("@shikijs/langs-precompiled/typescript"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  tsx: () => import("@shikijs/langs-precompiled/tsx"),
  json: () => import("shiki/langs/json.mjs"),
  jsonc: () => import("shiki/langs/jsonc.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  bash: () => import("shiki/langs/bash.mjs"),
  powershell: () => import("shiki/langs/powershell.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
};
