import {
  BUILTIN_ACCESS_DEFINITIONS,
  BUILTIN_ACCESS_PROVIDER,
  BUILTIN_ACCESS_COMMANDS,
  type PluginAccessDefinition,
  type PluginManifest,
  type PluginStatus,
  type PluginServiceConnection,
} from "@yomni/contracts";

export type AccessEffect = PluginAccessDefinition["effect"] | "unspecified";
export type AccessState =
  | "not-requested"
  | "review"
  | "inactive"
  | "provider-inactive"
  | "provider-missing"
  | "provider-ready"
  | "binding-required"
  | "connection-unknown"
  | "active";

export interface AccessRow {
  readonly connection?: PluginServiceConnection | undefined;
  readonly optional?: boolean | undefined;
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
  readonly operationTarget?: string | undefined;
  readonly declaredBy?: readonly string[] | undefined;
  readonly serviceClients?: readonly string[] | undefined;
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
      manifest: consumer ? (installedStatus?.manifest ?? source) : source,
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
  const connectedRows = new Map<string, AccessRow>();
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
      optional:
        requested &&
        definition.target.kind === "permission" &&
        manifest.optionalPermissions?.includes(definition.target.id) === true,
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
        optional: manifest.optionalPermissions?.includes(permission) === true,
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
    const target = entry?.definition.target;
    if (
      target &&
      (target.kind === "service-method" || target.kind === "service-event") &&
      Object.values(manifest.consumes ?? {}).some(
        (requirement) => requirement.contract === target.contract,
      )
    )
      continue;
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
  const requestedConnections = Object.entries(manifest.consumes ?? {}).flatMap(
    ([alias, requirement]) => {
      const connections =
        consumer?.serviceConnections?.filter(
          (item) =>
            item.alias === alias &&
            item.requirement.contract === requirement.contract &&
            item.requirement.apiVersion === requirement.apiVersion &&
            (item.requirement.transport ?? "clone") ===
              (requirement.transport ?? "clone"),
        ) ?? [];
      return (connections.length ? connections : [undefined]).map(
        (connection) => [alias, requirement, connection] as const,
      );
    },
  );
  for (const [alias, requirement, connection] of requestedConnections) {
    const connectionKey =
      connection?.selection === "operation"
        ? `${alias}:${connection.binding!.provider}:${connection.binding!.service}`
        : alias;
    const provider = connection?.binding
      ? manifests.get(connection.binding.provider)
      : undefined;
    const connectionState: AccessState = !consumer
      ? "review"
      : !connection
        ? "connection-unknown"
        : connection.state === "connected" ||
            connection.state === "provider-deferred"
          ? "provider-ready"
          : connection.state === "binding-ambiguous" ||
              connection.state === "binding-missing" ||
              connection.state === "selection-expired"
            ? "binding-required"
            : connection.state === "provider-disabled" ||
                connection.state === "provider-unapproved"
              ? "provider-inactive"
              : connection.state === "consumer-inactive"
                ? !consumer.granted
                  ? "review"
                  : "inactive"
                : "provider-missing";
    // Installation review describes prospective access, never a runtime connection.
    const previewProviders = new Set(
      !consumer
        ? [...manifests.values()]
            .filter(({ manifest: source }) =>
              Object.values(source.provides ?? {}).some(
                (offer) =>
                  offer.contract === requirement.contract &&
                  offer.apiVersion === requirement.apiVersion &&
                  (offer.transport ?? "clone") ===
                    (requirement.transport ?? "clone"),
              ),
            )
            .map(({ manifest: source }) => source.id)
        : [],
    );
    const incompatible =
      connection &&
      [
        "contract-mismatch",
        "version-mismatch",
        "transport-mismatch",
        "service-missing",
      ].includes(connection.state);
    const operations = published.filter(
      ({ definition, providerId }) =>
        !incompatible &&
        (provider?.manifest.id === providerId ||
          previewProviders.has(providerId)) &&
        (definition.target.kind === "service-method" ||
          definition.target.kind === "service-event") &&
        definition.target.contract === requirement.contract,
    );
    if (operations.length) {
      const requests = (manifest.declarations?.consumes?.access ?? []).flatMap(
        (use) => {
          const target = byId.get(use.id)?.definition.target;
          return target &&
            (target.kind === "service-method" ||
              target.kind === "service-event") &&
            target.contract === requirement.contract
            ? [{ use, target }]
            : [];
        },
      );
      const explicit = operations.filter(({ definition }) =>
        requests.some(
          ({ target }) =>
            target.kind === definition.target.kind &&
            target.operation === (definition.target as typeof target).operation,
        ),
      );
      for (const entry of explicit.length ? explicit : operations) {
        const purpose = requests.find(
          ({ target }) =>
            target.kind === entry.definition.target.kind &&
            target.operation ===
              (entry.definition.target as typeof target).operation,
        )?.use.reason;
        const row: AccessRow = {
          ...toRow(entry, true, purpose),
          id: `service:${connectionKey}:${entry.definition.id}`,
          state: connectionState,
          connection,
          operationTarget: targetLabel(entry.definition),
          technicalTarget: `${alias}: ${connection?.binding?.service ?? requirement.contract}`,
        };
        rows.set(row.id, row);
        if (!connectedRows.has(entry.definition.id))
          connectedRows.set(entry.definition.id, row);
      }
      continue;
    }
    rows.set(`service:${connectionKey}`, {
      id: `service:${connectionKey}`,
      title: locale.startsWith("zh") ? "插件服务访问" : "Plugin service access",
      description:
        provider && !incompatible
          ? zh
            ? "此服务尚无操作说明，请联系插件作者补充声明。"
            : "This service has no operation description. Ask the plugin author to complete its declaration."
          : zh
            ? "使用插件提供的服务。"
            : "Use a service provided by a plugin.",
      ...incomplete(provider?.manifest),
      effects: [],
      providerId: connection?.binding?.provider,
      providerName:
        (provider ? providerName(provider.manifest) : undefined) ??
        (consumer && !connection
          ? zh
            ? "连接状态未知"
            : "Connection unknown"
          : connection?.binding
            ? zh
              ? "提供方不可用"
              : "Unavailable provider"
            : zh
              ? "尚未连接"
              : "Not connected"),
      requested: true,
      state: connectionState,
      connection,
      technicalTarget: `${alias}: ${connection?.binding?.service ?? requirement.contract}`,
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
  // A declared dependency is not proof of a call. A live service binding
  // establishes a relationship with that service, not with each method.
  const relationships = (
    id: string,
    target: PluginAccessDefinition["target"],
  ) => {
    if (!consumer) return {};
    const declaredBy = new Set<string>();
    const serviceClients = new Set<string>();
    for (const item of installed) {
      const other = item.manifest;
      if (other.id === manifest.id) continue;
      const uses = other.declarations?.consumes;
      if (
        uses?.access?.some((use) => use.id === id) ||
        (target.kind === "command" &&
          uses?.commands?.some((use) => use.id === target.id)) ||
        (target.kind === "permission" && other.permissions.includes(target.id))
      ) {
        declaredBy.add(providerName(other));
      }
      if (
        (target.kind === "service-method" || target.kind === "service-event") &&
        item.serviceConnections?.some(
          (connection) =>
            connection.state === "connected" &&
            connection.binding?.provider === manifest.id &&
            connection.requirement.contract === target.contract &&
            manifest.provides?.[connection.binding.service]?.contract ===
              target.contract,
        )
      ) {
        serviceClients.add(providerName(other));
      }
    }
    return {
      ...(declaredBy.size ? { declaredBy: [...declaredBy] } : {}),
      ...(serviceClients.size ? { serviceClients: [...serviceClients] } : {}),
    };
  };
  return {
    requested: [...rows.values()],
    catalog: [
      ...published
        .map((entry) => ({
          ...(rows.get(entry.definition.id) ??
            connectedRows.get(entry.definition.id) ??
            toRow(entry, false)),
          id: entry.definition.id,
        }))
        .filter((row) => row.commandVisibility !== "private"),
      ...registeredCommands
        .filter((row) => row.commandVisibility === "public")
        .map((row) => rows.get(row.id) ?? row),
    ],
    provided: [
      ...published
        .filter((entry) => entry.providerId === manifest.id)
        .map((entry) => ({
          ...toRow(entry, false),
          ...relationships(entry.definition.id, entry.definition.target),
        })),
      ...registeredCommands
        .filter((row) => row.providerId === manifest.id)
        .map((row) => ({
          ...row,
          ...relationships(row.id, { kind: "command", id: row.id }),
        })),
    ],
  };
}
