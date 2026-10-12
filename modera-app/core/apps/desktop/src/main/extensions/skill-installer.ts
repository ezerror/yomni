import {
  mkdir,
  mkdtemp,
  writeFile,
  readFile,
  stat,
  rename,
  rm,
} from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { randomUUID } from "node:crypto";
import { AttachmentService } from "./attachment-service";
import {
  copyPackage,
  extractZip,
  findSkills,
  childPath,
  PACKAGE_LIMIT,
} from "./skill-package";
import { localSkillSource } from "../plugins/local-skill-source";
import type { PluginService } from "../plugins/plugin-service";
import { writeJson } from "../infrastructure/atomic-json";

export interface InstallSource {
  source?: string;
  attachmentId?: string;
}
export interface SkillInstallPlan {
  id: string;
  name: string;
  description: string;
  hash: string;
  source: string;
  invocationId: string;
}
interface StagedPlan {
  view: SkillInstallPlan;
  directory: string;
  createdAt: number;
}
/** Owns immutable staged packages; registration uses the same PluginService as settings. */
export class SkillInstaller {
  private plans = new Map<string, StagedPlan>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly root: string,
    private readonly plugins: PluginService,
    private readonly attachments: AttachmentService,
  ) {}
  async resolve(
    input: InstallSource,
    signal: AbortSignal,
  ): Promise<{
    kind: string;
    plans?: SkillInstallPlan[];
    candidates?: string[];
    message?: string;
  }> {
    await this.expire();
    let source = input.source?.trim() ?? "";
    const packageSpec =
      /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)@([A-Za-z0-9_. -]{1,120})$/.exec(
        source,
      );
    const selectedSkill = packageSpec?.[3];
    if (packageSpec)
      source = `https://github.com/${packageSpec[1]}/${packageSpec[2]}`;
    let name = basename(source);
    if (input.attachmentId) {
      const attachment = await this.attachments.get(input.attachmentId);
      source = attachment.path;
      name = attachment.name;
    }
    if (!source) throw new Error("Provide source or attachmentId");
    await mkdir(join(this.root, "staging"), { recursive: true });
    const stage = await mkdtemp(join(this.root, "staging", "package-"));
    const origin = input.attachmentId
      ? `attachment:${input.attachmentId}/${name}`
      : source;
    try {
      let packageRoot: string;
      if (/^https?:\/\//i.test(source)) {
        const url = new URL(source);
        if (url.hostname === "github.com") {
          const pieces = url.pathname.split("/").filter(Boolean);
          if (pieces.length < 2)
            throw new Error("GitHub repository URL required");
          const owner = pieces[0]!,
            repo = pieces[1]!.replace(/\.git$/, "");
          let ref = "HEAD",
            sub = "";
          if (pieces[2] === "tree" || pieces[2] === "blob") {
            ref = pieces[3] ?? "HEAD";
            sub = pieces
              .slice(4)
              .join("/")
              .replace(/(?:^|\/)SKILL\.md$/, "");
          }
          const bytes = await download(
            `https://codeload.github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/zip/${encodeURIComponent(ref)}`,
            signal,
          );
          const zipPath = join(stage, "source.zip");
          await writeFile(zipPath, bytes);
          const unpacked = join(stage, "unpacked");
          await mkdir(unpacked);
          await extractZip(zipPath, unpacked, signal);
          const { readdir } = await import("node:fs/promises");
          const roots = await readdir(unpacked);
          if (roots.length !== 1) throw new Error("Invalid repository archive");
          packageRoot = join(unpacked, roots[0]!);
          if (sub) packageRoot = childPath(packageRoot, sub);
        } else {
          const bytes = await download(source, signal);
          if (
            /\.zip$/i.test(url.pathname) ||
            bytes.subarray(0, 2).toString() === "PK"
          ) {
            const zipPath = join(stage, "source.zip");
            await writeFile(zipPath, bytes);
            packageRoot = join(stage, "unpacked");
            await mkdir(packageRoot);
            await extractZip(zipPath, packageRoot, signal);
          } else if (/\.md$/i.test(url.pathname)) {
            packageRoot = join(stage, "markdown");
            await mkdir(packageRoot);
            await writeFile(join(packageRoot, "SKILL.md"), bytes);
          } else {
            const html = bytes.toString("utf8");
            const candidates = [
              ...new Set(
                Array.from(
                  html.matchAll(/(?:href\s*=\s*["'])([^"']+)/gi),
                  (m) => {
                    try {
                      return new URL(m[1]!, source).href;
                    } catch {
                      return "";
                    }
                  },
                ).filter(
                  (url) =>
                    /^https?:/.test(url) &&
                    (/github\.com\//.test(url) ||
                      /\.(zip|md)(?:[?#]|$)/i.test(url)),
                ),
              ),
            ].slice(0, 20);
            return {
              kind: "webpage",
              candidates,
              message:
                "This is a webpage, not an installed extension. Inspect candidate sources or use web reading tools to find the documented MCP endpoint. Do not guess an installation URL.",
            };
          }
        }
      } else {
        const info = await stat(source);
        if (info.isDirectory()) packageRoot = source;
        else if (/\.zip$/i.test(name)) {
          packageRoot = join(stage, "unpacked");
          await mkdir(packageRoot);
          await extractZip(source, packageRoot, signal);
        } else if (/\.md$/i.test(name)) {
          // Local SKILL.md carries its sibling resources; an uploaded standalone file has no siblings.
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
            "Supported skill sources: directory, Markdown, ZIP or GitHub URL",
          );
      }
      let roots = await findSkills(packageRoot, signal);
      if (selectedSkill) {
        const matches: string[] = [];
        for (const root of roots) {
          const candidate = await localSkillSource(join(root, "SKILL.md"));
          if (candidate.manifest.name === selectedSkill) matches.push(root);
        }
        if (matches.length !== 1)
          throw new Error(
            matches.length
              ? "Ambiguous skill name in repository"
              : `Skill ${selectedSkill} not found in repository`,
          );
        roots = matches;
      }
      if (!roots.length) throw new Error("No SKILL.md found in source");
      if (roots.length > 20)
        throw new Error(
          "Repository contains more than 20 skills; choose a subdirectory",
        );
      const staged: StagedPlan[] = [];
      try {
        for (const sourceRoot of roots) {
          signal.throwIfAborted();
          const id = randomUUID(),
            directory = join(this.root, "staging", id);
          try {
            const hash = await copyPackage(sourceRoot, directory, signal);
            const invocationId = (
              relative(packageRoot, sourceRoot) || basename(sourceRoot)
            ).replace(/\\/g, "/");
            const skill = await localSkillSource(
              join(directory, "SKILL.md"),
              undefined,
              invocationId,
            );
            const view = {
              id,
              invocationId,
              name: skill.manifest.name,
              description: skill.manifest.description ?? "",
              hash,
              source:
                origin +
                (roots.length > 1
                  ? `#${relative(packageRoot, sourceRoot)}`
                  : ""),
            };
            staged.push({ view, directory, createdAt: Date.now() });
          } catch (error) {
            await rm(directory, { recursive: true, force: true });
            throw error;
          }
        }
        for (const item of staged) this.plans.set(item.view.id, item);
        return { kind: "skill", plans: staged.map((item) => item.view) };
      } catch (error) {
        for (const item of staged)
          await rm(item.directory, { recursive: true, force: true });
        throw error;
      }
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }
  preview(id: string) {
    const plan = this.plans.get(id);
    if (!plan || Date.now() - plan.createdAt > 30 * 60_000)
      throw new Error("Install plan expired; resolve source again");
    return plan.view;
  }
  install(
    id: string,
    projectId: string | null,
    signal: AbortSignal,
    activation: "enable" | "disabled" = "enable",
    sessionId?: string,
  ) {
    const operation = this.queue.then(async () => {
      const view = this.preview(id),
        plan = this.plans.get(id)!;
      signal.throwIfAborted();
      const workspace =
        projectId === null
          ? undefined
          : await this.plugins.configurationDirectory(projectId, sessionId);
      if (projectId !== null && !workspace)
        throw new Error("Skill installation workspace unavailable");
      const directory = childPath(
        workspace ? join(workspace, ".modera", "skills") : this.root,
        view.invocationId,
      );
      const release = this.plugins.reserveSkillDirectory(directory);
      try {
        await mkdir(dirname(directory), { recursive: true });
        const existing = await stat(directory).catch((error) => {
          if (error.code !== "ENOENT") throw error;
          return null;
        });
        if (existing) {
          const check = await mkdtemp(join(this.root, "staging", "existing-"));
          try {
            if ((await copyPackage(directory, check, signal)) !== view.hash)
              throw new Error(
                "A different skill already exists at this directory; it was not overwritten",
              );
          } finally {
            await rm(check, { recursive: true, force: true });
          }
          const source = await localSkillSource(
            join(directory, "SKILL.md"),
            undefined,
            view.invocationId,
          );
          const registered = this.plugins
            .list(projectId ?? "", sessionId)
            .plugins.some((item) => item.manifest.id === source.manifest.id);
          if (!registered)
            await this.plugins.importDirectory(
              join(directory, "SKILL.md"),
              "skill",
              undefined,
              undefined,
              view.invocationId,
              projectId
                ? {
                    projectId,
                    ...(projectId === "independent" && workspace
                      ? { workspacePath: workspace }
                      : {}),
                  }
                : undefined,
            );
          if (activation === "enable")
            await this.plugins.setEnabled(
              source.manifest.id,
              projectId,
              true,
              undefined,
              undefined,
              sessionId,
            );
          else if (!registered)
            await this.plugins.setEnabled(
              source.manifest.id,
              projectId,
              false,
              undefined,
              undefined,
              sessionId,
            );
          await rm(plan.directory, { recursive: true, force: true });
          this.plans.delete(id);
          return {
            status: "already_installed",
            skillId: source.manifest.id,
            rootPath: directory,
            hash: view.hash,
          };
        }
        let registeredId: string | undefined;
        let committed = false;
        // Commit beside the destination so C: staging can install into a D: project atomically.
        const verified = await mkdtemp(
          join(dirname(directory), ".modera-skill-stage-"),
        );
        try {
          const verifiedHash = await copyPackage(
            plan.directory,
            verified,
            signal,
          );
          if (verifiedHash !== view.hash)
            throw new Error("Staged package changed; resolve source again");
          signal.throwIfAborted();
          await writeJson(join(verified, ".modera-install.json"), {
            ...view,
            installedAt: new Date().toISOString(),
          });
          await rename(verified, directory);
          committed = true;
          const source = await localSkillSource(
            join(directory, "SKILL.md"),
            undefined,
            view.invocationId,
          );
          await this.plugins.importDirectory(
            join(directory, "SKILL.md"),
            "skill",
            undefined,
            undefined,
            view.invocationId,
            projectId
              ? {
                  projectId,
                  ...(projectId === "independent" && workspace
                    ? { workspacePath: workspace }
                    : {}),
                }
              : undefined,
          );
          registeredId = source.manifest.id;
          signal.throwIfAborted();
          if (activation === "enable")
            await this.plugins.setEnabled(
              registeredId,
              projectId,
              true,
              undefined,
              undefined,
              sessionId,
            );
          else
            await this.plugins.setEnabled(
              registeredId,
              projectId,
              false,
              undefined,
              undefined,
              sessionId,
            );
          const status = this.plugins
            .list(projectId ?? "", sessionId)
            .plugins.find((item) => item.manifest.id === registeredId);
          if (activation === "enable" && status?.state !== "active")
            throw new Error(status?.error ?? "Skill activation failed");
          await rm(plan.directory, { recursive: true, force: true });
          this.plans.delete(id);
          return {
            status: "installed",
            skillId: registeredId,
            rootPath: directory,
            hash: view.hash,
            message:
              activation === "enable"
                ? "Skill is available now. Load it with skill_execute and continue the user's task."
                : "Skill imported. Enable it in settings when needed.",
          };
        } catch (error) {
          if (registeredId) await this.plugins.uninstall(registeredId);
          if (committed) await rm(directory, { recursive: true, force: true });
          await rm(verified, { recursive: true, force: true });
          await rm(plan.directory, { recursive: true, force: true });
          this.plans.delete(id);
          throw error;
        }
      } finally {
        release();
      }
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
  private async expire() {
    for (const [id, plan] of this.plans)
      if (Date.now() - plan.createdAt > 30 * 60_000) {
        this.plans.delete(id);
        await rm(plan.directory, { recursive: true, force: true });
      }
  }
}
async function download(source: string, signal: AbortSignal): Promise<Buffer> {
  const url = new URL(source);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error("Invalid download URL");
  const response = await fetch(url, { signal, redirect: "follow" });
  if (!response.ok) throw new Error(`Download failed (${response.status})`);
  if (!response.body) throw new Error("Empty download");
  let total = 0;
  const chunks: Uint8Array[] = [];
  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((total += value.byteLength) > PACKAGE_LIMIT)
        throw new Error("Download exceeds 50 MB");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(chunks);
}
