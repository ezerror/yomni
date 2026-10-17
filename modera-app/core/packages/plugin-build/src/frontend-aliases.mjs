import { isAbsolute, relative, resolve } from "node:path";

/** Exact frontend-only module substitutions, declared in package.json palBuild. */
export function frontendAliases(root, aliases = {}) {
  if (!aliases || typeof aliases !== "object" || Array.isArray(aliases))
    throw new Error(
      "palBuild.frontendAliases must be a module-to-local-file object",
    );
  const resolved = new Map();
  for (const [name, target] of Object.entries(aliases)) {
    if (
      !name ||
      name.startsWith(".") ||
      name.includes("\\") ||
      name.includes(":") ||
      /^(react(?:-dom)?|@(?:pal|modera)\/(?:ui|contracts|plugin-sdk))(?:\/|$)/.test(
        name,
      )
    )
      throw new Error("Invalid or reserved frontend module alias");
    if (typeof target !== "string" || !target.startsWith("./"))
      throw new Error("Frontend module aliases must target local files");
    const path = resolve(root, target);
    const inside = relative(root, path);
    if (isAbsolute(inside) || inside.startsWith(".."))
      throw new Error("Frontend module alias escapes plugin root");
    resolved.set(name, path);
  }
  return {
    name: "plugin-frontend-module-aliases",
    setup(builder) {
      builder.onResolve({ filter: /^[^./]/ }, (args) => {
        const path = resolved.get(args.path);
        return path ? { path } : undefined;
      });
    },
  };
}
