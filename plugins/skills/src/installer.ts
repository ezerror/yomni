import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  lstat,
  writeFile,
} from "@yomni/plugin-sdk/workspace-fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "@yomni/plugin-sdk/workspace-path";
import { createHash, randomUUID } from "node:crypto";
import type { PluginContext, ServiceCallScope } from "@yomni/contracts/plugin";
import type { PreferenceScope } from "@yomni/contracts/preference-scope";
import type {
  SkillInstallPlan,
  SkillInstallPlanPreview,
  SkillInstallResolution,
  SkillInstallResult,
  SkillInstallSource,
  SkillInstallTarget,
} from "@yomni/contracts/skills";
import { decodeSkillDocument, localSkill, missing } from "./local-skill";
import { skillHubDownloadSource } from "./market-skillhub";
import { preferenceScopeKey } from "@yomni/contracts/preference-scope";
import {
  childPath,
  copyPackage,
  extractZip,
  findSkills,
  PACKAGE_LIMIT,
} from "./skill-package";
import type { SkillsOwner } from "./owner";

interface Plan {
  readonly view: SkillInstallPlan;
  readonly contents: NonNullable<SkillInstallPlanPreview["contents"]>;
  readonly directory: string;
  readonly created: number;
  readonly caller: string;
  readonly ownerSignal: AbortSignal;
  readonly skillHubSourceKey?: string;
}
/** Owns staged bytes and catalog registration; never asks the host to synthesize a plugin. */
export class SkillInstaller {
  private readonly plans = new Map<string, Plan>();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly staging: string;
  constructor(
    private readonly host: PluginContext,
    private readonly owner: SkillsOwner,
  ) {
    this.staging = resolve(host.storagePath, "staging");
  }
  private async erase(path: string, root: string) {
    const target = resolve(path),
      rel = relative(resolve(root), target);
    if (!rel || rel.startsWith("..") || isAbsolute(rel))
      throw new Error(
        "Refusing to remove a directory outside its verified skill staging root",
      );
    await rm(target, { recursive: true, force: true });
  }
  private async expire() {
    for (const [id, plan] of this.plans)
      if (Date.now() - plan.created > 30 * 60_000 || plan.ownerSignal.aborted) {
        this.plans.delete(id);
        await this.erase(plan.directory, this.staging);
      }
  }
  async resolve(
    input: SkillInstallSource,
    caller: string,
    ownerSignal: AbortSignal,
    scope: ServiceCallScope,
  ): Promise<SkillInstallResolution> {
    await this.expire();
    await mkdir(this.staging, { recursive: true });
    const signal = scope.signal ?? this.host.signal,
      stage = await mkdtemp(join(this.staging, "source-"));
    let source = input.source?.trim() ?? "",
      name = basename(source);
    const spec =
        /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)@([A-Za-z0-9_. -]{1,120})$/.exec(
          source,
        ),
      selected = spec?.[3];
    if (spec) source = `https://github.com/${spec[1]}/${spec[2]}`;
    if (input.attachmentId) {
      const handle = this.host.services?.attachments;
      if (!handle)
        throw new Error(
          "Enable the attachment content provider before importing an uploaded skill",
        );
      const file = (await handle.call(
        "get",
        { id: input.attachmentId },
        scope,
      )) as { path: string; name: string } | null;
      if (!file)
        throw new Error("The uploaded skill is unavailable; upload it again");
      source = file.path;
      name = file.name;
    }
    try {
      let packageRoot: string;
      let skillHubArchive: ReturnType<typeof skillHubDownloadSource>;
      let unsupported: string[] = [];
      if (/^https?:\/\//i.test(source)) {
        const url = new URL(source),
          github =
            url.hostname === "github.com" &&
            url.pathname.split("/").filter(Boolean).length >= 2;
        if (github) {
          const [owner, rawRepo, mode, ...parts] = url.pathname
              .split("/")
              .filter(Boolean),
            repo = rawRepo!.replace(/\.git$/, "");
          const ref =
            mode === "tree" || mode === "blob" ? parts.shift() : "HEAD";
          if (!ref)
            throw new Error(
              "Choose a repository URL with an explicit revision",
            );
          const sub = parts.join("/").replace(/(?:^|\/)SKILL\.md$/, "");
          const zip = join(stage, "source.zip");
          await writeFile(
            zip,
            await download(
              `https://codeload.github.com/${encodeURIComponent(owner!)}/${encodeURIComponent(repo)}/zip/${encodeURIComponent(ref)}`,
              signal,
            ),
          );
          const unpacked = join(stage, "unpacked");
          await mkdir(unpacked);
          // Repositories may contain unrelated linked CLI wrappers. Never extract links;
          // validate them against the chosen skill directories after discovery instead.
          unsupported = await extractZip(zip, unpacked, signal, {
            maxEntries: 2000,
            maxBytes: PACKAGE_LIMIT,
            deferSpecialFiles: true,
          });
          const roots = await readdir(unpacked);
          if (roots.length !== 1)
            throw new Error(
              "Choose a repository archive containing one root directory",
            );
          packageRoot = join(unpacked, roots[0]!);
          if (sub) packageRoot = childPath(packageRoot, sub);
        } else {
          const bytes = await download(source, signal);
          if (
            /\.zip$/i.test(url.pathname) ||
            bytes.subarray(0, 2).toString() === "PK"
          ) {
            const zip = join(stage, "source.zip");
            await writeFile(zip, bytes);
            packageRoot = join(stage, "unpacked");
            await mkdir(packageRoot);
            await extractZip(zip, packageRoot, signal);
            skillHubArchive = skillHubDownloadSource(source);
          } else if (/\.md$/i.test(url.pathname)) {
            packageRoot = join(stage, "markdown");
            await mkdir(packageRoot);
            await writeFile(join(packageRoot, "SKILL.md"), bytes);
          } else {
            const candidates = [
              ...bytes
                .toString("utf8")
                .matchAll(/href\s*=\s*["']([^"']+)["']/gi),
            ].flatMap((match) => {
              try {
                const candidate = new URL(match[1]!, url);
                return /^https?:$/.test(candidate.protocol) &&
                  (candidate.hostname === "github.com" ||
                    /\.(zip|md)$/i.test(candidate.pathname))
                  ? [candidate.href]
                  : [];
              } catch {
                return [];
              }
            });
            return {
              kind: "candidates",
              candidates: [...new Set(candidates)].slice(0, 20),
              message:
                "Choose a skill directory, Markdown file, ZIP archive or repository from this page, then review its install plan.",
            };
          }
        }
      } else {
        if (!source || !isAbsolute(source))
          throw new Error(
            "Choose an absolute local directory, Markdown, ZIP, uploaded file or HTTPS repository URL",
          );
        const info = await stat(source);
        if (info.isDirectory()) packageRoot = source;
        else if (/\.zip$/i.test(name)) {
          packageRoot = join(stage, "unpacked");
          await mkdir(packageRoot);
          await extractZip(source, packageRoot, signal);
        } else if (/\.md$/i.test(name)) {
          if (
            !input.attachmentId &&
            basename(source).toLowerCase() === "skill.md"
          )
            packageRoot = dirname(source);
          else {
            packageRoot = join(stage, "markdown");
            await mkdir(packageRoot);
            await writeFile(
              join(packageRoot, "SKILL.md"),
              await readFile(source),
            );
          }
        } else
          throw new Error(
            "Choose a directory, Markdown document or ZIP archive containing SKILL.md",
          );
      }
      let roots = await findSkills(packageRoot, signal);
      if (selected) {
        const matches: string[] = [];
        for (const root of roots) {
          // Invalid documents elsewhere in a repository must not hide a valid selection.
          const candidate = await localSkill(join(root, "SKILL.md")).catch(
            () => {
              signal.throwIfAborted();
              return undefined;
            },
          );
          if (candidate?.metadata.name === selected) matches.push(root);
        }
        if (matches.length !== 1)
          throw new Error(
            "Choose one unambiguous skill name from the repository",
          );
        roots = matches;
      }
      if (!roots.length || roots.length > 20)
        throw new Error(
          "Choose a package containing between one and twenty skills, or select a smaller subdirectory",
        );
      for (const root of roots)
        if (
          unsupported.some((path) => {
            const rel = relative(root, path);
            return !rel || (!rel.startsWith("..") && !isAbsolute(rel));
          })
        )
          throw new Error(
            "The selected skill contains links or special files; choose a regular skill directory",
          );
      const prepared: Plan[] = [];
      try {
        for (const root of roots) {
          signal.throwIfAborted();
          const id = randomUUID(),
            directory = join(this.staging, id);
          try {
            const contents = { files: [] as string[], skillMarkdown: "" };
            const hash = await copyPackage(
              root,
              directory,
              signal,
              (path, bytes) => {
                contents.files.push(path);
                if (path === "SKILL.md")
                  contents.skillMarkdown = decodeSkillDocument(bytes);
              },
            );
            const relativeRoot = relative(packageRoot, root);
            const archive = relativeRoot ? undefined : skillHubArchive;
            const suffix =
              archive &&
              createHash("sha256").update(archive.key).digest("hex").slice(0, 20);
            const invocationId = archive
              ? `skillhub-${archive.slug.slice(0, 80)}-${suffix}`
              : (relativeRoot || basename(root)).replace(/\\/g, "/");
            const skill = await localSkill(
              join(directory, "SKILL.md"),
              invocationId,
            );
            prepared.push({
              directory,
              contents,
              caller,
              ownerSignal,
              created: Date.now(),
              ...(archive ? { skillHubSourceKey: archive.key } : {}),
              view: {
                id,
                name: skill.metadata.name,
                description: skill.metadata.description,
                invocationId,
                hash,
                source: input.source ?? input.attachmentId ?? "",
              },
            });
          } catch (error) {
            await this.erase(directory, this.staging);
            throw error;
          }
        }
        signal.throwIfAborted();
        ownerSignal.throwIfAborted();
        for (const plan of prepared) this.plans.set(plan.view.id, plan);
        return { kind: "plans", plans: prepared.map((plan) => plan.view) };
      } catch (error) {
        for (const plan of prepared)
          await this.erase(plan.directory, this.staging);
        throw error;
      }
    } finally {
      await this.erase(stage, this.staging);
    }
  }
  private plan(id: string, caller: string, ownerSignal: AbortSignal) {
    const plan = this.plans.get(id);
    if (
      !plan ||
      plan.caller !== caller ||
      plan.ownerSignal !== ownerSignal ||
      plan.ownerSignal.aborted ||
      Date.now() - plan.created > 30 * 60_000
    )
      throw new Error(
        "Skill install plan expired or belongs to another activation; resolve the source again",
      );
    return plan;
  }
  preview(
    id: string,
    caller: string,
    ownerSignal: AbortSignal,
    includeContents = false,
  ): SkillInstallPlanPreview {
    const plan = this.plan(id, caller, ownerSignal);
    return includeContents
      ? { ...plan.view, contents: plan.contents }
      : plan.view;
  }
  install(
    id: string,
    target: SkillInstallTarget,
    caller: string,
    ownerSignal: AbortSignal,
    scope: ServiceCallScope,
  ): Promise<SkillInstallResult> {
    const operation = this.queue.then(async () => {
      const plan = this.plan(id, caller, ownerSignal),
        signal = scope.signal ?? this.host.signal;
      const preferenceScope: PreferenceScope = {
        ...(scope.projectId ? { projectId: scope.projectId } : {}),
        ...(scope.sessionId ? { sessionId: scope.sessionId } : {}),
      };
      const sameSource = (source: string | undefined) =>
        source === plan.view.source ||
        (plan.skillHubSourceKey !== undefined &&
          skillHubDownloadSource(source)?.key === plan.skillHubSourceKey);
      const install = async (
        root: string,
        operationSignal = signal,
      ): Promise<SkillInstallResult> => {
        const signal = operationSignal;
        signal.throwIfAborted();
        ownerSignal.throwIfAborted();
        await mkdir(root, { recursive: true });
        root = await realpath(root);
        // Keep the installed path and its path-derived ID for a legacy copy of this source.
        const legacy =
          plan.skillHubSourceKey !== undefined &&
          this.owner.preferences.snapshot().installed.some(
            (item) =>
              item.invocationId === "unpacked" &&
              item.file === join(root, "unpacked", "SKILL.md") &&
              sameSource(item.source),
          );
        const invocationId = legacy ? "unpacked" : plan.view.invocationId;
        const directory = childPath(root, invocationId),
          parent = dirname(directory);
        await mkdir(parent, { recursive: true });
        // Resolve the destination parent before mutation: a pre-existing link must stay inside this root.
        const canonicalParent = await realpath(parent),
          parentRelative = relative(root, canonicalParent);
        if (parentRelative.startsWith("..") || isAbsolute(parentRelative))
          throw new Error(
            "Choose an installation directory inside the selected skill root",
          );
        const existing = await lstat(directory).catch((error: unknown) => {
          if (missing(error)) return undefined;
          throw error;
        });
        if (existing?.isSymbolicLink())
          throw new Error(
            "Choose an installation directory without a symbolic link at its destination",
          );
        let created = false;
        if (existing) {
          const check = await mkdtemp(join(this.staging, "verify-"));
          try {
            if (
              (await copyPackage(directory, check, signal)) !== plan.view.hash
            )
              throw new Error(
                "A different skill already exists here; choose another directory. Existing files were preserved.",
              );
          } finally {
            await this.erase(check, this.staging);
          }
        } else {
          const verified = await mkdtemp(
            join(canonicalParent, ".yomni-skill-stage-"),
          );
          try {
            if (
              (await copyPackage(plan.directory, verified, signal)) !==
              plan.view.hash
            )
              throw new Error(
                "Staged skill bytes changed; resolve the source and review it again",
              );
            await writeFile(
              join(verified, ".yomni-install.json"),
              JSON.stringify({
                ...plan.view,
                invocationId,
                ...(target.iconUrl ? { iconUrl: target.iconUrl } : {}),
                installedAt: new Date().toISOString(),
              }),
            );
            signal.throwIfAborted();
            ownerSignal.throwIfAborted();
            await rename(verified, directory);
            created = true;
          } finally {
            await this.erase(verified, canonicalParent);
          }
        }
        let registered = false;
        try {
          const skill = await localSkill(
            join(directory, "SKILL.md"),
            invocationId,
          );
          const enabledScope = target.workspaceResource ? preferenceScope : {};
          signal.throwIfAborted();
          ownerSignal.throwIfAborted();
          await this.owner.preferences.update((draft) => {
            const previous = draft.installed.find(
              (item) => item.id === skill.metadata.id && sameSource(item.source),
            );
            const iconUrl = target.iconUrl ?? previous?.iconUrl;
            const record = {
              id: skill.metadata.id,
              file: skill.file,
              invocationId: skill.metadata.invocationId,
              source: previous?.source ?? plan.view.source,
              ...(iconUrl ? { iconUrl } : {}),
              scope: enabledScope,
              ...(target.workspaceResource
                ? { resource: target.workspaceResource }
                : {}),
            };
            draft.installed = [
              ...draft.installed.filter((item) => item.id !== record.id),
              record,
            ];
            const key = preferenceScopeKey(enabledScope);
            draft.overrides[key] = {
              ...draft.overrides[key],
              [record.id]: target.activation !== "disabled",
            };
          }, signal);
          registered = true;
          this.plans.delete(id);
          await this.erase(plan.directory, this.staging);
          return {
            status: created ? "installed" : "already_installed",
            skillId: skill.metadata.id,
            hash: plan.view.hash,
          };
        } catch (error) {
          if (created && !registered) await this.erase(directory, root);
          this.plans.delete(id);
          await this.erase(plan.directory, this.staging);
          throw error;
        }
      };
      return target.workspaceResource
        ? this.owner.inWorkspace(
            target.workspaceResource,
            scope,
            (path, leaseSignal) =>
              install(join(path, ".yomni", "skills"), leaseSignal),
          )
        : install(this.owner.globalRoot);
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
  async close() {
    await this.queue;
    for (const plan of this.plans.values())
      await this.erase(plan.directory, this.staging);
    this.plans.clear();
  }
}
async function download(source: string, signal: AbortSignal): Promise<Buffer> {
  const url = new URL(source);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password)
    throw new Error(
      "Choose an HTTP or HTTPS skill download without embedded credentials",
    );
  const response = await fetch(url, { signal, redirect: "follow" });
  if (!response.ok || !response.body)
    throw new Error(
      `Skill download failed (${response.status}); check the URL and try again`,
    );
  const reader = response.body.getReader(),
    chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const item = await reader.read();
      if (item.done) break;
      size += item.value.length;
      if (size > PACKAGE_LIMIT)
        throw new Error(
          "Skill download exceeds 50 MB; choose a smaller package",
        );
      chunks.push(item.value);
    }
    return Buffer.concat(chunks);
  } finally {
    await reader.cancel();
  }
}
