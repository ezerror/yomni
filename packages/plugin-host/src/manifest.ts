import { promptSectionsSchema } from "./prompt-sections-schema";
import { connectorDefinitionSchema } from "./connector-schema";
import { isHostNamespace } from "./host-namespace";
import { z } from "zod";
import { declarationsSchema } from "./declarations-schema";
import {
  CLIPBOARD_COMMAND_DEFINITIONS,
  CONNECTION_TASK_COMMAND_DEFINITIONS,
  PUBLIC_COMMAND_DEFINITIONS,
  FRONTEND_COMMAND_DEFINITIONS,
  FILE_COMMAND_DEFINITIONS,
  PROCESS_COMMAND_DEFINITIONS,
} from "@yomni/contracts";
import { configSchema } from "./config";
import { PLUGIN_API_VERSION, type PluginManifest } from "@yomni/contracts";

// Permission IDs are stable across provider implementations; the runtime
// resolves the one declared owner independently from its plugin ID.
const permissionSchema = z.string().regex(/^[a-z][a-z0-9.-]*$/);
const componentReference = z
  .object({ module: z.string().min(1), export: z.string().trim().min(1) })
  .strict();

const locales = z.record(
  z.string(),
  z
    .object({
      name: z.string().optional(),
      title: z.string().optional(),
      description: z.string().optional(),
    })
    .strict(),
);
const themeColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const themePalette = z
  .object({
    accent: themeColor,
    page: themeColor,
    card: themeColor,
    control: themeColor,
    ink: themeColor,
    muted: themeColor,
    line: themeColor,
    soft: themeColor,
    sidebar: themeColor.optional(),
    sidebarActive: themeColor.optional(),
    project: themeColor.optional(),
    chatTint: themeColor.optional(),
    thinking: themeColor.optional(),
    tool: themeColor.optional(),
    settings: themeColor.optional(),
  })
  .strict();
