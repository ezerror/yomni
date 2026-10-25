import {
  BUILTIN_ACCESS_DEFINITIONS,
  BUILTIN_ACCESS_PROVIDER,
  type PluginAccessDefinition,
  type PluginManifest,
  type PluginStatus,
} from "@anypal/contracts";

export type AccessEffect = PluginAccessDefinition["effect"] | "unspecified";
export type AccessState =
  | "not-requested"
  | "review"
  | "inactive"
  | "provider-inactive"
  | "provider-missing"
  | "provider-ready"
  | "active";

export interface AccessRow {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly effect: AccessEffect;
  readonly scope?: PluginAccessDefinition["scope"] | undefined;
  readonly providerId?: string | undefined;
  readonly providerName: string;
  readonly reason?: string | undefined;
  readonly requested: boolean;
  readonly state: AccessState;
  readonly technicalTarget?: string | undefined;
  readonly commandVisibility?: "public" | "private" | undefined;
}

interface PublishedAccess {
  readonly definition: PluginAccessDefinition;
  readonly providerId: string;
  readonly providerName: string;
  readonly availability: "ready" | "disabled" | "missing";
}

function statusFor(
  requested: boolean,
  consumer: PluginStatus | undefined,
  availability: PublishedAccess["availability"] | undefined,
  kind?: PluginAccessDefinition["target"]["kind"],
): AccessState {
  if (!requested) return "not-requested";
  if (!consumer) return "review";
  if (!consumer.granted) return "review";
  if (!consumer.effectiveEnabled) return "inactive";
  if (!availability || availability === "missing") return "provider-missing";
  if (availability === "disabled") return "provider-inactive";
  return kind === "permission" ? "active" : "provider-ready";
}

const availabilityOf = (
  status?: PluginStatus,
): PublishedAccess["availability"] =>
  !status ? "missing" : status.effectiveEnabled ? "ready" : "disabled";

function targetLabel(definition: PluginAccessDefinition): string {
  const target = definition.target;
  if (target.kind === "permission" || target.kind === "command")
    return target.id;
  return `${target.contract}.${target.operation}`;
}

