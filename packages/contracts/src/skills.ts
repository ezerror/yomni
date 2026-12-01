import type {
  PreferenceScope,
  PreferenceScopeSource,
} from "./preference-scope";
import type { MetadataLocales } from "./localization";

export const SKILLS_OWNER = "yomni.skills";
export const SKILL_CATALOG_CONTRACT = {
  contract: "yomni.skills.catalog",
  apiVersion: 1,
} as const;
export const SKILL_INSTRUCTIONS_CONTRACT = {
  contract: "yomni.skills.instructions",
  apiVersion: 1,
} as const;
export const SKILL_MANAGEMENT_CONTRACT = {
  contract: "yomni.skills.management",
  apiVersion: 1,
} as const;
export const SKILL_SOURCE_CONTRACT = {
  contract: "yomni.skills.source",
  apiVersion: 1,
} as const;
export const SKILL_VALIDATION_CONTRACT = {
  contract: "yomni.skills.validation",
  apiVersion: 1,
} as const;
export interface SkillValidationReference {
  readonly provider: string;
  readonly service?: string;
  readonly reference: string;
}
export const SKILL_EXECUTE_TOOL = "skill_execute";
export const SKILL_RESOURCE_TOOL = "skill_resource_read";

/** Metadata is data only. Its source revision is checked again before and after a read. */
export interface SkillMetadata {
  readonly id: string;
  readonly invocationId: string;
  readonly name: string;
  readonly description: string;
  readonly allowedTools?: readonly string[];
  readonly locales?: MetadataLocales;
  readonly contentVersion?: string;
  readonly remoteSource?: { readonly id: string; readonly name: string; readonly uri: string };
  readonly unavailableReason?: "dynamic-content";
}
export interface SkillSourceCatalog {
  readonly revision: string;
  readonly skills: readonly SkillMetadata[];
  readonly supportsLookup?: true;
}
export interface SkillResourceTree {
  readonly entries: readonly {
    readonly path: string;
    readonly kind: "file" | "directory";
  }[];
  readonly truncated?: boolean;
  readonly unavailable?: boolean;
}
export interface SkillResourcePage {
  readonly path: string;
  readonly content: string;
  readonly nextOffset: number | null;
}
export interface SkillSourceRequest {
  readonly id: string;
  readonly revision: string;
  readonly contentVersion?: string;
  readonly execution?: SkillExecutionContext;
}
/** Data identifying the current execution's artifacts; this DTO grants no authority. */
export interface SkillExecutionContext {
  readonly runId: string;
}
export interface SkillDiscovery {
  /** A registered resource, never an unchecked path copied from model arguments. */
  readonly workspaceResource?: string;
  /** Return the scoped catalog only when this project or conversation uses SSH. */
  readonly sshWorkspaceOnly?: boolean;
}
export interface SkillRefreshOptions extends SkillDiscovery {
  /** Restore missing artwork for existing market installs; requires network, skill management and storage write access. */
  readonly marketMetadata?: boolean;
}
export interface SkillView extends SkillMetadata {
  readonly owner: string;
  readonly origin: "plugin" | "global" | "workspace" | "installed";
  readonly revision: string;
  readonly enabled: boolean;
  readonly shadowed: boolean;
  readonly scopeEnabled: boolean;
  readonly scopeSource: PreferenceScopeSource | "default";
  readonly scopeOverride: boolean | null;
  readonly installSource?: string;
  readonly iconUrl?: string;
}
export type SkillMarketSource = "skills.sh" | "skillhub";
export interface SkillMarketEntry {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly locales?: MetadataLocales;
  /** Public publisher name or upstream repository. */
  readonly repository: string;
  readonly repositoryUrl?: string;
  /** Source accepted by the reviewed skill installer. */
  readonly source: string;
  readonly url: string;
  readonly installs?: number;
  readonly downloads?: number;
  readonly stars?: number;
  readonly iconUrl?: string;
}
export interface SkillMarketSnapshot {
  readonly entries: readonly SkillMarketEntry[];
  readonly source: "featured" | SkillMarketSource;
  readonly nextPage?: number;
}
export interface SkillInstallPlan {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly hash: string;
  readonly source: string;
  readonly invocationId: string;
}
export interface SkillInstallPlanPreview extends SkillInstallPlan {
  /** Included when requested, from the same staged bytes as the plan hash. */
  readonly contents?: {
    readonly files: readonly string[];
    readonly skillMarkdown: string;
  };
}
export interface SkillInstallSource {
  readonly source?: string;
  readonly attachmentId?: string;
}
export interface SkillInstallResolution {
  readonly kind: "plans" | "candidates";
  readonly plans?: readonly SkillInstallPlan[];
  readonly candidates?: readonly string[];
  readonly message?: string;
}
export interface SkillInstallTarget {
  /** Omitted target installs into this owner's global skill root. */
  readonly workspaceResource?: string;
  readonly activation?: "enable" | "disabled";
  /** Source-provided display artwork, independent from installed skill instructions. */
  readonly iconUrl?: string;
}
export interface SkillInstallResult {
  readonly status: "installed" | "already_installed";
  readonly skillId: string;
  readonly hash: string;
}
export interface SkillRoot {
  readonly id: string;
  readonly path: string;
}
export interface SkillsOperations {
  /** For an empty query, pass a page (starting at 0) to browse online; omit it for offline featured skills. */
  market(
    query?: string,
    page?: number,
    source?: SkillMarketSource,
  ): Promise<SkillMarketSnapshot>;
  list(discovery?: SkillDiscovery): Promise<readonly SkillView[]>;
  refresh(options?: SkillRefreshOptions): Promise<readonly SkillView[]>;
  read(
    id: string,
    revision?: string,
    discovery?: SkillDiscovery,
    execution?: SkillExecutionContext,
  ): Promise<string>;
  resources(
    id: string,
    revision?: string,
    discovery?: SkillDiscovery,
    execution?: SkillExecutionContext,
  ): Promise<SkillResourceTree>;
  resource(
    id: string,
    path: string,
    offset?: number,
    revision?: string,
    discovery?: SkillDiscovery,
    execution?: SkillExecutionContext,
  ): Promise<SkillResourcePage>;
  setEnabled(
    ids: readonly string[],
    enabled: boolean | null,
    scope?: PreferenceScope,
  ): Promise<void>;
  roots(): Promise<readonly SkillRoot[]>;
  addRoot(path: string): Promise<SkillRoot>;
  removeRoot(id: string): Promise<void>;
  resolve(input: SkillInstallSource): Promise<SkillInstallResolution>;
  preview(
    id: string,
    includeContents?: boolean,
  ): Promise<SkillInstallPlanPreview>;
  install(id: string, target?: SkillInstallTarget): Promise<SkillInstallResult>;
  forget(id: string): Promise<void>;
}
export function skillSourceServiceId(owner: string): string {
  return `${owner}.skills`;
}
