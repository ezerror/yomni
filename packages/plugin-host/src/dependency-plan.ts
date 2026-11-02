import type {
  PluginManifest,
  ServiceBinding,
  ServiceBindings,
} from "@anypal/contracts";
import { platformPermissions } from "./platform-permissions";
import { serviceContractIssue } from "./service-registry";
import { requirePluginDeclarations } from "./declarations";

export type PluginDependencyReason =
  | { readonly kind: "dependency"; readonly version: string }
  | {
      readonly kind: "service";
      readonly alias: string;
      readonly contract: string;
      readonly apiVersion: number;
    }
  | { readonly kind: "permission"; readonly permission: string };

/** Edges point from a consumer to the provider it must retain. */
export interface PluginDependencyEdge {
  readonly consumer: string;
  readonly provider: string;
  readonly reason: PluginDependencyReason;
}

export type PluginDependencyIssueCode =
  | "INVALID_DECLARATIONS"
  | "DUPLICATE_PLUGIN"
  | "MISSING_PLUGIN"
  | "DISABLED_PLUGIN"
  | "DEPENDENCY_VERSION_MISMATCH"
  | "MISSING_BINDING"
  | "MISSING_SERVICE"
  | "CONTRACT_MISMATCH"
  | "VERSION_MISMATCH"
  | "TRANSPORT_MISMATCH"
  | "AMBIGUOUS_SERVICE"
  | "MISSING_PERMISSION_PROVIDER"
  | "AMBIGUOUS_PERMISSION_PROVIDER"
  | "CYCLE"
  | "DEPENDENCY_BLOCKED";

export interface PluginDependencyIssue {
  readonly pluginId: string;
  readonly code: PluginDependencyIssueCode;
  readonly message: string;
  /** Consumer-to-provider path, including the closing edge for a cycle. */
  readonly chain: readonly PluginDependencyEdge[];
  readonly candidates?: readonly string[];
}

export interface PluginDependencyPlan {
  readonly wanted: ReadonlySet<string>;
  readonly bindings: ServiceBindings;
  readonly permissionProviders: Readonly<
    Record<string, Readonly<Record<string, string>>>
  >;
  readonly edges: readonly PluginDependencyEdge[];
  readonly optionalPermissionProviders: Readonly<
    Record<string, Readonly<Record<string, string>>>
  >;
  /** Deterministic provider-first order. Blocked plugins are never included. */
  readonly order: readonly string[];
  readonly issues: readonly PluginDependencyIssue[];
  readonly blocked: ReadonlySet<string>;
}

