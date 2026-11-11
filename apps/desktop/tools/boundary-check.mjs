#!/usr/bin/env node
/**
 * Enforces the boundary between the substrate and the plugins.
 *
 * A plugin is an npm package with package.json.pal, an independent declaration and no
 * source tree at all. Two rules follow from that, and both are checked here.
 *
 *   1. Nothing in the substrate — `apps/desktop/src/`, `packages/`, `tools/`, `tests/` —
 *      may import from `plugins/`. Substrate code that reaches into a plugin's
 *      source is using something no installed plugin could offer, which means
 *      the test or the feature only works because the plugin happens to live in
 *      this repository.
 *   2. Nothing in `plugins/` may import from `apps/desktop/src/`. A plugin may depend on the
 *      published substrate packages (`packages/`, `@yomni/*`), never on the
 *      application's internals.
 *
 * Only import specifiers are inspected, and they are resolved to absolute paths
 * first, so `../../plugins/todo/src` is caught while the string `"/external/plugins/todo"`
 * handed to the plugin build tool or the host's loader is not. Referring to a
 * plugin directory as *data* is exactly how a black-box test is supposed to
 * work; depending on it as *code* is the violation.
 */
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== "--root"))
  throw new Error("Usage: boundary-check.mjs [--root <repository>]");
const repoRoot = await realpath(
  args.length
    ? resolve(args[1])
    : resolve(dirname(fileURLToPath(import.meta.url)), "../../.."),
);
if (!(await stat(join(repoRoot, "apps/desktop/src"))).isDirectory())
  throw new Error("Boundary root must contain apps/desktop/src");

// Use the same alias/package resolution as TypeScript instead of silently
// ignoring non-relative imports. A malformed config is a failed gate.
let compilerOptions = {
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  module: ts.ModuleKind.ESNext,
  allowJs: true,
};
const configPath = args.length
  ? join(repoRoot, "tsconfig.json")
  : join(repoRoot, "apps/desktop/tsconfig.json");
const configExists = await stat(configPath).then(
  () => true,
  (error) => {
    if (error.code === "ENOENT") return false;
    throw error;
  },
);
if (configExists) {
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  if (config.error)
    throw new Error(
      ts.flattenDiagnosticMessageText(config.error.messageText, "\n"),
    );
  const parsed = ts.parseJsonConfigFileContent(
    config.config,
    ts.sys,
    dirname(configPath),
  );
  if (parsed.errors.length)
    throw new Error(
      parsed.errors
        .map((error) =>
          ts.flattenDiagnosticMessageText(error.messageText, "\n"),
        )
        .join("\n"),
    );
  compilerOptions = parsed.options;
}
const moduleCache = ts.createModuleResolutionCache(
  repoRoot,
  (path) => path,
  compilerOptions,
);

const CODE = /\.(?:[cm]?ts|[cm]?js|tsx|jsx)$/;
const SKIP = new Set([
  "node_modules",
  "dist",
  "out",
  "release",
  "coverage",
  "artifacts",
  ".git",
]);
const pluginRoot =
  args.length || !(process.env.YOMNI_PLUGINS_DIR ?? process.env.PAL_PLUGINS_DIR)
    ? "plugins"
    : relative(
        repoRoot,
        resolve(process.env.YOMNI_PLUGINS_DIR ?? process.env.PAL_PLUGINS_DIR),
      )
        .split(sep)
        .join("/");
const pluginSourceRoots = (
  await readdir(join(repoRoot, pluginRoot), { withFileTypes: true }).catch(
    (error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  )
)
  .filter((entry) => entry.isDirectory())
  .map((entry) => `${pluginRoot}/${entry.name}/src`);
if (process.env.YOMNI_EXAMPLES_DIR ?? process.env.PAL_EXAMPLES_DIR)
  pluginSourceRoots.push(
    relative(
      repoRoot,
      resolve(
        process.env.YOMNI_EXAMPLES_DIR ?? process.env.PAL_EXAMPLES_DIR,
        "pass-through-agent/src",
      ),
    )
      .split(sep)
      .join("/"),
  );

/** Rules are `[roots, forbidden root, explanation]`. */
const RULES = [
  [
    [pluginRoot],
    "@yomni-host",
    "private host aliases are not public plugin packages; use the SDK or move host integration tests into apps/desktop/tests",
  ],
  [
    pluginSourceRoots,
    "packages/agent-host",
    "plugin implementations must use public contracts, not host adapters",
  ],
  [
    pluginSourceRoots,
    "packages/plugin-host",
    "plugin implementations must not import host lifecycle internals",
  ],
  [
    ["packages/plugin-host", "packages/contracts"],
    "packages/agent-host",
    "the generic substrate and contracts must not import Agent host adapters",
  ],
  [
    ["packages/plugin-host", "packages/contracts", "packages/agent-host"],
    "packages/kernel",
    "the retired kernel is not a fallback; load an independently delivered Agent provider",
  ],
  [
    ["packages/contracts"],
    "packages/plugin-host",
    "public contracts must not depend on host implementations",
  ],
  [
    ["apps/desktop/src", "packages", "apps/desktop/tests"],
    pluginRoot,
    "the product must not import plugin source; load the plugin instead",
  ],
  [
    [pluginRoot],
    "apps/desktop/src",
    "a plugin may depend on packages/, never on the application's internals",
  ],
  [
    [pluginRoot],
    "apps/desktop/tests",
    "a plugin must not depend on the substrate's test helpers",
  ],
];

/**
 * `tools/` is development tooling, not the product, and it is allowed to read
 * plugin source: the tool gallery renders plugin frontends, and the eval
 * harnesses seed plugin state directly. Those crossings are counted and
 * reported as debt rather than treated as failures, so the number is visible
 * and new ones are noticeable without a rewrite blocking every change.
 */
const DEBT_ROOTS = ["tools", "apps/desktop/tools", "apps/ui-site"];

async function* walk(directory) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    if (SKIP.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else if (entry.isFile() && CODE.test(entry.name)) yield path;
  }
}

