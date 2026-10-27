import { createHash } from "node:crypto";
import { lstat, mkdir, open } from "node:fs/promises";
import {
  basename,
  dirname,
  join,
  relative,
  resolve,
  isAbsolute,
} from "node:path";
import { fileURLToPath } from "node:url";
import { imagePath } from "./files";
import { writeAtomicText } from "./files";
import { readExactFile } from "./files";
import { directoryId, scopeDigest } from "./directories";
import {
  VISUALIZATION_MAX_BYTES,
  VISUALIZATION_MAX_STATE,
  type VisualizationReference,
} from "./reference";

export interface VisualizationScope {
  projectId: string;
  sessionId: string;
  workspacePath?: string;
  artifactPath?: string;
  sourceRoot?: string;
  signal?: AbortSignal;
}
export interface VisualizationSnapshot {
  path: string;
  sourcePath: string;
  html: string;
  state: unknown;
  inherited?: boolean;
}
const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

async function boundedText(path: string, maxBytes: number) {
  if ((await lstat(path)).isSymbolicLink())
    throw new Error("Unsafe visualization file");
  const file = await open(path, "r");
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > maxBytes)
      throw new Error("Visualization file exceeds its size limit");
    return new TextDecoder("utf-8", { fatal: true }).decode(
      await readExactFile(
        file,
        info.size,
        "Visualization file changed while reading",
      ),
    );
  } finally {
    await file.close();
  }
}

