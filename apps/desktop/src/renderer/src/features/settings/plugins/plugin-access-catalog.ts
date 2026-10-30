import {
  BUILTIN_ACCESS_DEFINITIONS,
  BUILTIN_ACCESS_PROVIDER,
  BUILTIN_ACCESS_COMMANDS,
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
  | "binding-required"
  | "active";

export interface AccessRow {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly effect: AccessEffect;
  readonly effects: readonly AccessEffect[];
  readonly group: { readonly id: string; readonly title: string };
  readonly tags: readonly { readonly id: string; readonly title: string }[];
  readonly parameters?: readonly string[];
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
  const zh = locale.startsWith("zh");
  const localized = <T>(
    values: Readonly<Record<string, T>> | undefined,
  ): T | undefined =>
    values?.[locale] ??
    values?.[locale.split("-")[0]!] ??
    (zh ? values?.["zh-CN"] : undefined);
  const providerName = (source: PluginManifest) =>
    localized(source.locales)?.name ?? source.name;
  const fallbackGroup = (source?: PluginManifest) => ({
    id: source?.id ?? "other",
    title: source ? providerName(source) : zh ? "其他能力" : "Other operations",
  });
  const incomplete = (source?: PluginManifest) => ({
    effect: "unspecified" as const,
    effects: ["unspecified"] as readonly AccessEffect[],
    group: fallbackGroup(source),
    tags: [],
  });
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
  for (const source of available) {
    const installedStatus = manifests.get(source.id)?.status;
    manifests.set(source.id, {
      manifest: source,
      ...(installedStatus ? { status: installedStatus } : {}),
    });
  }
  manifests.set(
    manifest.id,
    consumer ? { manifest, status: consumer } : { manifest },
  );
  for (const { manifest: source, status } of manifests.values())
    for (const definition of source.declarations?.provides?.access ?? [])
      published.push({
        definition,
        providerId: source.id,
        providerName: providerName(source),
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
  ): AccessRow => {
    const definition = entry.definition;
    const source = manifests.get(entry.providerId)?.manifest;
    const commandId =
      definition.target.kind === "command" ? definition.target.id : undefined;
    const command = commandId
      ? (
          source?.declarations?.provides?.commands ?? BUILTIN_ACCESS_COMMANDS
        ).find((value) => value.id === commandId)
      : undefined;
    const label = (value: NonNullable<PluginAccessDefinition["group"]>) => ({
      id: value.id,
      title: localized(value.locales)?.title ?? value.title,
    });
    return {
      id: entry.definition.id,
      title: localized(definition.locales)?.title ?? definition.title,
      description:
        localized(definition.locales)?.description ?? definition.description,
      effect: entry.definition.effect,
      effects: [...new Set([definition.effect, ...(definition.effects ?? [])])],
      group: definition.group ? label(definition.group) : fallbackGroup(source),
      tags: (definition.tags ?? []).map(label),
      parameters: Object.keys(
        (command?.inputSchema?.properties ?? {}) as object,
      ),
      commandVisibility: command
        ? (command.visibility ?? "private")
        : undefined,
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
    };
  };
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
        ...incomplete(source?.manifest),
        scope: definition?.scope,
        providerId: source?.manifest.id,
        providerName:
          (source ? providerName(source.manifest) : undefined) ??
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
        ...incomplete(),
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
        ...incomplete(source?.manifest),
        tags:
          command?.readOnly === true
            ? [
                {
                  id: "read-only-mode",
                  title: zh ? "支持只读模式" : "Available in read-only mode",
                },
              ]
            : [],
        commandVisibility: command?.visibility ?? "private",
        parameters: Object.keys(
          (command?.inputSchema?.properties ?? {}) as object,
        ),
        providerId: source?.manifest.id,
        providerName:
          (source ? providerName(source.manifest) : undefined) ??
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
    const candidates = [...manifests.values()].filter(({ manifest: source }) =>
      Object.values(source.provides ?? {}).some(
        (offer) =>
          offer.contract === requirement.contract &&
          offer.apiVersion === requirement.apiVersion &&
          (offer.transport ?? "clone") === (requirement.transport ?? "clone"),
      ),
    );
    const enabled = candidates.filter(
      (candidate) => candidate.status?.effectiveEnabled,
    );
    const eligible = enabled.length ? enabled : candidates;
    const provider = eligible.length === 1 ? eligible[0] : undefined;
    const operations = published.filter(
      ({ definition, providerId }) =>
        provider?.manifest.id === providerId &&
        (definition.target.kind === "service-method" ||
          definition.target.kind === "service-event") &&
        definition.target.contract === requirement.contract,
    );
    if (operations.length) {
      const explicit = operations.filter(({ definition }) =>
        manifest.declarations?.consumes?.access?.some(
          (use) => use.id === definition.id,
        ),
      );
      for (const entry of explicit.length ? explicit : operations)
        if (!rows.has(entry.definition.id))
          rows.set(entry.definition.id, toRow(entry, true));
      continue;
    }
    const ambiguous = eligible.length > 1;
    rows.set(`service:${alias}`, {
      id: `service:${alias}`,
      title: locale.startsWith("zh") ? "插件服务访问" : "Plugin service access",
      description: ambiguous
        ? zh
          ? "有多个兼容的服务提供者，具体操作取决于选择的提供者。"
          : "Several compatible providers are available. Operations depend on the selected provider."
        : provider
          ? zh
            ? "此服务尚无操作说明，请联系插件作者补充声明。"
            : "This service has no operation description. Ask the plugin author to complete its declaration."
          : zh
            ? "尚未找到版本与传输方式兼容的服务提供者。"
            : "No service provider with a compatible version and transport was found.",
      ...incomplete(provider?.manifest),
      ...(ambiguous ? { effects: [] } : {}),
      providerId: provider?.manifest.id,
      providerName:
        (provider ? providerName(provider.manifest) : undefined) ??
        (locale.startsWith("zh") ? "其他插件" : "Other plugin"),
      requested: true,
      state: ambiguous
        ? "binding-required"
        : statusFor(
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
          description: zh
            ? "此版本未提供操作说明，请联系插件作者补充声明。"
            : "This version has no operation description. Ask the plugin author to complete its declaration.",
          ...incomplete(source),
          tags:
            command.readOnly === true
              ? [
                  {
                    id: "read-only-mode",
                    title: zh ? "支持只读模式" : "Available in read-only mode",
                  },
                ]
              : [],
          providerId: source.id,
          providerName: providerName(source),
          requested: false,
          state: "not-requested" as const,
          technicalTarget: command.id,
          commandVisibility: command.visibility ?? "private",
          parameters: Object.keys(
            (command.inputSchema?.properties ?? {}) as object,
          ),
        })),
  );
  return {
    requested: [...rows.values()],
    catalog: [
      ...published
        .map((entry) => rows.get(entry.definition.id) ?? toRow(entry, false))
        .filter((row) => row.commandVisibility !== "private"),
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
