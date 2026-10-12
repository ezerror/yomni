import { readFile } from "@modera/plugin-sdk/workspace-fs";
import { isRemotePath, remotePath } from "@modera/plugin-sdk/workspace-path";
import { remoteTransport } from "@modera/plugin-sdk/workspace-transport";
import { isDeepStrictEqual } from "node:util";
import { parse, parseDocument } from "yaml";
import { writeAtomicText } from "../infrastructure/atomic-file";
import {
  parseCompositionDocument,
  type CompositionLayer,
} from "@modera/plugin-host";

/** Name of a composition file inside each scope. */
export const COMPOSITION_FILE = "config.yml";
/** Directory a project carries so its composition can travel with the repo. */
export const PROJECT_COMPOSITION_DIR = ".modera";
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
  readonly global?: string;
  readonly project?: string;
  readonly overlay?: string;
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

async function readLayer(
  level: CompositionLayer["level"],
  path: string,
  required: boolean,
): Promise<CompositionLayer> {
  let raw: string;
  try {
    if (
      isRemotePath(path) &&
      remoteTransport().connected?.(remotePath(path).profileId) === false
    )
      return {
        level,
        path,
        error:
          "SSH workspace disconnected; connect before reading project configuration",
      };
    raw = await readFile(path, "utf8");
  } catch (cause) {
    const missing = (cause as NodeJS.ErrnoException).code === "ENOENT";
    // An absent layer is normal for user scopes, but the shipped default is
    // part of the product: if it cannot be read, say so instead of silently
    // starting with nothing selected.
    if (missing && !required) return { level, path };
    return { level, path, error: describe(cause) };
  }
  try {
    return { level, path, document: parseCompositionDocument(parse(raw)) };
  } catch (cause) {
    return { level, path, error: describe(cause) };
  }
}

/**
 * Reads every composition layer. Layers are independent: a broken user file
 * must not prevent the shipped default from applying.
 */
export async function loadCompositionLayers(
  paths: CompositionPaths,
): Promise<CompositionLayer[]> {
  const layers: CompositionLayer[] = [];
  if (paths.default)
    layers.push(await readLayer("default", paths.default, true));
  if (paths.global) layers.push(await readLayer("global", paths.global, false));
  if (paths.project)
    layers.push(await readLayer("project", paths.project, false));
  if (paths.overlay)
    layers.push(await readLayer("overlay", paths.overlay, false));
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
  legacyOwner?: string,
) {
  return editCompositionLayer(path, (document) => {
    if (legacyOwner) {
      const legacyPath = ["profiles", profile, "plugins", legacyOwner];
      const legacy = document.getIn(legacyPath, true);
      if (legacy && typeof legacy === "object" && "delete" in legacy) {
        (legacy as { delete(key: string): boolean }).delete("enabled");
        if (
          "items" in legacy &&
          Array.isArray(legacy.items) &&
          !legacy.items.length
        )
          document.deleteIn(legacyPath);
      }
    }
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
