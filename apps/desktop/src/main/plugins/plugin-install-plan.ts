import { isDeepStrictEqual } from "node:util";
import type {
  PluginManifest,
  PluginMarketEntry,
  PluginInstallPlanItem,
  ServiceBindings,
} from "@yomni/contracts";
import { hostCompatibilityIssues } from "@yomni/contracts";
import { HostError } from "../infrastructure/host-error";

export interface InstalledCandidate {
  manifest: PluginManifest;
  packageName?: string | undefined;
  registry?: string | undefined;
  archiveSha256?: string | undefined;
  digest?: string | undefined;
  active: boolean;
  granted: boolean;
  bundled: boolean;
  source?: "npm" | "github" | "local" | undefined;
  repository?: string | undefined;
  bundleId?: string | undefined;
}
/** Resolve metadata only; never load plugin code or grant permissions here. */
export function resolveInstallPlan(
  root: PluginMarketEntry,
  entries: readonly PluginMarketEntry[],
  installed: readonly InstalledCandidate[],
  compatible: (entry: PluginMarketEntry) => boolean,
  bindings: readonly ServiceBindings[] = [],
): PluginInstallPlanItem[] {
  const selected = new Map<string, PluginInstallPlanItem>();
  const visiting = new Set<string>();
  const order: PluginInstallPlanItem[] = [];
  const visit = (
    id: string,
    requiredVersion?: string,
    chosen?: PluginMarketEntry,
  ) => {
    if (visiting.has(id))
      throw new Error(`Circular dependency: ${[...visiting, id].join(" → ")}`);
    const existing = selected.get(id);
    if (existing) {
      if (requiredVersion && existing.manifest.version !== requiredVersion)
        throw new Error(
          `Dependency version conflict: ${id} needs ${requiredVersion}, selected ${existing.manifest.version}`,
        );
      return;
    }
    const current = installed.find((item) => item.manifest.id === id);
    let entry = chosen;
    if (!entry && (!current || current.manifest.version !== requiredVersion)) {
      const matches = entries.filter(
        (item) =>
          item.manifest.id === id &&
          item.manifest.version === requiredVersion &&
          compatible(item) &&
          !hostCompatibilityIssues(item.manifest).length &&
          (!current?.digest ||
            (item.packageName === current.packageName &&
              item.registry === current.registry &&
              (current.source !== "github" ||
                item.github?.repository === current.repository))),
      );
      if (matches.length !== 1)
        throw new Error(
          `Dependency unavailable or ambiguous: ${id}@${requiredVersion}; add its npm package or install the required version`,
        );
      entry = matches[0]!;
    }
    const manifest = entry?.manifest ?? current?.manifest;
    if (!manifest) throw new Error(`Missing dependency: ${id}`);
    if (requiredVersion && manifest.version !== requiredVersion)
      throw new Error(`Dependency version conflict: ${id}@${requiredVersion}`);
    if (
      hostCompatibilityIssues(manifest).length ||
      (entry && !compatible(entry))
    )
      throw new Error(`Incompatible dependency: ${id}`);
    if (
      entry &&
      current?.digest &&
      (current.packageName !== entry.packageName ||
        (current.source === "github" &&
          !entry.url.startsWith("yomni-") &&
          current.repository !== entry.github?.repository) ||
        (current.source === "npm" && Boolean(entry.github)) ||
        (current.registry !== entry.registry &&
          !(
            current.source === "local" &&
            (entry.url.startsWith("yomni-local:") ||
              (entry.url.startsWith("yomni-bundle:") &&
                current.bundleId === root.manifest.id))
          )))
    )
      throw new Error(`Dependency publisher changed: ${id}`);
    if (entry && current && !current.bundled && !current.digest)
      throw new HostError(
        "CONFLICT",
        "plugin-install-directory",
        `A directory import cannot be replaced by a market package: ${id}`,
        false,
      );
    const reuse =
      !!current &&
      isDeepStrictEqual(current.manifest, manifest) &&
      (!entry ||
        (current.archiveSha256 === entry.sha256 &&
          current.packageName === entry.packageName &&
          current.registry === entry.registry));
    const item: PluginInstallPlanItem = {
      manifest,
      action: reuse ? "reuse" : current ? "update" : "install",
      permissions: current?.granted
        ? manifest.permissions.filter(
            (permission) => !current.manifest.permissions.includes(permission),
          )
        : [...manifest.permissions],
      reviewRequired: !(current?.granted && reuse),
      ...(entry ? { entry } : {}),
      ...(current ? { previousVersion: current.manifest.version } : {}),
    };
    selected.set(id, item);
    visiting.add(id);
    for (const dependency of manifest.dependencies ?? [])
      if (!dependency.optional) visit(dependency.id, dependency.version);
    for (const member of manifest.bundle?.members ?? [])
      visit(
        member.id,
        member.version,
        entries.find(
          (entry) =>
            entry.manifest.id === member.id &&
            entry.manifest.version === member.version &&
            entry.url.startsWith("yomni-bundle:"),
        ),
      );
    visiting.delete(id);
    order.push(item);
  };
  visit(root.manifest.id, undefined, root);
  const final = new Map(
    installed.map((item) => [item.manifest.id, item.manifest]),
  );
  for (const item of order) final.set(item.manifest.id, item.manifest);
  // Prevent an update from breaking already installed consumers, even if disabled.
  for (const manifest of final.values()) {
    for (const member of manifest.bundle?.members ?? [])
      if (
        (selected.has(manifest.id) || selected.has(member.id)) &&
        final.get(member.id)?.version !== member.version
      )
        throw new Error(
          `Update would break bundle ${manifest.id}: ${member.id}@${member.version} required`,
        );
    for (const dependency of manifest.dependencies ?? []) {
      if (dependency.optional || !selected.has(dependency.id)) continue;
      if (final.get(dependency.id)?.version !== dependency.version)
        throw new Error(
          `Update would break ${manifest.id}: ${dependency.id}@${dependency.version} required`,
        );
    }
    for (const scope of bindings)
      for (const [alias, requirement] of Object.entries(
        manifest.consumes ?? {},
      )) {
        if (requirement.optional) continue;
        const binding = scope[manifest.id]?.[alias];
        if (
          !binding ||
          (!selected.has(binding.provider) && !selected.has(manifest.id))
        )
          continue;
        const service = final.get(binding.provider)?.provides?.[
          binding.service
        ];
        if (
          !service ||
          service.contract !== requirement.contract ||
          service.apiVersion !== requirement.apiVersion ||
          (service.transport ?? "clone") !== (requirement.transport ?? "clone")
        )
          throw new Error(
            `Service interface incompatible: ${manifest.id}.${alias}`,
          );
      }
  }
  return order;
}
