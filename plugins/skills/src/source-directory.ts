import type {
  PluginContext,
  ServiceCallScope,
  ServiceHandle,
} from "@yomni/contracts/plugin";
import type {
  SkillMetadata,
  SkillSourceCatalog,
} from "@yomni/contracts/skills";
import { SKILL_SOURCE_CONTRACT } from "@yomni/contracts/skills";
import { z } from "zod";
import { isDeepStrictEqual } from "node:util";

const metadata = z
  .object({
    id: z.string().min(1).max(500),
    invocationId: z.string().min(1).max(500),
    name: z.string().min(1).max(120),
    description: z.string().min(1).max(1500),
    allowedTools: z.array(z.string().min(1).max(200)).max(100).optional(),
    locales: z.record(z.unknown()).optional(),
    contentVersion: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    remoteSource: z
      .object({
        id: z.string().min(1).max(200),
        name: z.string().min(1).max(200),
        uri: z.string().min(1).max(2048),
      })
      .strict()
      .optional(),
    unavailableReason: z.literal("dynamic-content").optional(),
  })
  .strict();
const catalog = z
  .object({
    revision: z.string().min(1).max(200),
    skills: z.array(metadata).max(500),
    supportsLookup: z.literal(true).optional(),
  })
  .strict();
export interface PluginSkill {
  readonly owner: string;
  readonly service: string;
  readonly metadata: SkillMetadata;
  readonly revision: string;
  readonly generation: number;
}
/** No executable provider loads during the metadata-only static catalog pass. */
export class SkillSourceDirectory {
  constructor(private readonly host: PluginContext) {}
  async list(scope: ServiceCallScope): Promise<PluginSkill[]> {
    const result: PluginSkill[] = [];
    for (const row of this.host.catalog?.list() ?? []) {
      if (!row.enabled || (!row.available && !row.demandable)) continue;
      const services = Object.entries(row.manifest.provides ?? {}).filter(
        ([, offer]) =>
          offer.contract === SKILL_SOURCE_CONTRACT.contract &&
          offer.apiVersion === 1 &&
          (offer.transport ?? "clone") === "clone",
      );
      if (services.length !== 1) continue;
      const service = services[0]![0];
      const declared = row.manifest.skills;
      if (declared) {
        // Static declarations do not know a live source revision. Acquire one only when invoked.
        for (const skill of declared) {
          const {
            rootPath: _root,
            sourceValidation: _validation,
            invocationId,
            ...data
          } = skill;
          const parsed = metadata.parse({
            ...data,
            invocationId: invocationId ?? skill.id,
          });
          if (!parsed.id.startsWith(`${row.manifest.id}.`))
            throw new Error("Skill provider must publish owner-prefixed IDs");
          result.push({
            owner: row.manifest.id,
            service,
            metadata: parsed as SkillMetadata,
            revision: `metadata:${row.generation}`,
            generation: row.generation,
          });
        }
      } else if (row.available) {
        // Dynamic catalogs are consulted on a real discovery request, never eagerly on activation.
        const source = await this.select(row.manifest.id, service, scope);
        const value = this.parse(
          await source.call("catalog", {}, scope),
          row.manifest.id,
        );
        this.assert(row.manifest.id, row.generation);
        for (const skill of value.skills)
          result.push({
            owner: row.manifest.id,
            service,
            metadata: skill,
            revision: value.revision,
            generation: row.generation,
          });
      }
    }
    return result;
  }
  private parse(value: unknown, owner: string): SkillSourceCatalog {
    const parsed = catalog.parse(value);
    if (
      new Set(parsed.skills.map((skill) => skill.id)).size !==
        parsed.skills.length ||
      parsed.skills.some((skill) => !skill.id.startsWith(`${owner}.`))
    )
      throw new Error("Skill provider must publish unique owner-prefixed IDs");
    return parsed as SkillSourceCatalog;
  }
  async lookup(
    sourceId: string,
    uri: string,
    scope: ServiceCallScope,
  ): Promise<PluginSkill | undefined> {
    const reply = z
      .object({ revision: z.string().min(1).max(200), metadata })
      .strict();
    for (const row of this.host.catalog?.list() ?? []) {
      if (!row.available || !row.enabled || row.manifest.skills) continue;
      const source = Object.entries(row.manifest.provides ?? {}).find(
        ([, offer]) =>
          offer.contract === SKILL_SOURCE_CONTRACT.contract &&
          offer.apiVersion === 1 &&
          (offer.transport ?? "clone") === "clone",
      );
      if (!source) continue;
      const handle = await this.select(row.manifest.id, source[0], scope);
      const listed = this.parse(
        await handle.call("catalog", {}, scope),
        row.manifest.id,
      );
      if (!listed.supportsLookup) continue;
      const value = await handle.call("lookup", { sourceId, uri }, scope);
      if (!value) continue;
      this.assert(row.manifest.id, row.generation);
      const parsed = reply.parse(value);
      const remote = parsed.metadata.remoteSource;
      if (
        !parsed.metadata.id.startsWith(row.manifest.id + ".") ||
        !remote ||
        (remote.id !== sourceId && remote.name !== sourceId) ||
        remote.uri !== uri ||
        !parsed.metadata.contentVersion
      )
        throw new Error(
          "The skill provider returned a different source or URI",
        );
      return {
        owner: row.manifest.id,
        service: source[0],
        generation: row.generation,
        revision: parsed.revision,
        metadata: parsed.metadata as SkillMetadata,
      };
    }
  }
  private assert(owner: string, generation: number) {
    const row = this.host.catalog
      ?.list()
      .find((item) => item.manifest.id === owner);
    if (!row?.available || row.generation !== generation)
      throw new Error(
        "Skill provider changed; refresh the catalog and try again",
      );
  }
  private async select(
    owner: string,
    service: string,
    scope: ServiceCallScope,
  ) {
    if (!this.host.selectService)
      throw new Error(
        "Update the plugin platform to read skills from other plugins",
      );
    return this.host.selectService(
      "skillSources",
      { provider: owner, service },
      scope,
    );
  }
  async currentVersion(entry: PluginSkill, scope: ServiceCallScope) {
    const source = await this.select(entry.owner, entry.service, scope);
    this.assert(entry.owner, entry.generation);
    return (
      (await source.call(
        "validate",
        {
          id: entry.metadata.id,
          revision: entry.revision,
          contentVersion: entry.metadata.contentVersion,
        },
        scope,
      )) === true
    );
  }
  async invoke<T>(
    entry: PluginSkill,
    method: string,
    input: Record<string, unknown>,
    scope: ServiceCallScope,
  ): Promise<T> {
    const source = await this.select(entry.owner, entry.service, scope);
    const row = this.host
      .catalog!.list()
      .find((item) => item.manifest.id === entry.owner)!;
    if (!row?.available)
      throw new Error("Enable the skill source before trying again");
    const generation = row.generation;
    let revision = entry.revision;
    if (revision.startsWith("metadata:")) {
      const value = this.parse(
        await source.call("catalog", {}, scope),
        entry.owner,
      );
      const actual = value.skills.find((item) => item.id === entry.metadata.id);
      if (!actual || !isDeepStrictEqual(actual, entry.metadata))
        throw new Error(
          "Skill metadata changed; refresh the catalog and try again",
        );
      revision = value.revision;
    } else if (generation !== entry.generation)
      throw new Error(
        "Skill provider changed; refresh the catalog and try again",
      );
    this.assert(entry.owner, generation);
    const request = {
      id: entry.metadata.id,
      revision,
      ...(entry.metadata.contentVersion
        ? { contentVersion: entry.metadata.contentVersion }
        : {}),
      ...(input.execution ? { execution: input.execution } : {}),
    };
    if (!(await source.call("validate", request, scope)))
      throw new Error("Skill source unavailable or stale; refresh the catalog");
    const result = (await source.call(
      method,
      { ...input, ...request },
      scope,
    )) as T;
    this.assert(entry.owner, generation);
    if (!(await source.call("validate", request, scope)))
      throw new Error(
        "Skill source changed during the read; refresh the catalog",
      );
    return result;
  }
}
