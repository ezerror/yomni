import { z } from "zod";
import type {
  PluginNpmPackage,
  PluginPackageDeclaration,
  ValidatedPluginPackage,
} from "@yomni/contracts";
import {
  parsePluginManifest,
  pluginPackageDeclarationSchema,
} from "./manifest";

const identifier = "(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)";
const version = new RegExp(
  `^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(?:-${identifier}(?:\\.${identifier})*)?(?:\\+[0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*)?$`,
);
const packageName = z
  .string()
  .max(214)
  .regex(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/);

/** All package resource paths are explicit, portable package-relative paths. */
export function parsePluginPackagePath(input: unknown): string {
  const value = z.string().min(3).max(240).parse(input);
  if (
    !value.startsWith("./") ||
    !/^[a-zA-Z0-9_./-]+$/.test(value) ||
    value
      .slice(2)
      .split("/")
      .some((part) => !part || part === "." || part === "..")
  )
    throw new Error("Invalid Yomni package resource path");
  return value;
}

const dependencyMap = z.record(packageName, z.string().trim().min(1).max(2000));
const packageSchema = z
  .object({
    name: packageName,
    version: z.string().max(120).regex(version),
    type: z.enum(["module", "commonjs"]),
    description: z.string().max(6000).optional(),
    exports: z.union([z.string(), z.record(z.unknown())]).optional(),
    dependencies: dependencyMap.optional(),
    optionalDependencies: dependencyMap.optional(),
    peerDependencies: dependencyMap.optional(),
    yomni: z
      .object({
        id: z.string().min(1).max(120),
        apiVersion: z.literal(1),
        runtime: z.enum(["node", "frontend", "bundle"]),
        manifest: z.string().refine((path) => {
          try {
            return parsePluginPackagePath(path).endsWith(".json");
          } catch {
            return false;
          }
        }, "Expected a package-relative JSON declaration"),
      })
      .strict(),
  })
  .passthrough();

/** No script evaluation, filesystem lookup, identity inference or old-format fallback. */
export function parsePluginNpmPackage(input: unknown): PluginNpmPackage {
  const parsed = packageSchema.parse(input);
  if (parsed.yomni.runtime === "node") nodeEntry(parsed.exports);
  return {
    name: parsed.name,
    version: parsed.version,
    type: parsed.type,
    yomni: parsed.yomni,
    ...(parsed.description === undefined
      ? {}
      : { description: parsed.description }),
    ...(parsed.exports === undefined ? {} : { exports: parsed.exports }),
    ...(parsed.dependencies === undefined
      ? {}
      : { dependencies: parsed.dependencies }),
    ...(parsed.optionalDependencies === undefined
      ? {}
      : { optionalDependencies: parsed.optionalDependencies }),
    ...(parsed.peerDependencies === undefined
      ? {}
      : { peerDependencies: parsed.peerDependencies }),
  };
}

function nodeEntry(exports: PluginNpmPackage["exports"]): string {
  const root = typeof exports === "string" ? exports : exports?.["."];
  // Start with an explicit root export. Conditional roots need loader-mode handling,
  // so refuse them rather than choosing a different target from Node silently.
  if (typeof root !== "string")
    throw new Error("Node plugin requires an explicit root export");
  const path = parsePluginPackagePath(root);
  if (!/\.(?:js|mjs|cjs)$/.test(path))
    throw new Error("Node plugin entry must be JavaScript");
  return path;
}

export function parsePluginPackage(
  packageInput: unknown,
  declarationInput: unknown,
): ValidatedPluginPackage {
  const pkg = parsePluginNpmPackage(packageInput);
  const declaration = pluginPackageDeclarationSchema.parse(
    declarationInput,
  ) as PluginPackageDeclaration;
  if (pkg.yomni.runtime === "node" && declaration.frontend !== undefined)
    throw new Error("Node plugin cannot declare a frontend-only entry");
  if (pkg.yomni.runtime === "frontend" && !declaration.frontend)
    throw new Error("Frontend plugin requires a named frontend");
  if ((pkg.yomni.runtime === "bundle") !== Boolean(declaration.bundle))
    throw new Error("Bundle declarations require the bundle runtime");
  for (const member of declaration.bundle?.members ?? [])
    if (
      member.packageName &&
      pkg.dependencies?.[member.packageName] !== member.version
    )
      throw new Error(
        "Bundled member must be an exact production dependency: " +
          member.packageName,
      );
  const { title, frontend, ...contributions } = declaration;
  const manifest = parsePluginManifest({
    ...contributions,
    id: pkg.yomni.id,
    apiVersion: pkg.yomni.apiVersion,
    name: title,
    version: pkg.version,
    ...(pkg.description === undefined ? {} : { description: pkg.description }),
    main: pkg.yomni.runtime === "node" ? nodeEntry(pkg.exports) : "",
    ...(frontend ? { lightweight: { frontend } } : {}),
  });
  return { package: pkg, declaration, manifest };
}