function specifiersIn(source, file) {
  const found = new Set();
  const add = (node) => {
    if (
      node &&
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    )
      found.add(node.text);
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      add(node.moduleSpecifier);
    else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    )
      add(node.moduleReference.expression);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      add(node.argument.literal);
    else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require"))
    )
      add(node.arguments[0]);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true));
  return found;
}

/**
 * Resolves an import specifier to a path inside the repository, or undefined for
 * anything that leaves it (external packages, Node builtins). Extensionless and
 * directory imports resolve to their own path: containment is decided on the
 * directory, so `../../plugins/todo` and `../../plugins/todo/src` both land inside.
 */
async function resolveInside(specifier, from) {
  // Retired test aliases must not become an unchecked escape when their former
  // Vite/tsconfig mapping is absent from the current package configuration.
  if (specifier === "@yomni-host" || specifier.startsWith("@yomni-host/"))
    return specifier;
  if (specifier.startsWith("node:") || specifier.startsWith("data:"))
    return undefined;
  const module = ts.resolveModuleName(
    specifier,
    from,
    compilerOptions,
    ts.sys,
    moduleCache,
  ).resolvedModule;
  const target =
    module?.resolvedFileName ??
    (isAbsolute(specifier)
      ? specifier
      : specifier.startsWith(".")
        ? resolve(dirname(from), specifier)
        : undefined);
  if (!target) return undefined;
  const real = await realpath(target).catch(() => target);
  const inside = relative(repoRoot, real);
  if (
    (inside.startsWith("..") || isAbsolute(inside)) &&
    !real.startsWith(resolve(repoRoot, pluginRoot) + sep)
  )
    return undefined;
  return inside.split(sep).join("/");
}

async function collect(roots, forbidden, explanation) {
  const found = [];
  let scanned = 0;
  for (const root of roots) {
    for await (const file of walk(join(repoRoot, root))) {
      scanned++;
      const source = await readFile(file, "utf8");
      for (const specifier of specifiersIn(source, file)) {
        const resolved = await resolveInside(specifier, file);
        if (!resolved) continue;
        if (resolved !== forbidden && !resolved.startsWith(`${forbidden}/`))
          continue;
        found.push({
          file: relative(repoRoot, file).split(sep).join("/"),
          specifier,
          explanation,
        });
      }
    }
  }
  return { found, scanned };
}

let scanned = 0;
const violations = [];
for (const [roots, forbidden, explanation] of RULES) {
  const result = await collect(roots, forbidden, explanation);
  scanned += result.scanned;
  violations.push(...result.found);
}
const debt = (await collect(DEBT_ROOTS, pluginRoot, "")).found;

if (violations.length) {
  const lines = violations.map(
    (item) =>
      `  ${item.file}\n    imports "${item.specifier}"\n    → ${item.explanation}`,
  );
  process.stderr.write(
    `\nBoundary violations: ${violations.length}\n\n${lines.join("\n")}\n\n` +
      "See the header of tools/boundary-check.mjs for the rule.\n\n",
  );
  process.exitCode = 1;
} else {
  process.stdout.write(
    `Boundary check passed: ${scanned} files, no plugin/substrate import crossings.\n`,
  );
  if (debt.length)
    process.stdout.write(
      `Debt: ${debt.length} plugin-source import${
        debt.length === 1 ? "" : "s"
      } remain in ${DEBT_ROOTS.join(", ")} (development tooling; see tools/boundary-check.mjs).\n`,
    );
}
