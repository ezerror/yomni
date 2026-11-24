import { PLUGIN_UI_POSITIONS, UI_DESCRIPTOR_KIND } from "@yomni/contracts";
import Ajv, { type ValidateFunction } from "ajv";
import type { PluginKindDefinition, PluginKindRef } from "@yomni/contracts";
const key = (ref: PluginKindRef) => `${ref.id}@${ref.version}`;
export const schema = (
  properties: Record<string, unknown>,
  required: string[] = [],
) => ({ type: "object", properties, required, additionalProperties: false });
const normalize = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(normalize)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, v]) => [k, normalize(v)]),
        )
      : value;
const stable = (value: unknown): string =>
  JSON.stringify(normalize(value)) ?? "undefined";
export function assertId(owner: string, id: string): void {
  if (typeof id !== "string" || !id.startsWith(owner + "."))
    throw new Error("Invalid extension namespace: " + id);
}
export function assertVersion(version: number): void {
  if (!Number.isSafeInteger(version) || version < 1)
    throw new Error("Invalid extension version");
}
interface ResolvedKind {
  mode: "data" | "ui" | undefined;
  contextSchema: Record<string, unknown>;
  contentSchema: Record<string, unknown>;
  ancestors: Set<string>;
  owners: Set<string>;
  context: ValidateFunction;
  content: ValidateFunction;
}
/** Declarative object contracts only; no renderers or menu execution here. */
export class KindRegistry {
  describe() {
    return structuredClone([...this.entries.values()]);
  }
  private readonly entries = new Map<
    string,
    { owner: string; definition: PluginKindDefinition }
  >();
  private ajv = new Ajv({ strict: false, allErrors: true });
  private readonly cache = new Map<string, ResolvedKind>();
  private invalidate(): void {
    this.cache.clear();
    this.ajv = new Ajv({ strict: false, allErrors: true });
  }
  register(
    owner: string,
    definitions: readonly PluginKindDefinition[],
    builtin = false,
  ): () => void {
    if (!builtin && (owner === "yomni.host" || owner.startsWith("yomni.host.")))
      throw new Error("Host namespace is reserved");
    const added: string[] = [];
    this.invalidate();
    try {
      for (const input of definitions) {
        if (!builtin) assertId(owner, input.id);
        assertVersion(input.version);
        const id = key(input);
        if (
          [...this.entries.values()].some(
            (entry) =>
              entry.definition.id === input.id && entry.owner !== owner,
          )
        )
          throw new Error("Kind owner conflict");
        if (this.entries.has(id)) throw new Error("Duplicate kind: " + id);
        const definition = structuredClone(input);
        if (definition.mode && !["data", "ui"].includes(definition.mode))
          throw new Error("Invalid kind mode");
        for (const parent of definition.extends ?? [])
          assertVersion(parent.version);
        this.entries.set(id, { owner, definition });
        added.push(id);
      }
      for (const definition of definitions) this.resolve(definition);
    } catch (error) {
      for (const id of added) this.entries.delete(id);
      this.invalidate();
      throw error;
    }
    const registered = added.map((id) => [id, this.entries.get(id)] as const);
    return () => {
      for (const [id, entry] of registered)
        if (this.entries.get(id) === entry) this.entries.delete(id);
      this.invalidate();
    };
  }
  resolve(
    ref: PluginKindRef,
    visiting = new Set<string>(),
  ): ResolvedKind | undefined {
    const id = key(ref),
      entry = this.entries.get(id);
    if (visiting.has(id)) throw new Error("Cyclic kind inheritance: " + id);
    if (!entry) return undefined;
    const cached = this.cache.get(id);
    if (cached) return cached;
    const path = new Set(visiting).add(id),
      ancestors = new Set([id]),
      owners = new Set([entry.owner]);
    const parents: ResolvedKind[] = [];
    let missing = false;
    for (const parent of entry.definition.extends ?? []) {
      const resolved = this.resolve(parent, path);
      if (!resolved) missing = true;
      else {
        parents.push(resolved);
        for (const key of resolved.ancestors) ancestors.add(key);
        for (const owner of resolved.owners) owners.add(owner);
      }
    }
    if (missing) return undefined;
    const modes = new Set(
      [...parents.map((p) => p.mode), entry.definition.mode].filter(Boolean),
    );
    if (modes.size > 1) throw new Error("Conflicting kind modes: " + id);
    const merge = (field: "contextSchema" | "contentSchema") => {
      const properties: Record<string, unknown> = Object.create(null),
        required = new Set<string>();
      for (const current of [
        ...parents.map((p) => p[field]),
        entry.definition[field],
      ].filter(Boolean) as Record<string, unknown>[]) {
        if (
          current.type !== "object" ||
          Object.keys(current).some(
            (k) =>
              ![
                "type",
                "properties",
                "required",
                "additionalProperties",
              ].includes(k),
          )
        )
          throw new Error(
            "Kind composition requires plain object schemas: " + id,
          );
        for (const [name, definition] of Object.entries(
          current.properties ?? {},
        )) {
          if (
            Object.hasOwn(properties, name) &&
            stable(properties[name]) !== stable(definition)
          )
            throw new Error("Conflicting kind field: " + id + ":" + name);
          properties[name] = definition;
        }
        for (const name of (current.required ?? []) as string[])
          required.add(name);
      }
      return schema(properties, [...required]);
    };
    const contextSchema = merge("contextSchema"),
      contentSchema = merge("contentSchema");
    const result = {
      mode: [...modes][0] as ResolvedKind["mode"],
      ancestors,
      owners,
      contextSchema,
      contentSchema,
      context: this.ajv.compile(contextSchema),
      content: this.ajv.compile(contentSchema),
    };
    this.cache.set(id, result);
    return result;
  }
}
export function registerBuiltinKinds(registry: KindRegistry): void {
  const binding = {
    oneOf: [
      schema(
        { from: { const: "context" }, path: { type: "string", minLength: 1 } },
        ["from", "path"],
      ),
      schema({ from: { const: "value" }, value: {} }, ["from", "value"]),
    ],
  };
  registry.register(
    "yomni.host",
    [
      {
        ...UI_DESCRIPTOR_KIND,
        mode: "data",
        contextSchema: schema({
          locale: { type: "string" },
          projectId: { type: "string" },
          sessionId: { type: "string" },
        }),
        contentSchema: schema(
          {
            descriptor: {
              type: "object",
              properties: {
                id: { type: "string", minLength: 1 },
                owner: { type: "string", minLength: 1 },
                slot: { enum: [...PLUGIN_UI_POSITIONS, "yomni.ui.inline"] },
              },
              required: ["id", "owner", "slot"],
              additionalProperties: true,
            },
          },
          ["descriptor"],
        ),
      },
      {
        id: "yomni.ui.renderer",
        version: 1,
        mode: "data",
        contextSchema: schema({
          projectId: { type: "string" },
          sessionId: { type: "string" },
          locale: { type: "string" },
        }),
        contentSchema: {
          type: "object",
          properties: {
            renderer: { type: "string" },
            toolNames: { type: "array", items: { type: "string" } },
            description: { type: "string" },
            messagePresentation: { type: "boolean" },
            sandboxDocuments: { type: "boolean" },
            contentDirective: { type: "string" },
            descriptor: { type: "object" },
          },
          required: ["renderer", "descriptor"],
        },
      },
      ...PLUGIN_UI_POSITIONS.map((id) => ({
        id,
        version: 1,
        extends: [UI_DESCRIPTOR_KIND],
      })),
      {
        id: "yomni.ui.menu",
        version: 1,
        mode: "data",
        contextSchema: schema({}),
        contentSchema: schema(
          {
            title: { type: "string", minLength: 1 },
            command: { type: "string", minLength: 1 },
            input: { type: "object", additionalProperties: binding },
          },
          ["title", "command", "input"],
        ),
      },
      {
        id: "yomni.context.file",
        version: 1,
        contextSchema: schema(
          {
            file: schema(
              {
                relativePath: { type: "string", minLength: 1 },
              },
              ["relativePath"],
            ),
          },
          ["file"],
        ),
      },
      {
        id: "yomni.context.project",
        version: 1,
        contextSchema: schema(
          { project: schema({ id: { type: "string", minLength: 1 } }, ["id"]) },
          ["project"],
        ),
      },
      {
        id: "yomni.ui.file.menu",
        version: 1,
        extends: [
          { id: "yomni.ui.menu", version: 1 },
          { id: "yomni.context.file", version: 1 },
        ],
      },
      {
        id: "yomni.ui.project.menu",
        version: 1,
        extends: [
          { id: "yomni.ui.menu", version: 1 },
          { id: "yomni.context.project", version: 1 },
        ],
      },
      {
        id: "yomni.ui.tool.presentation",
        version: 1,
        mode: "ui",
        contextSchema: schema(
          { tool: { type: "object" }, locale: { type: "string" } },
          ["tool", "locale"],
        ),
        contentSchema: schema(
          {
            toolNames: {
              type: "array",
              minItems: 1,
              items: { type: "string" },
              uniqueItems: true,
            },
            component: schema(
              {
                module: { type: "string", minLength: 1 },
                export: { type: "string", minLength: 1 },
              },
              ["module", "export"],
            ),
            props: { type: "object" },
          },
          ["toolNames", "component", "props"],
        ),
      },
      {
        id: "yomni.ui.floating-widget",
        version: 1,
        mode: "ui",
        contextSchema: schema({}),
        contentSchema: schema(
          {
            component: schema(
              {
                module: { type: "string", minLength: 1 },
                export: { type: "string", minLength: 1 },
              },
              ["module", "export"],
            ),
            props: { type: "object" },
          },
          ["component", "props"],
        ),
      },
    ],
    true,
  );
}
