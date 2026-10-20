import { promptSectionsSchema } from "./prompt-sections-schema";
import { isHostNamespace } from "./host-namespace";
import { z } from "zod";
import { declarationsSchema } from "./declarations-schema";
import {
  CLIPBOARD_COMMAND_DEFINITIONS,
  FILE_COMMAND_DEFINITIONS,
  PROCESS_COMMAND_DEFINITIONS,
} from "@modera/contracts";
import { configSchema } from "./config";
import { serviceOwner } from "./service-registry";
import { PLUGIN_API_VERSION, type PluginManifest } from "@modera/contracts";

const permissionSchema = z.enum([
  "clipboard.write",
  "fs.read",
  "fs.write",
  "desktop.windows",
  "host.inject",
  "prompts.read",
  "prompts.write",
  "plugins.manage",
  "history.read",
  "runs.observe",
  "tools.intercept",
  "notifications.show",
  "runs.schedule",
  "runs.delegate",
  "models.generate",
  "audio.record",
  "workspace.read",
  "workspace.write",
  "process.spawn",
  "network.fetch",
  "browser.control",
  "storage.read",
  "storage.write",
]);

const locales = z.record(
  z.string().max(30),
  z
    .object({
      name: z.string().max(200).optional(),
      title: z.string().max(200).optional(),
      description: z.string().max(6000).optional(),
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
  declarations: declarationsSchema.optional(),
  workspaceTargets: z
    .array(z.enum(["local", "ssh"]))
    .min(1)
    .optional(),
  hostInjection: z
    .object({
      frontend: z.string().regex(/^[a-z][a-z0-9-]{0,50}$/),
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
          frontend: z.string().regex(/^[a-z][a-z0-9-]{0,50}$/),
          asset: z
            .string()
            .regex(/^[a-zA-Z0-9._/-]+\.(?:png|jpg|jpeg|webp)$/)
            .refine((value) => !value.includes("..") && !value.startsWith("/")),
        })
        .strict()
        .optional(),
      components: z
        .object({
          radius: z.number().min(0).max(24),
          borderWidth: z.number().min(0).max(3),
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
        "ui.panel",
        "panel",
        "workbench",
        "conversation.before-composer",
        "conversation.header",
        "conversation.composer",
        "composer.environment",
        "conversation.stage",
        "window.overlay",
        "tool.result",
        "tool.approval",
        "settings",
      ]),
    )
    .max(11)
    .refine(
      (values) =>
        new Set(values.map((value) => (value === "ui.panel" ? "panel" : value)))
          .size === values.length,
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
      ]),
    )
    .max(15)
    .refine(
      (values) => new Set(values).size === values.length,
      "Duplicate contribution declaration",
    )
    .optional(),
  icon: z
    .string()
    .max(65536)
    .regex(
      /^(?:[a-z][a-z-]{0,40}|data:image\/(?:png|webp);base64,[A-Za-z0-9+/=]+)$/,
    )
    .optional(),
  configScope: z.enum(["global", "scoped"]).optional(),
  activationScope: z.enum(["global", "scoped"]).optional(),
  banner: z
    .string()
    .max(196608)
    .regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/)
    .optional(),
  settings: z
    .object({
      group: z.enum(["workspace", "connections", "statistics"]).optional(),
      renderMode: z.literal("host-injection").optional(),
      waitForReady: z.boolean().optional(),
      width: z.enum(["standard", "wide"]).optional(),
      title: z.string().min(1).max(200),
      frontend: z.string().min(1).max(50),
      locales: locales.optional(),
    })
    .strict()
    .optional(),
  config: configSchema.optional(),
  frontends: z
    .record(
      z.string().regex(/^[a-z][a-z0-9-]{0,50}$/),
      z
        .object({
          root: z
            .string()
            .min(1)
            .max(200)
            .refine(
              (value) => !value.includes("..") && !/^[\\/]|:/.test(value),
            ),
          entry: z
            .string()
            .min(1)
            .max(200)
            .refine(
              (value) =>
                value.endsWith(".html") &&
                !value.includes("..") &&
                !/^[\\/]|:/.test(value),
            ),
        })
        .strict(),
    )
    .refine((value) => Object.keys(value).length <= 10)
    .optional(),
  hostRenderers: z
    .record(
      z.string().regex(/^[a-z][a-z0-9-]{0,50}$/),
      z
        .object({
          root: z
            .string()
            .min(1)
            .max(200)
            .refine(
              (value) => !value.includes("..") && !/^[\\/]|:/.test(value),
            ),
          entry: z
            .string()
            .min(1)
            .max(200)
            .refine(
              (value) =>
                value.endsWith(".js") &&
                !value.includes("..") &&
                !/^[\\/]|:/.test(value),
            ),
        })
        .strict(),
    )
    .refine((value) => Object.keys(value).length <= 10)
    .optional(),
  locales: locales.optional(),
  kind: z.enum(["plugin", "skill"]).optional(),
  author: z.string().max(100).optional(),
  category: z.string().max(100).optional(),
  skills: z
    .array(
      z.object({
        invocationId: z.string().min(1).max(500).optional(),
        allowedTools: z.array(z.string().min(1).max(200)).max(100).optional(),
        sourceValidation: z
          .object({
            pluginId: z.string().min(1).max(200),
            reference: z.string().min(1).max(4000),
          })
          .strict()
          .optional(),
        id: z.string().min(1),
        name: z.string().min(1),
        locales: locales.optional(),
        description: z.string(),
      }),
    )
    .max(100)
    .optional(),
  tools: z
    .array(
      z.object({
        id: z
          .string()
          .regex(
            /^[a-zA-Z0-9_]{1,64}$/,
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
            targets: z.array(z.string().max(80)).max(8).optional(),
            metrics: z
              .array(
                z.object({
                  path: z.string().max(80),
                  label: z.string().max(50),
                  labelEn: z.string().max(50).optional(),
                  format: z.enum(["count", "chars", "number", "ms"]).optional(),
                }),
              )
              .max(6)
              .optional(),
          })
          .optional(),
        title: z.string(),
        locales: locales.optional(),
        description: z.string(),
        inputSchema: z.record(z.unknown()),
        requiredPermissions: z.array(permissionSchema),
        approvalGroup: z.string().min(1).max(100).optional(),
        executionKind: z.enum(["operation", "interaction"]).optional(),
        concurrency: z.literal("independent-read").optional(),
      }),
    )
    .max(100)
    .optional(),
  requiresHost: z
    .record(
      z.string().regex(/^[a-zA-Z][a-zA-Z0-9.-]{0,119}$/),
      z.number().int().positive().max(10000),
    )
    .optional(),
  apiVersion: z.literal(PLUGIN_API_VERSION),
  id: z
    .string()
    .max(120)
    .regex(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/)
    .refine((id) => !isHostNamespace(id), "Host namespace is reserved")
    .refine((id) => !["constructor", "prototype"].includes(id)),
  name: z.string().min(1),
  version: z.string().min(1),
  description: z.string().optional(),
  main: z.string().optional().default(""),
  lightweight: z
    .object({ frontend: z.string().min(1).max(100) })
    .strict()
    .optional(),
  permissions: z.array(z.string().min(1).max(120)).default([]),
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
          contract: z
            .string()
            .regex(/^[a-z][a-z0-9.-]{0,119}$/)
            .optional(),
          transport: z.enum(["clone", "reference"]).optional(),
        })
        .strict(),
    )
    .optional(),
  provides: z
    .record(
      z
        .object({
          contract: z.string().regex(/^[a-z][a-z0-9.-]{0,119}$/),
          apiVersion: z.number().int().positive(),
          transport: z.enum(["clone", "reference"]).optional(),
        })
        .strict(),
    )
    .optional(),
});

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
        `插件与当前 Modera 不兼容：当前宿主不支持以下声明：${details.join("；")}。请升级 Modera 后重试；如果刚刚更新过，请完全退出并重新启动。若最新版仍不支持，请联系插件作者检查兼容性声明。`,
      );
    }
    throw new Error(
      `插件清单格式无效，请联系插件作者修复：${result.error.issues
        .map((issue) => issue.path.join(".") || "plugin.json")
        .join("、")}。`,
    );
  }
  let parsed = result.data as PluginManifest;
  const ownPermissionIds = new Set(
    (parsed.declarations?.provides?.permissions ?? []).map((p) => p.id),
  );
  for (const permission of parsed.permissions)
    if (
      !permissionSchema.safeParse(permission).success &&
      !ownPermissionIds.has(permission)
    )
      throw new Error("插件与当前 Modera 不兼容：不支持权限 " + permission);
  if (parsed.declarations) {
    const own = parsed.declarations.provides;
    const ids = new Set((own?.permissions ?? []).map((p) => p.id));
    if (ids.size !== (own?.permissions?.length ?? 0))
      throw new Error("Duplicate permission declaration");
    for (const id of ids)
      if (!id.startsWith(parsed.id + "."))
        throw new Error("Permission namespace is not owned by plugin");
    const requested = (own?.commands ?? []).flatMap(
      (c) => c.requiredPermissions ?? [],
    );
    for (const permission of requested)
      if (
        !permissionSchema.safeParse(permission).success &&
        !ids.has(permission)
      )
        throw new Error("Unknown declared permission: " + permission);
    const external = (parsed.declarations.consumes?.commands ?? []).flatMap(
      (c) =>
        [
          ...FILE_COMMAND_DEFINITIONS,
          ...PROCESS_COMMAND_DEFINITIONS,
          ...CLIPBOARD_COMMAND_DEFINITIONS,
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
  if (parsed.lightweight) {
    if (!Object.hasOwn(parsed.frontends ?? {}, parsed.lightweight.frontend))
      throw new Error("Lightweight panel frontend must be declared");
    if (
      parsed.main ||
      parsed.kind === "skill" ||
      parsed.hostInjection ||
      parsed.hostRenderers ||
      parsed.tools?.length ||
      parsed.skills?.length ||
      parsed.contributions?.length ||
      parsed.provides ||
      parsed.consumes ||
      parsed.settings ||
      parsed.theme ||
      parsed.extensions?.some((slot) => slot !== "panel" && slot !== "ui.panel")
    )
      throw new Error(
        "Lightweight panels cannot declare backend contributions",
      );
    return { ...parsed, extensions: ["panel"] };
  }
  if (!parsed.main) throw new Error("Plugin entry required");
  if (parsed.hostInjection) {
    if (!parsed.permissions.includes("host.inject"))
      throw new Error("Host injection requires host.inject permission");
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
  // Service names are `<owner>.<name>`, and a plugin id may itself contain dots,
  // so the owner is resolved with the same longest-match rule the registry uses
  // at call time — never the text before the first dot.
  for (const [name, requirement] of Object.entries(parsed.consumes ?? {})) {
    if (requirement.contract) {
      if (!/^[a-z][a-zA-Z0-9_]{0,63}$/.test(name))
        throw new Error("Invalid service alias: " + name);
      continue;
    }
    if (!name.includes(".") || name.length > 200)
      throw new Error(`Consumed service must be named <owner>.<name>: ${name}`);
    if (name.startsWith(parsed.id + "."))
      throw new Error(`A plugin cannot consume its own service: ${name}`);
    if (requirement.optional) continue;
    const owner = serviceOwner(
      name,
      (parsed.dependencies ?? []).map((dependency) => dependency.id),
    );
    if (!owner)
      throw new Error(
        `A required service must name its provider in dependencies: ${name}`,
      );
    if ((parsed.dependencies ?? []).find((dep) => dep.id === owner)!.optional)
      throw new Error(
        `A required service needs a non-optional dependency: ${name}`,
      );
  }
  for (const name of Object.keys(parsed.provides ?? {}))
    if (
      !name.startsWith(parsed.id + ".") ||
      name.length > 200 ||
      name === parsed.id + "."
    )
      throw new Error("Provided service must be owned by the plugin: " + name);
  return parsed;
}