export interface PluginDependencyImpact {
  readonly affected: readonly string[];
  /** Consumers before providers, using the plan's executable nodes. */
  readonly stopOrder: readonly string[];
  /** A shortest consumer-to-target reason chain for each affected plugin. */
  readonly reasons: ReadonlyMap<string, readonly PluginDependencyEdge[]>;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const edgeKey = (edge: PluginDependencyEdge) =>
  `${edge.consumer}\0${edge.provider}\0${JSON.stringify(edge.reason)}`;

/** Resolve metadata only. No plugin code or registration callback runs here. */
export function resolvePluginDependencyPlan(
  manifests: Iterable<PluginManifest>,
  requested: ReadonlySet<string>,
  selectedBindings: ServiceBindings = {},
): PluginDependencyPlan {
  const wanted = new Set([...requested].sort(compare));
  const catalog = new Map<string, PluginManifest>();
  const issues: PluginDependencyIssue[] = [];
  const edges: PluginDependencyEdge[] = [];
  const bindings: Record<
    string,
    Record<string, ServiceBinding>
  > = Object.create(null);
  const permissionProviders: Record<
    string,
    Record<string, string>
  > = Object.create(null);
  const optionalPermissionProviders: Record<
    string,
    Record<string, string>
  > = Object.create(null);
  const issue = (
    pluginId: string,
    code: PluginDependencyIssueCode,
    message: string,
    chain: readonly PluginDependencyEdge[] = [],
    candidates?: readonly string[],
  ) =>
    issues.push({
      pluginId,
      code,
      message,
      chain,
      ...(candidates ? { candidates } : {}),
    });

  for (const manifest of manifests) {
    if (catalog.has(manifest.id)) {
      if (wanted.has(manifest.id))
        issue(
          manifest.id,
          "DUPLICATE_PLUGIN",
          `Duplicate plugin: ${manifest.id}`,
        );
    } else catalog.set(manifest.id, manifest);
  }
  const providers = [...catalog.values()].sort((a, b) => compare(a.id, b.id));
  const requireProvider = (edge: PluginDependencyEdge) => {
    edges.push(edge);
    if (!catalog.has(edge.provider))
      issue(
        edge.consumer,
        "MISSING_PLUGIN",
        `Missing dependency: ${edge.provider}`,
        [edge],
      );
    else if (!wanted.has(edge.provider))
      issue(
        edge.consumer,
        "DISABLED_PLUGIN",
        `Enable dependency first: ${edge.provider}`,
        [edge],
      );
  };

  for (const id of wanted) {
    const manifest = catalog.get(id);
    if (!manifest) {
      issue(id, "MISSING_PLUGIN", `Missing plugin: ${id}`);
      continue;
    }
    try {
      requirePluginDeclarations(manifest);
    } catch (error) {
      issue(id, "INVALID_DECLARATIONS", String(error));
      continue;
    }
    const resolved = (bindings[id] = Object.assign(
      Object.create(null),
      structuredClone(selectedBindings[id] ?? {}),
    ));
    const permissions = (permissionProviders[id] = Object.create(null));
    const optionalPermissions = (optionalPermissionProviders[id] =
      Object.create(null));
    for (const dependency of [...(manifest.dependencies ?? [])].sort((a, b) =>
      compare(a.id, b.id),
    )) {
      // Optional metadata never creates a mandatory activation/teardown edge.
      if (dependency.optional) continue;
      const edge: PluginDependencyEdge = {
        consumer: id,
        provider: dependency.id,
        reason: { kind: "dependency", version: dependency.version },
      };
      requireProvider(edge);
      const target = catalog.get(dependency.id);
      if (target && target.version !== dependency.version)
        issue(
          id,
          "DEPENDENCY_VERSION_MISMATCH",
          `Dependency version must match exactly: ${dependency.id}@${dependency.version} (installed ${target.version})`,
          [edge],
        );
    }

    for (const permission of [...manifest.permissions].sort(compare)) {
      if (platformPermissions.has(permission)) continue;
      // Match the runtime's ownership rule, including disabled duplicate owners.
      const owners = providers.filter((provider) =>
        provider.declarations?.provides?.permissions?.some(
          (entry) => entry.id === permission,
        ),
      );
      if (owners.length !== 1) {
        if (manifest.optionalPermissions?.includes(permission)) continue;
        issue(
          id,
          owners.length
            ? "AMBIGUOUS_PERMISSION_PROVIDER"
            : "MISSING_PERMISSION_PROVIDER",
          `Permission requires one declared provider: ${permission}`,
          [],
          owners.map((owner) => owner.id),
        );
        continue;
      }
      const owner = owners[0]!.id;
      if (manifest.optionalPermissions?.includes(permission)) {
        optionalPermissions[permission] = owner;
        continue;
      }
      permissions[permission] = owner;
      if (owner !== id)
        requireProvider({
          consumer: id,
          provider: owner,
          reason: { kind: "permission", permission },
        });
    }

    for (const [alias, requirement] of Object.entries(
      manifest.consumes ?? {},
    ).sort(([a], [b]) => compare(a, b))) {
      if (!resolved[alias] && requirement.autoBind) {
        const matches = providers
          .flatMap((provider) =>
            wanted.has(provider.id) &&
            (provider.id !== id || requirement.optional)
              ? Object.entries(provider.provides ?? {})
                  .filter(
                    ([, offer]) => !serviceContractIssue(requirement, offer),
                  )
                  .map(([service]) => ({ provider: provider.id, service }))
              : [],
          )
          .sort((a, b) =>
            compare(
              `${a.provider}\0${a.service}`,
              `${b.provider}\0${b.service}`,
            ),
          );
        if (matches.length === 1) resolved[alias] = matches[0]!;
        else if (matches.length > 1 && !requirement.optional) {
          issue(
            id,
            "AMBIGUOUS_SERVICE",
            `Choose one service binding: ${id}.${alias} (${requirement.contract})`,
            [],
            matches.map((match) => `${match.provider}/${match.service}`),
          );
          continue;
        }
      }
      const binding = resolved[alias];
      // Optional aliases retain selected metadata, but never block the consumer.
      if (requirement.optional) continue;
      if (!binding) {
        issue(
          id,
          "MISSING_BINDING",
          `Missing service binding: ${id}.${alias} (${requirement.contract})`,
        );
        continue;
      }
      const edge: PluginDependencyEdge = {
        consumer: id,
        provider: binding.provider,
        reason: {
          kind: "service",
          alias,
          contract: requirement.contract,
          apiVersion: requirement.apiVersion,
        },
      };
      requireProvider(edge);
      const provider = catalog.get(binding.provider);
      if (!provider) continue;
      const offer = provider.provides?.[binding.service];
      if (!offer) {
        issue(
          id,
          "MISSING_SERVICE",
          `Missing advertised service: ${binding.service}`,
          [edge],
        );
        continue;
      }
      const mismatch = serviceContractIssue(requirement, offer);
      if (mismatch)
        issue(
          id,
          mismatch,
          `Service ${mismatch.toLowerCase().replaceAll("_", " ")}: ${id}.${alias} -> ${binding.service}`,
          [edge],
        );
    }
  }
  edges.sort((a, b) => compare(edgeKey(a), edgeKey(b)));
  const outgoing = new Map<string, PluginDependencyEdge[]>();
  const incoming = new Map<string, PluginDependencyEdge[]>();
  for (const edge of edges) {
    outgoing.set(edge.consumer, [...(outgoing.get(edge.consumer) ?? []), edge]);
    incoming.set(edge.provider, [...(incoming.get(edge.provider) ?? []), edge]);
  }

  // Complete DFS preflight before returning any executable node. Back edges
  // carry the full mixed dependency/service/permission path into diagnostics.
  const visited = new Set<string>();
  const stack: string[] = [];
  const path: PluginDependencyEdge[] = [];
  const postorder: string[] = [];
  const visit = (id: string) => {
    if (visited.has(id)) return;
    visited.add(id);
    stack.push(id);
    for (const edge of outgoing.get(id) ?? []) {
      if (!wanted.has(edge.provider) || !catalog.has(edge.provider)) continue;
      const position = stack.indexOf(edge.provider);
      if (position !== -1) {
        const cycle = [...path.slice(position), edge];
        const description = cycle
          .map(
            (item) =>
              `${item.consumer} --${describeReason(item.reason)}--> ${item.provider}`,
          )
          .join("; ");
        for (const member of new Set(cycle.map((item) => item.consumer))) {
          const start = cycle.findIndex((item) => item.consumer === member);
          issue(member, "CYCLE", `Circular dependency: ${description}`, [
            ...cycle.slice(start),
            ...cycle.slice(0, start),
          ]);
        }
      } else if (!visited.has(edge.provider)) {
        path.push(edge);
        visit(edge.provider);
        path.pop();
      }
    }
    stack.pop();
    postorder.push(id);
  };
  for (const id of wanted) if (catalog.has(id)) visit(id);

  issues.sort((a, b) =>
    compare(
      `${a.pluginId}\0${a.code}\0${a.message}`,
      `${b.pluginId}\0${b.code}\0${b.message}`,
    ),
  );
  const blocked = new Set(issues.map((entry) => entry.pluginId));
  const pending = [...issues];
  for (let index = 0; index < pending.length; index++) {
    const failure = pending[index]!;
    for (const edge of incoming.get(failure.pluginId) ?? []) {
      if (blocked.has(edge.consumer)) continue;
      blocked.add(edge.consumer);
      const propagated: PluginDependencyIssue = {
        pluginId: edge.consumer,
        code: "DEPENDENCY_BLOCKED",
        message: `Dependency unavailable: ${edge.provider}: ${failure.message}`,
        chain: [edge, ...failure.chain],
      };
      issues.push(propagated);
      pending.push(propagated);
    }
  }
  return {
    wanted,
    bindings,
    permissionProviders,
    optionalPermissionProviders,
    edges,
    order: postorder.filter((id) => !blocked.has(id)),
    issues,
    blocked,
  };
}

function describeReason(reason: PluginDependencyReason): string {
  switch (reason.kind) {
    case "dependency":
      return `dependency@${reason.version}`;
    case "service":
      return `service:${reason.alias} (${reason.contract}@${reason.apiVersion})`;
    case "permission":
      return `permission:${reason.permission}`;
  }
}

/** Use the current resolved plan for stop/update previews, never a UI re-derivation. */
export function dependencyImpact(
  plan: PluginDependencyPlan,
  targets: Iterable<string>,
): PluginDependencyImpact {
  const reasons = new Map<string, readonly PluginDependencyEdge[]>();
  const queue = [...new Set(targets)].sort(compare);
  for (const id of queue) reasons.set(id, []);
  const incoming = new Map<string, PluginDependencyEdge[]>();
  for (const edge of plan.edges)
    incoming.set(edge.provider, [...(incoming.get(edge.provider) ?? []), edge]);
  for (let index = 0; index < queue.length; index++) {
    const provider = queue[index]!;
    for (const edge of incoming.get(provider) ?? []) {
      if (reasons.has(edge.consumer)) continue;
      reasons.set(edge.consumer, [edge, ...reasons.get(provider)!]);
      queue.push(edge.consumer);
    }
  }
  return {
    affected: [...reasons.keys()].sort(compare),
    stopOrder: [...plan.order].reverse().filter((id) => reasons.has(id)),
    reasons,
  };
}