const manifestSchema = z.object({
  bundle: z
    .object({
      members: z
        .array(
          z
            .object({
              id: z.string().regex(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/),
              version: z
                .string()
                .regex(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/),
              packageName: z
                .string()
                .regex(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/)
                .optional(),
            })
            .strict(),
        )
        .min(1),
    })
    .strict()
    .optional(),
  connectors: z.array(connectorDefinitionSchema).optional(),
  declarations: declarationsSchema.optional(),
  workspaceTargets: z
    .array(z.enum(["local", "ssh"]))
    .min(1)
    .optional(),
  hostInjection: z
    .object({
      frontend: z.string().regex(/^[a-z][a-z0-9-]*$/),
      script: z
        .string()
        .regex(/^[a-zA-Z0-9._/-]+\.js$/)
        .refine((value) => !value.includes("..") && !value.startsWith("/"))
        .optional(),
      stylesheet: z
        .string()
        .regex(/^[a-zA-Z0-9._/-]+\.css$/)
        .refine((value) => !value.includes("..") && !value.startsWith("/"))
        .optional(),
    })
    .strict()
    .refine(
      (value) => !!(value.script || value.stylesheet),
      "Host injection needs a script or stylesheet",
    )
    .optional(),
  theme: z
    .object({
      light: themePalette.optional(),
      dark: themePalette.optional(),
      chatBackground: z
        .object({
          frontend: z.string().regex(/^[a-z][a-z0-9-]*$/),
          asset: z
            .string()
            .regex(/^[a-zA-Z0-9._/-]+\.(?:png|jpg|jpeg|webp)$/)
            .refine((value) => !value.includes("..") && !value.startsWith("/")),
        })
        .strict()
        .optional(),
      components: z
        .object({
          radius: z.number().min(0),
          borderWidth: z.number().min(0),
          surface: z.enum(["flat", "raised", "glass"]),
        })
        .strict(),
    })
    .strict()
    .refine(
      (value) => !!(value.light || value.dark),
      "A theme must provide a light or dark palette",
    )
    .optional(),
  promptSections: promptSectionsSchema.optional(),
  extensions: z
    .array(
      z.enum([
        "yomni.ui.panel",
        "yomni.ui.workbench",
        "yomni.conversation.before-composer",
        "yomni.conversation.header",
        "yomni.conversation.composer",
        "yomni.conversation.composer.dock",
        "yomni.sidebar.footer.action",
        "yomni.settings.general.item",
        "yomni.settings.theme.item",
        "yomni.conversation.welcome.hero",
        "yomni.conversation.welcome.context",
        "yomni.conversation.welcome.body",
        "yomni.composer.environment",
        "yomni.conversation.stage",
        "yomni.window.overlay",
        "yomni.tool.result",
        "yomni.tool.approval",
        "yomni.ui.settings",
      ]),
    )
    .refine(
      (values) => new Set(values).size === values.length,
      "Duplicate extension declaration",
    )
    .optional(),
  contributions: z
    .array(
      z.enum([
        "commands",
        "capabilities",
        "providers",
        "permissions",
        "kinds",
        "slots",
        "slotContributions",
        "composer",
        "services",
        "openers",
        "translations",
        "runChanges",
        "contextProviders",
        "promptPolicy",
        "promptEditor",
        "runCompleted",
        "observationSchedule",
        "sessionDeleted",
        "validateSkillSource",
        "toolHooks",
        "runHooks",
      ]),
    )
    .refine(
      (values) => new Set(values).size === values.length,
      "Duplicate contribution declaration",
    )
    .optional(),
  icon: z
    .string()
    .regex(/^(?:[a-z][a-z-]*|data:image\/(?:png|webp);base64,[A-Za-z0-9+/=]+)$/)
    .optional(),
  banner: z
    .string()
    .regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/)
    .optional(),
  settings: z
    .object({
      renderMode: z.literal("host-injection").optional(),
      waitForReady: z.boolean().optional(),
      width: z.enum(["standard", "wide"]).optional(),
      title: z.string().min(1),
      frontend: z.string().min(1),
      locales: locales.optional(),
    })
    .strict()
    .optional(),
  config: configSchema.optional(),
  frontends: z
    .record(
      z.string().regex(/^[a-z][a-z0-9-]*$/),
      z
        .object({
          root: z
            .string()
            .min(1)
            .refine(
              (value) => !value.includes("..") && !/^[\\/]|:/.test(value),
            ),
          entry: z
            .string()
            .min(1)
            .refine(
              (value) =>
                value.endsWith(".html") &&
                !value.includes("..") &&
                !/^[\\/]|:/.test(value),
            ),
        })
        .strict(),
    )
    .optional(),
  httpRoutes: z
    .array(
      z
        .object({
          frontend: z.string().min(1),
          path: z
            .string()
            .regex(/^[a-z][a-z0-9/-]*$/)
            .refine(
              (value) =>
                !value.includes("//") && !value.split("/").includes(".."),
            ),
          method: z.enum(["GET", "POST"]),
          service: z.string().min(1),
          operation: z.string().min(1),
        })
        .strict(),
    )
    .optional(),
  hostRenderers: z
    .record(
      z.string().regex(/^[a-z][a-z0-9-]*$/),
      z
        .object({
          root: z
            .string()
            .min(1)
            .refine(
              (value) => !value.includes("..") && !/^[\\/]|:/.test(value),
            ),
          entry: z
            .string()
            .min(1)
            .refine(
              (value) =>
                value.endsWith(".js") &&
                !value.includes("..") &&
                !/^[\\/]|:/.test(value),
            ),
        })
        .strict(),
    )
    .optional(),
  locales: locales.optional(),
  kind: z.enum(["plugin", "skill"]).optional(),
  author: z.string().optional(),
  category: z.string().optional(),
  skills: z
    .array(
      z.object({
        invocationId: z.string().min(1).optional(),
        allowedTools: z.array(z.string().min(1)).optional(),
        sourceValidation: z
          .object({
            pluginId: z.string().min(1),
            reference: z.string().min(1),
          })
          .strict()
          .optional(),
        id: z.string().min(1),
        name: z.string().min(1),
        locales: locales.optional(),
        description: z.string(),
      }),
    )
    .optional(),
  tools: z
    .array(
      z.object({
        loadingMode: z.enum(["resident", "on-demand"]).optional(),
        id: z
          .string()
          .regex(
            /^[a-zA-Z0-9_]+$/,
            "Tool IDs allow letters, digits and underscores only",
          ),
        presentation: z
          .object({
            icon: z.enum([
              "globe",
              "search",
              "file",
              "folder",
              "edit",
              "terminal",
              "list",
              "message",
              "mouse",
              "camera",
              "code",
              "clock",
              "keyboard",
              "upload",
              "arrow",
              "tabs",
              "close",
            ]),
            tone: z.enum(["blue", "teal", "violet", "amber", "rose", "slate"]),
            kind: z.enum([
              "web",
              "search",
              "file",
              "edit",
              "terminal",
              "tasks",
              "question",
              "browser",
            ]),
            targets: z.array(z.string()).optional(),
            metrics: z
              .array(
                z.object({
                  path: z.string(),
                  label: z.string(),
                  labelEn: z.string().optional(),
                  format: z.enum(["count", "chars", "number", "ms"]).optional(),
                }),
              )
              .optional(),
          })
          .optional(),
        title: z.string(),
        locales: locales.optional(),
        description: z.string(),
        inputSchema: z.record(z.unknown()),
        requiredPermissions: z.array(permissionSchema),
        approvalGroup: z.string().min(1).optional(),
        publicWebRead: z.enum(["search", "page"]).optional(),
        officeApproval: z.union([z.literal("run-file"), z.object({ sessionActions: z.array(z.string().min(1)).min(1) }).strict()]).optional(),
        approvalReadOnly: z.union([z.literal(true), z.array(z.string().min(1)).min(1)]).optional(),
        executionKind: z.enum(["operation", "interaction"]).optional(),
        contextCategory: z
          .enum(["tools", "agents", "mcp", "skills"])
          .optional(),
        concurrency: z.literal("independent-read").optional(),
        workspaceEffects: z.enum(["none", "input"]).optional(),
      }),
    )
    .optional(),
  requiresHost: z
    .record(
      z.string().regex(/^[a-zA-Z][a-zA-Z0-9.-]*$/),
      z.number().int().positive(),
    )
    .optional(),
  apiVersion: z.literal(PLUGIN_API_VERSION),
  id: z
    .string()
    .regex(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/)
    .refine((id) => !isHostNamespace(id), "Host namespace is reserved")
    .refine((id) => !["constructor", "prototype"].includes(id)),
  name: z.string().min(1),
  version: z.string().min(1),
  description: z.string().optional(),
  main: z.string().optional().default(""),
  declarativeUi: z.literal(true).optional(),
  lightweight: z
    .object({ frontend: z.string().min(1) })
    .strict()
    .optional(),
  permissions: z.array(permissionSchema).default([]),
  optionalPermissions: z
    .array(permissionSchema)
    .refine(
      (values) => new Set(values).size === values.length,
      "Optional permissions must be unique",
    )
    .optional(),
  dependencies: z
    .array(
      z.object({
        id: z.string().min(1),
        version: z.string().min(1),
        optional: z.boolean().optional(),
      }),
    )
    .optional(),
  consumes: z
    .record(
      z
        .object({
          apiVersion: z.number().int().positive(),
          optional: z.boolean().optional(),
          contract: z.string().regex(/^[a-z][a-z0-9.-]*$/),
          transport: z.enum(["clone", "reference"]).optional(),
          autoBind: z.boolean().optional(),
          bindingMode: z.literal("dynamic").optional(),
          activation: z.literal("on-demand").optional(),
        })
        .strict()
        .refine(
          (value) =>
            value.bindingMode !== "dynamic" ||
            (value.optional === true && value.autoBind === true),
          {
            message: "Dynamic services require optional automatic binding",
            path: ["bindingMode"],
          },
        )
        .refine(
          (value) => !value.activation || value.bindingMode === "dynamic",
          {
            message: "On-demand service activation requires dynamic binding",
            path: ["activation"],
          },
        ),
    )
    .optional(),
  provides: z
    .record(
      z
        .object({
          contract: z.string().regex(/^[a-z][a-z0-9.-]*$/),
          apiVersion: z.number().int().positive(),
          transport: z.enum(["clone", "reference"]).optional(),
        })
        .strict(),
    )
    .optional(),
});