/** Projects provider declarations and a consumer's request through one model. */
export function collectPluginAccess(
  manifest: PluginManifest,
  installed: readonly PluginStatus[],
  consumer?: PluginStatus,
  locale = "en",
  available: readonly PluginManifest[] = [],
): {
  requested: readonly AccessRow[];
  catalog: readonly AccessRow[];
  provided: readonly AccessRow[];
} {
  const published: PublishedAccess[] = BUILTIN_ACCESS_DEFINITIONS.map(
    (definition) => ({
      definition,
      providerId: BUILTIN_ACCESS_PROVIDER.id,
      providerName: BUILTIN_ACCESS_PROVIDER.name,
      availability: "ready",
    }),
  );
  const manifests = new Map<
    string,
    { manifest: PluginManifest; status?: PluginStatus }
  >();
  for (const status of installed)
    manifests.set(status.manifest.id, { manifest: status.manifest, status });
  for (const source of available)
    manifests.set(source.id, { manifest: source });
  manifests.set(
    manifest.id,
    consumer ? { manifest, status: consumer } : { manifest },
  );
  for (const { manifest: source, status } of manifests.values())
    for (const definition of source.declarations?.provides?.access ?? [])
      published.push({
        definition,
        providerId: source.id,
        providerName: source.name,
        availability: availabilityOf(status),
      });
  const byId = new Map(published.map((entry) => [entry.definition.id, entry]));
  const byPermission = new Map(
    published.flatMap((entry) =>
      entry.definition.target.kind === "permission"
        ? [[entry.definition.target.id, entry] as const]
        : [],
    ),
  );
  const byCommand = new Map(
    published.flatMap((entry) =>
      entry.definition.target.kind === "command"
        ? [[entry.definition.target.id, entry] as const]
        : [],
    ),
  );
  const rows = new Map<string, AccessRow>();
  const toRow = (
    entry: PublishedAccess,
    requested: boolean,
    reason?: string,
  ): AccessRow => ({
    id: entry.definition.id,
    title:
      entry.definition.locales?.[locale.startsWith("zh") ? "zh" : locale]
        ?.title ?? entry.definition.title,
    description:
      entry.definition.locales?.[locale.startsWith("zh") ? "zh" : locale]
        ?.description ?? entry.definition.description,
    effect: entry.definition.effect,
    scope: entry.definition.scope,
    providerId: entry.providerId,
    providerName: entry.providerName,
    reason,
    requested,
    state: statusFor(
      requested,
      consumer,
      entry.availability,
      entry.definition.target.kind,
    ),
    technicalTarget: targetLabel(entry.definition),
  });
  for (const permission of manifest.permissions) {
    const entry = byPermission.get(permission);
    if (entry) rows.set(entry.definition.id, toRow(entry, true));
    else {
      const source = [...manifests.values()].find(({ manifest: item }) =>
        item.declarations?.provides?.permissions?.some(
          (definition) => definition.id === permission,
        ),
      );
      const definition =
        source?.manifest.declarations?.provides?.permissions?.find(
          (item) => item.id === permission,
        );
      rows.set(permission, {
        id: permission,
        title:
          definition?.title ??
          (locale.startsWith("zh") ? "其他权限" : "Other permission"),
        description:
          definition?.description ??
          (locale.startsWith("zh")
            ? "此权限尚无操作说明。"
            : "This permission has no published access description."),
        effect: "unspecified",
        scope: definition?.scope,
        providerId: source?.manifest.id,
        providerName:
          source?.manifest.name ??
          (locale.startsWith("zh") ? "其他插件" : "Other plugin"),
        requested: true,
        state: statusFor(
          true,
          consumer,
          source ? availabilityOf(source.status) : undefined,
          "permission",
        ),
        technicalTarget: permission,
      });
    }
  }
  for (const use of manifest.declarations?.consumes?.access ?? []) {
    const entry = byId.get(use.id);
    if (entry) rows.set(use.id, toRow(entry, true, use.reason));
    else
      rows.set(use.id, {
        id: use.id,
        title: locale.startsWith("zh")
          ? "尚未找到的插件操作"
          : "Unresolved plugin operation",
        description: use.reason,
        effect: "unspecified",
        providerName: locale.startsWith("zh") ? "其他插件" : "Other plugin",
        reason: use.reason,
        requested: true,
        state: statusFor(true, consumer, undefined),
        technicalTarget: use.id,
      });
  }
  for (const use of manifest.declarations?.consumes?.commands ?? []) {
    if (rows.has(use.id)) continue;
    const entry = byCommand.get(use.id);
    if (entry) rows.set(entry.definition.id, toRow(entry, true, use.reason));
    else {
      const source = [...manifests.values()].find(({ manifest: item }) =>
        item.declarations?.provides?.commands?.some(
          (command) => command.id === use.id,
        ),
      );
      const command = source?.manifest.declarations?.provides?.commands?.find(
        (item) => item.id === use.id,
      );
      rows.set(use.id, {
        id: use.id,
        title:
          command?.title ??
          (locale.startsWith("zh") ? "插件命令" : "Plugin command"),
        description: use.reason,
        effect: command?.readOnly === true ? "read" : "unspecified",
        providerId: source?.manifest.id,
        providerName:
          source?.manifest.name ??
          (locale.startsWith("zh") ? "其他插件" : "Other plugin"),
        reason: use.reason,
        requested: true,
        state: statusFor(
          true,
          consumer,
          source && command ? availabilityOf(source.status) : undefined,
          "command",
        ),
        technicalTarget: use.id,
      });
    }
  }
  for (const [alias, requirement] of Object.entries(manifest.consumes ?? {})) {
    const provider = [...manifests.values()].find(({ manifest: source }) =>
      Object.values(source.provides ?? {}).some(
        (service) => service.contract === requirement.contract,
      ),
    );
    rows.set(`service:${alias}`, {
      id: `service:${alias}`,
      title: locale.startsWith("zh") ? "插件服务访问" : "Plugin service access",
      description: locale.startsWith("zh")
        ? "此插件依赖一项服务；清单未完整列出具体读写操作。"
        : "The plugin depends on a service without a complete operation-level description.",
      effect: "unspecified",
      providerId: provider?.manifest.id,
      providerName:
        provider?.manifest.name ??
        (locale.startsWith("zh") ? "其他插件" : "Other plugin"),
      requested: true,
      state: statusFor(
        true,
        consumer,
        provider ? availabilityOf(provider.status) : undefined,
        "service-method",
      ),
      technicalTarget: requirement.contract,
    });
  }
  const describedCommands = new Set(
    published.flatMap((entry) =>
      entry.definition.target.kind === "command"
        ? [entry.definition.id, entry.definition.target.id]
        : [entry.definition.id],
    ),
  );
  const registeredCommands: AccessRow[] = [...manifests.values()].flatMap(
    ({ manifest: source, status }) =>
      (source.declarations?.provides?.commands ?? [])
        .filter((command) => !describedCommands.has(command.id))
        .map((command) => ({
          id: command.id,
          title: command.title,
          description: locale.startsWith("zh")
            ? "已注册此命令，尚未声明具体数据效果。"
            : "Registered command without a declared data effect.",
          effect: "unspecified" as const,
          providerId: source.id,
          providerName: source.name,
          requested: false,
          state: "not-requested" as const,
          technicalTarget: command.id,
          commandVisibility: command.visibility ?? "private",
        })),
  );
  return {
    requested: [...rows.values()],
    catalog: [
      ...published.map(
        (entry) => rows.get(entry.definition.id) ?? toRow(entry, false),
      ),
      ...registeredCommands
        .filter((row) => row.commandVisibility === "public")
        .map((row) => rows.get(row.id) ?? row),
    ],
    provided: [
      ...published
        .filter((entry) => entry.providerId === manifest.id)
        .map((entry) => toRow(entry, false)),
      ...registeredCommands.filter((row) => row.providerId === manifest.id),
    ],
  };
}
