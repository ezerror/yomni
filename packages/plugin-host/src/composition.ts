import { z } from "zod";
import type { PluginConfigField, PluginConfigValues } from "@anypal/contracts";
import { validateConfig } from "./config";

/**
 * Composition resolves one question: which plugins are selected, with what
 * configuration. It is deliberately independent of Electron, the disk and the
 * UI so it can be reasoned about and tested on its own.
 *
 * Layers are merged lowest precedence first. A later layer overrides an earlier
 * one. `null` revokes that layer's own setting, falling back to the layer below
 * (and finally to the field default), which is what lets a project file relax a
 * global choice without restating it.
 */
export const COMPOSITION_LEVELS = [
  "default",
  "global",
  "project",
  "overlay",
] as const;
export type CompositionLevel = (typeof COMPOSITION_LEVELS)[number];
/** Provenance of a resolved value. Reuses the vocabulary config already used. */
export type ValueSource = CompositionLevel;

const entrySchema = z
  .object({
    enabled: z.boolean().nullable().optional(),
    config: z
      .record(
        z.union([
          z.string().max(4000),
          z.number().finite(),
          z.boolean(),
          z.null(),
        ]),
      )
      .optional(),
  })
  .strict();

const documentSchema = z
  .object({
    version: z.literal(1),
    profile: z.string().min(1).max(80).optional(),
    profiles: z
      .record(
        z.string().min(1).max(80),
        z
          .object({
            services: z
              .record(
                z.string().min(1).max(120),
                z.record(
                  z.string().regex(/^[a-z][a-zA-Z0-9_]{0,63}$/),
                  z
                    .object({
                      provider: z.string().min(1).max(120),
                      service: z.string().min(1).max(200),
                    })
                    .strict(),
                ),
              )
              .optional(),
            plugins: z
              .record(z.string().min(1).max(120), entrySchema)
              .optional(),
            skills: z
              .record(
                z.string().min(1).max(500),
                z
                  .object({ enabled: z.boolean().nullable().optional() })
                  .strict(),
              )
              .optional(),
            tools: z
              .record(
                z.string().min(1).max(200),
                z
                  .object({
                    enabled: z.boolean().nullable().optional(),
                    loadingMode: z
                      .enum(["off", "resident", "on-demand"])
                      .nullable()
                      .optional(),
                  })
                  .strict(),
              )
              .optional(),
            toolOwners: z
              .record(
                z.string().min(1).max(200),
                z
                  .object({ enabled: z.boolean().nullable().optional() })
                  .strict(),
              )
              .optional(),
            mcp: z
              .record(
                z.string().min(1).max(200),
                // MCP validates each declaration independently; one malformed server
                // must not invalidate the entire shared configuration layer.
                z
                  .unknown()
                  .transform(
                    (value): Record<string, unknown> =>
                      value &&
                      typeof value === "object" &&
                      !Array.isArray(value)
                        ? (value as Record<string, unknown>)
                        : { invalidEntry: value },
                  ),
              )
              .optional(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();

export type CompositionDocument = z.infer<typeof documentSchema>;
export type CompositionEntry = z.infer<typeof entrySchema>;

export function parseCompositionDocument(input: unknown): CompositionDocument {
  return documentSchema.parse(input);
}

/** One loaded (or failed) source of composition. */
export interface CompositionLayer {
  readonly level: CompositionLevel;
  readonly path: string;
  readonly document?: CompositionDocument;
  /**
   * Config values owned by another store, merged as if this layer had declared
   * them. Scoped config keeps its own revision-checked editor; composition only
   * reads the result so there is a single resolution path.
   */
  readonly config?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly error?: string;
}

export interface ResolvedPluginConfig {
  readonly values: PluginConfigValues;
  readonly inherited: PluginConfigValues;
  readonly overrides: PluginConfigValues;
  readonly sources: Readonly<Record<string, ValueSource>>;
}

export interface ResolvedPlugin {
  /** Desired enablement from the composition, before grant and validity. */
  readonly enabled: boolean;
  readonly enabledSource: ValueSource;
  readonly config: ResolvedPluginConfig;
  /** Non-empty means this entry must not activate. */
  readonly issues: readonly string[];
}

export interface ResolvedComposition {
  readonly serviceBindings?: import("@anypal/contracts").ServiceBindings;
  readonly profile: string;
  readonly layers: readonly {
    readonly level: CompositionLevel;
    readonly path: string;
    readonly loaded: boolean;
    readonly error?: string;
  }[];
  readonly plugins: Readonly<Record<string, ResolvedPlugin>>;
  readonly warnings: readonly {
    readonly level: CompositionLevel;
    readonly message: string;
  }[];
}

interface Stack<T> {
  level: CompositionLevel;
  value: T;
}

/**
 * Revokes the contribution of one level only. `null` in a layer means "this
 * layer abstains", so a layer that never contributed anything changes nothing —
 * it must not strip a value another layer legitimately set.
 */
function revoke<T>(stack: Stack<T>[], level: CompositionLevel): void {
  const index = stack.map((item) => item.level).lastIndexOf(level);
  if (index >= 0) stack.splice(index, 1);
}

/**
 * A project file travels with a repository, so enabling from it is allowed only
 * for a plugin the user has already confirmed. What must never happen is a
 * cloned repository turning on a plugin whose permissions nobody agreed to;
 * re-enabling something already granted adds no capability.
 */
const LEVELS_THAT_MAY_ENABLE: readonly CompositionLevel[] = [
  "default",
  "global",
  "overlay",
];

export function resolveComposition(input: {
  profile: string;
  layers: readonly CompositionLayer[];
  /** Every discovered plugin id, so the result covers plugins no layer names. */
  known: readonly string[];
  /** Plugins whose exact manifest the user has already confirmed. */
  granted?: ReadonlySet<string>;
  /** Config field definitions per plugin, used to validate resolved values. */
  fields?: Readonly<
    Record<string, Readonly<Record<string, PluginConfigField>>>
  >;
  activationScopes?: Readonly<Record<string, "global" | "scoped" | undefined>>;
}): ResolvedComposition {
  const granted = input.granted ?? new Set<string>();
  const warnings: ResolvedComposition["warnings"][number][] = [];
  const enabledStacks = new Map<string, Stack<boolean>[]>();
  const configStacks = new Map<string, Map<string, Stack<unknown>[]>>();
  const named = new Set<string>();
  const known = new Set(input.known);
  const serviceBindings: Record<
    string,
    Record<string, import("@anypal/contracts").ServiceBinding>
  > = Object.create(null);

  for (const layer of input.layers) {
    if (layer.error) continue;
    const bindings = layer.document?.profiles?.[input.profile]?.services ?? {};
    if (layer.level === "project" && Object.keys(bindings).length) {
      warnings.push({
        level: layer.level,
        message:
          "Service bindings are machine-wide; project bindings are ignored",
      });
    } else
      for (const [consumer, values] of Object.entries(bindings)) {
        serviceBindings[consumer] = { ...serviceBindings[consumer], ...values };
      }
    const declared = layer.document?.profiles?.[input.profile]?.plugins ?? {};
    const ids = new Set([
      ...Object.keys(declared),
      ...Object.keys(layer.config ?? {}),
    ]);
    for (const id of ids) {
      named.add(id);

      const entry = declared[id];
      if (entry?.enabled !== undefined) {
        if (
          layer.level === "project" &&
          input.activationScopes?.[id] === "global"
        ) {
          warnings.push({
            level: layer.level,
            message: `"${id}" is globally managed; project enablement is ignored`,
          });
        } else if (entry.enabled === null) {
          revoke(enabledStacks.get(id) ?? [], layer.level);
        } else if (
          known.has(id) &&
          entry.enabled === true &&
          input.known.includes(id) &&
          !LEVELS_THAT_MAY_ENABLE.includes(layer.level) &&
          !granted.has(id)
        ) {
          warnings.push({
            level: layer.level,
            message:
              `"${id}" cannot be enabled from the ${layer.level} layer before ` +
              "the user confirms its permissions",
          });
        } else {
          (enabledStacks.get(id) ?? enabledStacks.set(id, []).get(id)!).push({
            level: layer.level,
            value: entry.enabled,
          });
        }
      }
      // Config the layer owns outright, then config another store owns for this
      // scope: the store is the editor, so its value wins.
      const contributions = {
        ...(entry?.config ?? {}),
        ...(layer.config?.[id] ?? {}),
      };
      for (const [key, value] of Object.entries(contributions)) {
        const keys = configStacks.get(id) ?? new Map();
        configStacks.set(id, keys);
        const stack = keys.get(key) ?? [];
        keys.set(key, stack);
        if (value === null) revoke(stack, layer.level);
        else stack.push({ level: layer.level, value });
      }
    }
  }

  // User configuration can outlive a plugin installation. Unknown entries
  // retain their settings but stay dormant until a manifest is installed.
  const ids = [...new Set([...input.known, ...named])].sort();
  const plugins: Record<string, ResolvedPlugin> = {};
  for (const id of ids) {
    const enabledStack = enabledStacks.get(id) ?? [];
    const top = enabledStack[enabledStack.length - 1];
    const fields = input.fields?.[id] ?? {};
    const raw: Record<string, unknown> = {};
    const sources: Record<string, ValueSource> = {};
    for (const [key, stack] of configStacks.get(id) ?? []) {
      const winner = stack[stack.length - 1];
      if (!winner) continue;
      raw[key] = winner.value;
      sources[key] = winner.level;
    }
    const defaults = Object.fromEntries(
      Object.entries(fields).map(([key, field]) => [key, field.default]),
    );
    const issues: string[] = [];
    let overrides: PluginConfigValues = {};
    try {
      overrides = known.has(id)
        ? validateConfig(fields, raw)
        : Object.fromEntries(
            Object.entries(raw).filter(
              (entry): entry is [string, string | number | boolean] =>
                ["string", "number", "boolean"].includes(typeof entry[1]),
            ),
          );
    } catch (cause) {
      issues.push(String(cause instanceof Error ? cause.message : cause));
    }
    // Values the plugin did not set fall back to the manifest default, and the
    // provenance of those keys is the manifest rather than any layer.
    const values: PluginConfigValues = { ...defaults, ...overrides };
    const inherited: PluginConfigValues = { ...defaults };
    for (const key of Object.keys(defaults))
      if (!Object.hasOwn(sources, key)) sources[key] = "default";
    plugins[id] = {
      enabled: known.has(id) && (top?.value ?? false),
      enabledSource: top?.level ?? "default",
      config: { values, inherited, overrides, sources },
      issues,
    };
  }

  return {
    profile: input.profile,
    ...(Object.keys(serviceBindings).length ? { serviceBindings } : {}),
    layers: input.layers.map((layer) => ({
      level: layer.level,
      path: layer.path,
      loaded:
        layer.document !== undefined ||
        Object.keys(layer.config ?? {}).length > 0,
      ...(layer.error ? { error: layer.error } : {}),
    })),
    plugins,
    warnings,
  };
}

/**
 * The set of plugins a composition asks for. Errors are excluded so a broken
 * entry cannot be activated by accident.
 */
export function requestedPlugins(
  resolved: ResolvedComposition,
): ReadonlySet<string> {
  return new Set(
    Object.entries(resolved.plugins)
      .filter(([, plugin]) => plugin.enabled && plugin.issues.length === 0)
      .map(([id]) => id),
  );
}

/** Deterministic YAML-friendly view of a resolved composition, for `dump`. */
export function dumpComposition(resolved: ResolvedComposition): unknown {
  return {
    ...(resolved.serviceBindings
      ? { serviceBindings: resolved.serviceBindings }
      : {}),
    profile: resolved.profile,
    layers: resolved.layers,
    plugins: Object.fromEntries(
      Object.entries(resolved.plugins).map(([id, plugin]) => [
        id,
        {
          enabled: plugin.enabled,
          enabledSource: plugin.enabledSource,
          config: plugin.config.values,
          configSources: plugin.config.sources,
          ...(plugin.issues.length ? { issues: [...plugin.issues] } : {}),
        },
      ]),
    ),
    ...(resolved.warnings.length
      ? { warnings: resolved.warnings.map((warning) => ({ ...warning })) }
      : {}),
  };
}