/** Formal npm declarations reuse the same contribution and permission schemas. */
export const pluginPackageDeclarationSchema = manifestSchema
  .omit({
    id: true,
    apiVersion: true,
    name: true,
    version: true,
    description: true,
    main: true,
    kind: true,
    lightweight: true,
  })
  .extend({
    title: z.string().trim().min(1),
    frontend: z
      .string()
      .regex(/^[a-z][a-z0-9-]*$/)
      .optional(),
  })
  .strict();

export function parsePluginManifest(input: unknown): PluginManifest {
  if (
    input &&
    typeof input === "object" &&
    Object.hasOwn(input, "agentGuidance")
  )
    throw new Error(
      "agentGuidance was removed; declare promptSections instead",
    );
  const result = manifestSchema.safeParse(input);
  if (!result.success) {
    // Future contract declarations must still be rejected, but should not leak
    // Zod's enum inventory to someone installing a newer plugin on an older host.
    const unsupported = result.error.issues.filter(
      (issue) =>
        (issue.code === "invalid_enum_value" &&
          (["permissions", "extensions", "contributions"].includes(
            String(issue.path[0]),
          ) ||
            issue.path.includes("requiredPermissions"))) ||
        (issue.code === "invalid_literal" && issue.path[0] === "apiVersion"),
    );
    if (unsupported.length) {
      const details = unsupported.map((issue) => {
        const received = "received" in issue ? issue.received : undefined;
        return `${issue.path.join(".")}: ${String(received).slice(0, 120)}`;
      });
      throw new Error(
        `插件与当前 Yomni 不兼容：当前宿主不支持以下声明：${details.join("；")}。请升级 Yomni 后重试；如果刚刚更新过，请完全退出并重新启动。若最新版仍不支持，请联系插件作者检查兼容性声明。`,
      );
    }
    throw new Error(
      `插件清单格式无效，请联系插件作者修复：${result.error.issues
        .map((issue) => issue.path.join(".") || "yomni-manifest.json")
        .join("、")}。`,
    );
  }
  let parsed = result.data as PluginManifest;
  if (parsed.bundle) {
    const members = parsed.bundle.members;
    if (
      new Set(members.map((member) => member.id)).size !== members.length ||
      members.some((member) => member.id === parsed.id)
    )
      throw new Error(
        "Bundle members must have distinct identities other than the bundle itself",
      );
    if (
      parsed.main ||
      parsed.lightweight ||
      parsed.declarativeUi ||
      parsed.permissions.length ||
      parsed.dependencies?.length ||
      parsed.tools?.length ||
      parsed.skills?.length ||
      parsed.connectors?.length ||
      (parsed.declarations && Object.keys(parsed.declarations).length > 0) ||
      parsed.provides ||
      parsed.consumes ||
      parsed.contributions?.length ||
      parsed.extensions?.length ||
      parsed.frontends ||
      parsed.hostInjection ||
      parsed.hostRenderers ||
      parsed.theme ||
      parsed.settings ||
      parsed.config ||
      parsed.httpRoutes?.length ||
      parsed.promptSections?.length
    )
      throw new Error(
        "A bundle declares composition only; executable contributions belong to its members",
      );
    return { ...parsed, declarations: {} };
  }
  if (
    (parsed.optionalPermissions ?? []).some(
      (permission) => !parsed.permissions.includes(permission),
    )
  )
    throw new Error(
      "Optional permissions must be a subset of requested permissions",
    );
  if (parsed.declarativeUi) {
    const slots = parsed.declarations?.consumes?.slots;
    if (!slots?.length)
      throw new Error("Declarative UI requires declared slot components");
    for (const { id, content } of slots) {
      const component = componentReference.safeParse(content.component);
      if (
        !component.success ||
        !Object.hasOwn(parsed.hostRenderers ?? {}, component.data.module) ||
        Object.hasOwn(parsed.frontends ?? {}, component.data.module) ||
        Object.hasOwn(content, "renderer") ||
        Object.hasOwn(content, "frontend")
      )
        throw new Error(
          "Declarative UI requires a declared host-renderer component: " + id,
        );
    }
  }
  const connectorIds = new Set<string>();
  const connectorTools = new Set<string>();
  for (const connector of parsed.connectors ?? []) {
    if (connectorIds.has(connector.id))
      throw new Error("Duplicate connector ID");
    connectorIds.add(connector.id);
    if (connector.connection.type === "native") {
      for (const id of connector.connection.toolIds) {
        if (!parsed.tools?.some((tool) => tool.id === id))
          throw new Error(
            "Connector tools must be declared by the owning plugin",
          );
        if (connectorTools.has(id))
          throw new Error("Tool belongs to more than one connector");
        connectorTools.add(id);
      }
    } else if (
      !parsed.permissions.includes(
        connector.connection.config.command
          ? "yomni.process.spawn"
          : "yomni.network.fetch",
      )
    ) {
      throw new Error("Connector transport requires its plugin permission");
    }
  }
  if (parsed.declarations) {
    const own = parsed.declarations.provides;
    const access = own?.access ?? [];
    if (new Set(access.map((entry) => entry.id)).size !== access.length)
      throw new Error("Duplicate access declaration");
    for (const entry of access) {
      const target = entry.target;
      if (!entry.id.startsWith(parsed.id + "."))
        throw new Error("Access namespace is not owned by plugin");
      if (
        target.kind === "command" &&
        !own?.commands?.some((command) => command.id === target.id)
      )
        throw new Error("Access target command is not provided by plugin");
      if (
        target.kind === "permission" &&
        !own?.permissions?.some((permission) => permission.id === target.id)
      )
        throw new Error("Access target permission is not provided by plugin");
      if (
        (target.kind === "service-method" || target.kind === "service-event") &&
        !Object.values(parsed.provides ?? {}).some(
          (service) => service.contract === target.contract,
        )
      )
        throw new Error("Access target service is not provided by plugin");
    }
    const usedAccess = parsed.declarations.consumes?.access ?? [];
    if (new Set(usedAccess.map((entry) => entry.id)).size !== usedAccess.length)
      throw new Error("Duplicate access use");
    const ids = new Set((own?.permissions ?? []).map((p) => p.id));
    if (ids.size !== (own?.permissions?.length ?? 0))
      throw new Error("Duplicate permission declaration");
    const requested = (own?.commands ?? []).flatMap(
      (c) => c.requiredPermissions ?? [],
    );
    for (const permission of requested)
      if (!permissionSchema.safeParse(permission).success)
        throw new Error("Unknown declared permission: " + permission);
    const external = (parsed.declarations.consumes?.commands ?? []).flatMap(
      (c) =>
        [
          ...FILE_COMMAND_DEFINITIONS,
          ...PROCESS_COMMAND_DEFINITIONS,
          ...CLIPBOARD_COMMAND_DEFINITIONS,
          ...CONNECTION_TASK_COMMAND_DEFINITIONS,
          ...PUBLIC_COMMAND_DEFINITIONS,
          ...FRONTEND_COMMAND_DEFINITIONS,
        ].find((d) => d.id === c.id)?.requiredPermissions ?? [],
    );
    const categories: NonNullable<PluginManifest["contributions"]>[number][] =
      [];
    if (own?.commands?.length) categories.push("commands");
    if (own?.capabilities?.length) categories.push("capabilities");
    if (own?.providers?.length) categories.push("providers");
    if (own?.permissions?.length) categories.push("permissions");
    if (own?.slots?.length) categories.push("slots");
    if (own?.kinds?.length) categories.push("kinds");
    if (parsed.declarations.consumes?.slots?.length)
      categories.push("slotContributions");
    const uiSlots = (own?.ui ?? []).map(
      (ui) => manifestSchema.shape.extensions.parse([ui.slot])![0]!,
    );
    parsed = {
      ...parsed,
      permissions: [
        ...new Set([...parsed.permissions, ...requested, ...external]),
      ],
      contributions: [
        ...new Set([...(parsed.contributions ?? []), ...categories]),
      ],
      extensions: [...new Set([...(parsed.extensions ?? []), ...uiSlots])],
    };
  }
  for (const name of Object.keys(parsed.consumes ?? {})) {
    if (!/^[a-z][a-zA-Z0-9_]*$/.test(name))
      throw new Error("Invalid service alias: " + name);
  }
  if (parsed.lightweight) {
    if (!Object.hasOwn(parsed.frontends ?? {}, parsed.lightweight.frontend))
      throw new Error("Lightweight panel frontend must be declared");
    if (
      parsed.main ||
      parsed.kind === "skill" ||
      parsed.hostInjection ||
      parsed.hostRenderers ||
      parsed.tools?.length ||
      parsed.connectors?.length ||
      parsed.skills?.length ||
      parsed.contributions?.some(
        (kind) =>
          kind !== "slotContributions" ||
          !parsed.declarations?.consumes?.slots?.length,
      ) ||
      (parsed.declarations?.consumes?.slots?.length &&
        (parsed.declarations.consumes.slots.length !== 1 ||
          !parsed.declarations.consumes.slots.every(
            (slot) =>
              "slot" in slot.target && slot.id === slot.content.renderer,
          ))) ||
      parsed.provides ||
      parsed.httpRoutes?.length ||
      parsed.settings ||
      parsed.theme ||
      parsed.extensions?.some((slot) => slot !== "yomni.ui.panel")
    )
      throw new Error(
        "Lightweight panels cannot declare backend contributions",
      );
    if (
      Object.values(parsed.consumes ?? {}).some(
        (service) => service.transport === "reference",
      )
    )
      throw new Error("Lightweight panels can only consume clone services");
    return parsed.declarations?.consumes?.slots?.length
      ? parsed
      : { ...parsed, extensions: ["yomni.ui.panel"] };
  }
  if (!parsed.main) throw new Error("Plugin entry required");
  if (parsed.hostInjection) {
    if (!parsed.permissions.includes("yomni.host.inject"))
      throw new Error("Host injection requires yomni.host.inject permission");
    if (!Object.hasOwn(parsed.frontends ?? {}, parsed.hostInjection.frontend))
      throw new Error("Host injection frontend must be declared");
  }
  if (
    parsed.settings &&
    !Object.hasOwn(parsed.frontends ?? {}, parsed.settings.frontend)
  )
    throw new Error("Settings frontend must be declared");
  if (parsed.settings?.renderMode === "host-injection" && !parsed.hostInjection)
    throw new Error("Host-injected settings require a host injection");
  if (
    parsed.theme?.chatBackground &&
    !Object.hasOwn(parsed.frontends ?? {}, parsed.theme.chatBackground.frontend)
  )
    throw new Error("Theme background frontend must be declared");
  const routes = new Set<string>();
  for (const route of parsed.httpRoutes ?? []) {
    if (
      !Object.hasOwn(parsed.frontends ?? {}, route.frontend) ||
      !Object.hasOwn(parsed.consumes ?? {}, route.service)
    )
      throw new Error(
        "HTTP route requires a frontend and consumed service alias",
      );
    const key = `${route.frontend}:${route.method}:${route.path}`;
    if (routes.has(key)) throw new Error("Duplicate HTTP route");
    routes.add(key);
  }
  for (const name of Object.keys(parsed.provides ?? {}))
    if (!name.startsWith(parsed.id + ".") || name === parsed.id + ".")
      throw new Error("Provided service must be owned by the plugin: " + name);
  return parsed;
}
