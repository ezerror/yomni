import type { PluginManifest } from "./plugins";

/** Package metadata is readable before any plugin JavaScript runs. */
export interface PluginPackageMetadata {
  readonly id: string;
  readonly apiVersion: 1;
  /** Describes execution, not a security or isolation guarantee. */
  readonly runtime: "node" | "frontend" | "bundle";
  readonly manifest: string;
}

export interface PluginNpmPackage {
  readonly name: string;
  readonly version: string;
  readonly type: "module" | "commonjs";
  readonly description?: string;
  readonly exports?: string | Readonly<Record<string, unknown>>;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly yomni: PluginPackageMetadata;
}

/** Identity/version/entry are owned by package.json, never duplicated here. */
export type PluginPackageDeclaration = Omit<
  PluginManifest,
  | "id"
  | "apiVersion"
  | "name"
  | "version"
  | "description"
  | "main"
  | "kind"
  | "lightweight"
> & {
  readonly title: string;
  /** Named frontend used by frontend-only packages. No isolation is implied. */
  readonly frontend?: string;
};

export interface ValidatedPluginPackage {
  readonly package: PluginNpmPackage;
  readonly declaration: PluginPackageDeclaration;
  /** Internal runtime model derived from the two formal JSON inputs. */
  readonly manifest: PluginManifest;
}