export class VisualizationStore {
  private readonly importing = new Map<
    string,
    Promise<VisualizationSnapshot>
  >();
  constructor(
    private readonly root: string,
    private readonly origins?: (
      scope: VisualizationScope,
      path: string,
    ) => Promise<readonly string[]>,
  ) {}
  private directory(scope: VisualizationScope) {
    if (!scope.projectId || !scope.sessionId)
      throw new Error("Conversation required");
    if (
      !scope.artifactPath ||
      !scope.sourceRoot ||
      scope.sourceRoot !== join(scope.artifactPath, "sources") ||
      !/^\d{4}[\\/]\d{2}[\\/]\d{2}[\\/][^\\/]+$/.test(
        relative(this.root, scope.artifactPath),
      ) ||
      basename(scope.artifactPath) !== directoryId(scope.sessionId)
    )
      throw new Error("Host-issued artifact directory required");
    return join(scope.artifactPath, "snapshots");
  }
  private owned(scope: VisualizationScope, path: string) {
    if (!scope.projectId || !scope.sessionId)
      throw new Error("Conversation required");
    const directory = dirname(resolve(path));
    const dated =
      /^\d{4}[\\/]\d{2}[\\/]\d{2}[\\/]([^\\/]+)[\\/]snapshots$/.exec(
        relative(resolve(this.root), directory),
      );
    if (
      !isAbsolute(path) ||
      dated?.[1] !== directoryId(scope.sessionId) ||
      !/^[a-f0-9]{64}\.html$/.test(basename(path))
    )
      throw new Error("Visualization belongs to another conversation");
    return resolve(path);
  }
  async source(scope: VisualizationScope, path: string): Promise<string> {
    this.directory(scope);
    if (!/\.html$/i.test(path))
      throw new Error("HTML artifact source required");
    if (path.startsWith("file://")) path = fileURLToPath(path);
    const rel = isAbsolute(path) ? relative(scope.sourceRoot!, path) : path;
    const target = await imagePath(scope.sourceRoot!, rel);
    const file = await open(target, "r");
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > VISUALIZATION_MAX_BYTES)
        throw new Error("Visualization exceeds 1 MiB");
      const bytes = await readExactFile(
        file,
        info.size,
        "Visualization changed while reading",
      );
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } finally {
      await file.close();
    }
  }
  async publish(scope: VisualizationScope, reference: VisualizationReference) {
    try {
      return await this.read(scope, reference.path);
    } catch {
      /* An authorized source is captured below. */
    }
    const html = await this.source(scope, reference.path);
    const sourcePath = reference.path.startsWith("file://")
      ? fileURLToPath(reference.path)
      : resolve(scope.sourceRoot!, reference.path);
    const id = digest(JSON.stringify([sourcePath, html]));
    const directory = this.directory(scope),
      path = join(directory, `${id}.html`);
    await mkdir(directory, { recursive: true });
    // Equal revision IDs have equal content. Atomic replacement prevents partial
    // reads when tools publish that same revision concurrently; state is separate.
    await writeAtomicText(path, html);
    await writeAtomicText(
      `${path}.source.json`,
      JSON.stringify({
        sourcePath,
        projectId: scope.projectId,
        sessionId: scope.sessionId,
      }),
    );
    return this.read(scope, path);
  }
  async read(
    scope: VisualizationScope,
    path: string,
  ): Promise<VisualizationSnapshot> {
    try {
      this.owned(scope, path);
    } catch (error) {
      if (
        !this.origins ||
        !isAbsolute(path) ||
        !/^[a-f0-9]{64}\.html$/.test(basename(path))
      )
        throw error;
      return this.inherit(scope, path);
    }
    return this.readOwned(scope, path);
  }
  private async readOwned(
    scope: VisualizationScope,
    path: string,
  ): Promise<VisualizationSnapshot> {
    path = this.owned(scope, path);
    const html = await boundedText(path, VISUALIZATION_MAX_BYTES);
    const metadata = JSON.parse(
      await boundedText(`${path}.source.json`, 16384),
    );
    if (
      typeof metadata.sourcePath !== "string" ||
      metadata.sourcePath.length > 2000 ||
      metadata.projectId !== scope.projectId ||
      metadata.sessionId !== scope.sessionId ||
      digest(JSON.stringify([metadata.sourcePath, html])) !==
        basename(path, ".html")
    )
      throw new Error("Visualization revision was modified");
    let state: unknown = null;
    try {
      state = JSON.parse(
        await boundedText(`${path}.state.json`, VISUALIZATION_MAX_STATE),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return {
      path,
      sourcePath: metadata.sourcePath,
      html,
      state,
      ...(metadata.inheritedFrom ? { inherited: true } : {}),
    };
  }
  private async inherit(
    scope: VisualizationScope,
    originalPath: string,
  ): Promise<VisualizationSnapshot> {
    const key = JSON.stringify([
      scope.projectId,
      scope.sessionId,
      originalPath,
    ]);
    const pending = this.importing.get(key);
    if (pending) return pending;
    const importing = this.importSnapshot(scope, originalPath);
    this.importing.set(key, importing);
    try {
      return await importing;
    } finally {
      this.importing.delete(key);
    }
  }
  private async importSnapshot(
    scope: VisualizationScope,
    originalPath: string,
  ): Promise<VisualizationSnapshot> {
    const alias = this.aliasPath(scope, originalPath);
    try {
      return await this.readAlias(scope, originalPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    // Origins come only from the host's bound conversation history, never model input.
    for (const sessionId of await this.origins!(scope, originalPath)) {
      const originScope = { ...scope, sessionId };
      let owned = true;
      try {
        this.owned(originScope, originalPath);
      } catch {
        owned = false;
      }
      let original: VisualizationSnapshot;
      try {
        original = owned
          ? await this.readOwned(originScope, originalPath)
          : await this.readAlias(originScope, originalPath);
      } catch (error) {
        if (!owned && (error as NodeJS.ErrnoException).code === "ENOENT")
          continue;
        throw error;
      }
      const path = join(this.directory(scope), basename(original.path));
      await mkdir(dirname(path), { recursive: true });
      try {
        await this.readOwned(scope, path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        await writeAtomicText(path, original.html);
        await writeAtomicText(
          `${path}.source.json`,
          JSON.stringify({
            sourcePath: original.sourcePath,
            projectId: scope.projectId,
            sessionId: scope.sessionId,
            inheritedFrom: originalPath,
          }),
        );
        if (original.state !== null)
          await writeAtomicText(
            `${path}.state.json`,
            JSON.stringify(original.state),
          );
      }
      await mkdir(dirname(alias), { recursive: true });
      await writeAtomicText(alias, JSON.stringify({ path }));
      return this.readOwned(scope, path);
    }
    throw new Error("Visualization belongs to another conversation");
  }
  private aliasPath(scope: VisualizationScope, originalPath: string) {
    return join(
      this.root,
      ".inherited",
      scopeDigest(scope.projectId, scope.sessionId),
      `${digest(originalPath)}.json`,
    );
  }
  private async readAlias(scope: VisualizationScope, originalPath: string) {
    const { path } = JSON.parse(
      await boundedText(this.aliasPath(scope, originalPath), 16384),
    );
    return this.readOwned(scope, path);
  }
  async saveState(scope: VisualizationScope, path: string, state: unknown) {
    const snapshot = await this.read(scope, path);
    const value = JSON.stringify(state);
    if (
      value === undefined ||
      Buffer.byteLength(value) > VISUALIZATION_MAX_STATE
    )
      throw new Error("Widget state exceeds 16 KiB");
    await writeAtomicText(`${snapshot.path}.state.json`, value);
  }
}
