import { readFile } from "node:fs/promises";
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
  let text = "";
  try {
    text = await readFile(path, "utf8");
  } catch (cause) {
    // Only a missing user layer may be created. An unreadable existing layer
    // must not be silently replaced with a fresh document.
    if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
    if (enabled === null) return;
  }
  const document = parseDocument(text);
  if (document.errors.length)
    throw new Error(
      "Invalid composition layer: " + document.errors[0]!.message,
    );
  if (!document.has("version")) document.set("version", 1);
  const keys = ["profiles", profile, "plugins", id, "enabled"];
  if (enabled === null) {
    // Removing the whole override is enough. Deleting its child first can
    // leave a null scalar at `id`, making a later cleanup non-idempotent.
    document.deleteIn(["profiles", profile, "plugins", id]);
  } else {
    document.setIn(keys, enabled);
  }
  // A project layer lives in a directory that may not exist yet.
  await writeAtomicText(path, document.toString());
}
