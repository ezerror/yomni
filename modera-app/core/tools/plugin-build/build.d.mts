import type { PluginManifest } from "@modera/contracts";

/** Absolute path of the repository root, resolved from this file's location. */
export declare const repoRoot: string;

/**
 * Native or binary-shipping packages the host already provides. They cannot be
 * bundled and must resolve from the host's node_modules at runtime.
 */
export declare const hostProvided: readonly string[];

/**
 * Optional dependencies of bundled libraries. They stay external and are
 * usually absent; the library that asks for them copes when they are missing.
 */
export declare const optionalProvided: readonly string[];

/** Compile a bounded text snapshot without filesystem imports or code execution. */
export declare function buildCandidate(
  sources: Readonly<Record<string, string>>,
): Promise<Record<string, string>>;

/** Builds a single plugin directory and returns its manifest and entry path. */
export declare function buildPlugin(directory: string): Promise<{
  manifest: PluginManifest;
  output: string;
  /** Frontend and worker files written by this build, absolute paths. */
  frontend: string[];
}>;

/** Every immediate subdirectory of a plugins root that carries a manifest. */
export declare function discoverPlugins(root?: string): Promise<string[]>;
