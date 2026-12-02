import { readFile } from "@yomni/plugin-sdk/workspace-fs";
import { isRemotePath, remotePath } from "@yomni/plugin-sdk/workspace-path";
import { remoteTransport } from "@yomni/plugin-sdk/workspace-transport";
import { isDeepStrictEqual } from "node:util";
import { parse, parseDocument } from "yaml";
import { writeAtomicText } from "../infrastructure/atomic-file";
import {
  parseCompositionDocument,
  type CompositionLayer,
  type CompositionDocument,
} from "@yomni/plugin-host";

/** Name of a composition file inside each scope. */
export const COMPOSITION_FILE = "config.yml";
const edits = new Map<string, Promise<void>>();
/** All settings editors share the same queue and preserve unrelated fields and comments. */
export function editCompositionLayer(
  path: string,
  edit: (document: ReturnType<typeof parseDocument>) => void | Promise<void>,
): Promise<void> {
  const operation = (edits.get(path) ?? Promise.resolve())
    .catch(() => {})
    .then(async () => {
      let text = "";
      try {
        text = await readFile(path, "utf8");
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
      }
      const document = parseDocument(text);
      if (document.errors.length)
        throw new Error(
          "Invalid composition layer: " + document.errors[0]!.message,
        );
      if (!document.has("version")) document.set("version", 1);
      const before = document.toJS();
      await edit(document);
      parseCompositionDocument(document.toJS());
      if (isDeepStrictEqual(before, document.toJS())) return;
      await writeAtomicText(path, document.toString());
    });
  edits.set(path, operation);
  void operation
    .finally(() => {
      if (edits.get(path) === operation) edits.delete(path);
    })
    .catch(() => {});
  return operation;
}

export interface CompositionPaths {
  /** Shipped with the application. Absent or unreadable is a packaging error. */
  readonly default?: string;
  /** Plugin configuration defaults for development, below the default composition. */
  readonly developmentDefaults?: string;
  readonly global?: string;
  readonly project?: string;
  readonly overlay?: string;
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** Parsed text belongs to one configuration store; callers receive detached documents. */
export class CompositionDocumentCache {
  private readonly entries = new Map<
    string,
    { raw: string; value: Pick<CompositionLayer, "document" | "error"> }
  >();

  parse(
    path: string,
    raw: string,
  ): Pick<CompositionLayer, "document" | "error"> {
    let entry = this.entries.get(path);
    if (entry?.raw !== raw) {
      let value: Pick<CompositionLayer, "document" | "error">;
      try {
        value = { document: parseCompositionDocument(parse(raw)) };
      } catch (cause) {
        value = { error: describe(cause) };
      }
      entry = { raw, value };
      this.entries.set(path, entry);
    }
    return structuredClone(entry.value);
  }

  forget(path: string) {
    this.entries.delete(path);
  }
}

async function readLayer(
  level: CompositionLayer["level"],
  path: string,
  required: boolean,
  documents: CompositionDocumentCache,
): Promise<CompositionLayer> {
  let raw: string;
  try {
    if (
      isRemotePath(path) &&
      remoteTransport().connected?.(remotePath(path).profileId) === false
    ) {
      documents.forget(path);
      return {
        level,
        path,
        error:
          "SSH workspace disconnected; connect before reading project configuration",
      };
    }
    raw = await readFile(path, "utf8");
  } catch (cause) {
    documents.forget(path);
    const missing = (cause as NodeJS.ErrnoException).code === "ENOENT";
    // An absent layer is normal for user scopes, but the shipped default is
    // part of the product: if it cannot be read, say so instead of silently
    // starting with nothing selected.
    if (missing && !required) return { level, path };
    return { level, path, error: describe(cause) };
  }
  return { level, path, ...documents.parse(path, raw) };
}

function applyDevelopmentDefaults(
  defaults: CompositionLayer,
  development: CompositionDocument,
): CompositionLayer {
  if (!defaults.document) return defaults;
  const profiles = { ...defaults.document.profiles };
  for (const [name, profile] of Object.entries(development.profiles ?? {})) {
    const base = profiles[name];
    if (!base) continue;
    const plugins = { ...base.plugins };
    for (const [id, entry] of Object.entries(profile.plugins ?? {})) {
      if (!entry.config) continue;
      const current = plugins[id];
      plugins[id] = {
        ...current,
        config: { ...entry.config, ...current?.config },
      };
    }
    profiles[name] = { ...base, plugins };
  }
  return { ...defaults, document: { ...defaults.document, profiles } };
}

/**
 * Reads every composition layer. Layers are independent: a broken user file
 * must not prevent the shipped default from applying.
 */
export async function loadCompositionLayers(
  paths: CompositionPaths,
  documents = new CompositionDocumentCache(),
): Promise<CompositionLayer[]> {
  const layers: CompositionLayer[] = [];
  if (paths.default) {
    let defaults = await readLayer("default", paths.default, true, documents);
    if (paths.developmentDefaults) {
      const development = await readLayer(
        "default",
        paths.developmentDefaults,
        true,
        documents,
      );
      if (development.error) layers.push(development);
      if (development.document)
        defaults = applyDevelopmentDefaults(defaults, development.document);
    }
    layers.push(defaults);
  }
  if (paths.global)
    layers.push(await readLayer("global", paths.global, false, documents));
  if (paths.project)
    layers.push(await readLayer("project", paths.project, false, documents));
  if (paths.overlay)
    layers.push(await readLayer("overlay", paths.overlay, false, documents));
  return layers;
}

/**
 * Sets or clears one plugin's enablement in a layer file.
 *
 * The document API is used rather than parse/stringify so comments and layout
 * a user wrote by hand survive a toggle from the settings page. `null` removes
 * the entry, letting the layer below decide again.
 */
export async function setLayerEnabled(
  path: string,
  profile: string,
  id: string,
  enabled: boolean | null,
): Promise<void> {
  await setScopedEnabled(path, profile, "plugins", id, enabled);
}

export function setScopedEnabled(
  path: string,
  profile: string,
  section: "plugins" | "skills" | "tools" | "toolOwners" | "mcp",
  id: string,
  enabled: boolean | null,
) {
  return editCompositionLayer(path, (document) => {
    const parent = ["profiles", profile, section, id];
    if (enabled === null) {
      const entry = document.getIn(parent, true);
      if (entry && typeof entry === "object" && "delete" in entry) {
        (entry as { delete(key: string): boolean }).delete("enabled");
        if (
          "items" in entry &&
          Array.isArray(entry.items) &&
          !entry.items.length
        )
          document.deleteIn(parent);
      }
    } else document.setIn([...parent, "enabled"], enabled);
  });
}
