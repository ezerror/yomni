import { workspaceServices } from "@yomni/plugin-sdk/workspace-services";
import type { PluginContext } from "@yomni/contracts/plugin";
import type { DesktopPluginCapabilities } from "@yomni/plugin-sdk/desktop";

import type { PluginModule } from "@yomni/contracts";
import { windowsOpenWith, type OpenWithApplication } from "./windows-open-with";
import { copyEntry } from "./copy-entry";
import {
  defaultApplication,
  type DefaultApplication,
} from "./default-application";
import { gitStatus } from "./git-status";
import {
  previewKind,
  unsupportedFormat,
  MAX_EDIT_BYTES,
  TEXT_PAGE_BYTES,
} from "./preview-formats";
import manifest from "../yomni-manifest.json";
import { operationErrorDetail } from "@yomni/contracts";
import { spawn } from "@yomni/plugin-sdk/workspace-process";
import { remoteTransport, withFileCommands, fileCommand } from "./files";
import { access } from "@yomni/plugin-sdk/workspace-fs";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "./files";
import {
  basename,
  isRemotePath,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "@yomni/plugin-sdk/workspace-path";
import { definePlugin, type PluginCommandExecution } from "@yomni/plugin-sdk";
import { type ToolContext } from "@yomni/plugin-sdk/agent";
import createIgnore, { type Ignore } from "ignore";

type DomainPluginContext = PluginContext & DesktopPluginCapabilities;

const MAX_TEXT_BYTES = MAX_EDIT_BYTES;
const MAX_ENTRIES = 2000;
const MAX_SEARCHED = 200_000;
const MAX_RESULTS = 200;
const openerCandidates =
  process.platform === "win32"
    ? [
        {
          id: "cursor",
          label: "Cursor",
          paths: [
            process.env.LOCALAPPDATA &&
              join(
                process.env.LOCALAPPDATA,
                "Programs",
                "cursor",
                "Cursor.exe",
              ),
            process.env.ProgramFiles &&
              join(process.env.ProgramFiles, "Cursor", "Cursor.exe"),
          ],
        },
        {
          id: "zed",
          label: "Zed",
          paths: [
            process.env.LOCALAPPDATA &&
              join(process.env.LOCALAPPDATA, "Programs", "Zed", "Zed.exe"),
          ],
        },
      ]
    : [];
async function availableOpeners() {
  const found: { id: string; label: string; executable: string }[] = [];
  for (const candidate of openerCandidates)
    for (const executable of candidate.paths) {
      if (!executable) continue;
      if (
        await access(executable).then(
          () => true,
          () => false,
        )
      ) {
        found.push({ id: candidate.id, label: candidate.label, executable });
        break;
      }
    }
  return found;
}
async function launchFile(target: string, opener: unknown) {
  if (isRemotePath(target)) throw new Error("远程文件请在宿主中查看或编辑");
  const id = text(opener, "opener");
  let executable: string;
  let args: string[];
  if (id === "choose-app") {
    if (process.platform !== "win32")
      throw new Error("系统应用选择器仅支持 Windows");
    executable = "rundll32.exe";
    args = ["shell32.dll,OpenAs_RunDLL", target];
  } else if (id === "folder") {
    executable =
      process.platform === "win32"
        ? "explorer.exe"
        : process.platform === "darwin"
          ? "open"
          : "xdg-open";
    args =
      process.platform === "win32" ? [`/select,${target}`] : [dirname(target)];
  } else if (id === "default") {
    executable =
      process.platform === "win32"
        ? "rundll32.exe"
        : process.platform === "darwin"
          ? "open"
          : "xdg-open";
    args =
      process.platform === "win32"
        ? ["url.dll,FileProtocolHandler", target]
        : [target];
  } else {
    const selected = (await availableOpeners()).find((item) => item.id === id);
    if (!selected) throw new Error("所选编辑器不可用");
    executable = selected.executable;
    args = [target];
  }
  await new Promise<void>((resolve, reject) => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    const child = spawn(executable, args, {
      detached: true,
      env,
      shell: false,
      stdio: "ignore",
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
type Entry = {
  name: string;
  path: string;
  kind: "file" | "directory";
  size?: number;
  extension?: string;
};
type Result =
  | { type: "git-status"; entries: import("./git-status").GitEntry[] }
  | { type: "listing"; path: string; entries: Entry[] }
  | {
      type: "search";
      query: string;
      entries: Entry[];
      scanned: number;
      truncated: boolean;
    }
  | {
      type: "file";
      path: string;
      content: string;
      version: string;
      size: number;
      external?: boolean;
      previewKind?: import("./preview-formats").PreviewKind | "unsupported";
      source?: string;
      mimeType?: string;
      readOnly?: boolean;
      deferred?: boolean;
      textPage?: { offset: number; nextOffset: number; eof: boolean };
    }
  | {
      type: "changed";
      path?: string;
      removed?: string;
      parent: string;
      entries: Entry[];
      version?: string;
    };

type ActionOutput = { root: string; result: Result };
async function ignoreRules(root: string): Promise<Ignore> {
  const rules = createIgnore();
  for (const content of await Promise.all(
    [".gitignore", ".ignore"].map((name) =>
      readFile(join(root, name), "utf8").catch(() => ""),
    ),
  )) {
    if (content) rules.add(content);
  }
  return rules;
}
const ignored = (rules: Ignore, path: string, directory: boolean) =>
  !!path && rules.ignores(directory ? `${path}/` : path);
const parse = (value?: string): Record<string, unknown> => {
  if (!value || value.length > MAX_TEXT_BYTES + 10_000)
    throw new Error("无效或过大的请求");
  const parsed: unknown = JSON.parse(value);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("无效请求");
  return parsed as Record<string, unknown>;
};
const text = (value: unknown, key: string, allowEmpty = false) => {
  if (typeof value !== "string" || (!allowEmpty && !value.trim()))
    throw new Error(`${key} 无效`);
  return value;
};
const rootOf = async (context: ToolContext) => {
  if (!context.workspacePath) throw new Error("请先打开一个项目");
  return realpath(context.workspacePath);
};
const cleanRelative = (value: unknown) => {
  const raw = text(value ?? "", "path", true)
    .replace(/\\/g, "/")
    .replace(/^\.\//, "");
  if (isAbsolute(raw) || raw.split("/").some((part) => part === ".."))
    throw new Error("路径超出项目范围");
  if (raw.split("/").includes(".git")) throw new Error("不允许访问 .git");
  return raw.replace(/^\/+|\/+$/g, "");
};
const inside = (root: string, target: string, allowRoot = false) => {
  const rel = relative(root, target);
  return (
    (allowRoot && !rel) ||
    (!!rel &&
      !isAbsolute(rel) &&
      rel !== ".." &&
      !rel.startsWith(`..\\`) &&
      !rel.startsWith("../"))
  );
};
async function existing(root: string, value: unknown, allowRoot = false) {
  const rel = cleanRelative(value);
  const target = !rel && allowRoot ? root : await realpath(resolve(root, rel));
  if (!inside(root, target, allowRoot))
    throw new Error("路径超出项目范围或指向符号链接");
  return { rel, target };
}
async function destination(root: string, value: unknown) {
  const rel = cleanRelative(value);
  if (!rel) throw new Error("不能修改项目根目录");
  const target = resolve(root, rel);
  const parent = await realpath(dirname(target));
  if (!inside(root, parent, true)) throw new Error("目标路径超出项目范围");
  return { rel, target };
}
async function list(root: string, value: unknown): Promise<Entry[]> {
  const [{ rel, target, items }, rules] = await Promise.all([
    existing(root, value, true).then(async (resolved) => ({
      ...resolved,
      items: await readdir(resolved.target, { withFileTypes: true }),
    })),
    ignoreRules(root),
  ]);
  if (items.length > MAX_ENTRIES)
    throw new Error(`目录项目超过 ${MAX_ENTRIES} 项`);
  const entries = await Promise.all(
    items
      .filter((item) => {
        const path = rel ? `${rel}/${item.name}` : item.name;
        return (
          !item.isSymbolicLink() &&
          item.name !== ".git" &&
          !ignored(rules, path, item.isDirectory())
        );
      })
      .map(async (item) => {
        const path = rel ? `${rel}/${item.name}` : item.name;
        if (item.isDirectory())
          return { name: item.name, path, kind: "directory" as const };
        const listedSize = (item as typeof item & { size?: number }).size;
        const size =
          isRemotePath(root) && typeof listedSize === "number"
            ? listedSize
            : (await stat(join(target, item.name))).size;
        return {
          name: item.name,
          path,
          kind: "file" as const,
          size,
          extension: extname(item.name).toLowerCase(),
        };
      }),
  );
  return entries.sort((a, b) =>
    a.kind === b.kind
      ? a.name.localeCompare(b.name, undefined, { numeric: true })
      : a.kind === "directory"
        ? -1
        : 1,
  );
}
async function search(
  root: string,
  value: unknown,
  signal: AbortSignal,
  scope?: unknown,
): Promise<Result> {
  const query = text(value, "query").trim();
  if (query.length > 200) throw new Error("搜索词过长");
  const needle = query.replace(/\\/g, "/").toLocaleLowerCase();
  const rules = await ignoreRules(root);
  const base = scope ? await existing(root, scope) : { rel: "", target: root };
  const queue = [{ path: base.rel, target: base.target }];
  const entries: Entry[] = [];
  let scanned = 0;
  while (
    queue.length &&
    scanned < MAX_SEARCHED &&
    entries.length < MAX_RESULTS
  ) {
    signal.throwIfAborted();
    const current = queue.shift()!;
    const items = await readdir(current.target, { withFileTypes: true }).catch(
      () => [],
    );
    for (const item of items) {
      signal.throwIfAborted();
      if (++scanned > MAX_SEARCHED) break;
      const path = current.path ? `${current.path}/${item.name}` : item.name;
      if (
        item.name === ".git" ||
        item.isSymbolicLink() ||
        ignored(rules, path, item.isDirectory())
      )
        continue;
      if (item.isDirectory())
        queue.push({ path, target: join(current.target, item.name) });
      else if ((needle.includes("/") ? path : item.name).toLocaleLowerCase().includes(needle)) {
        const listedSize = (item as typeof item & { size?: number }).size;
        const size =
          isRemotePath(root) && typeof listedSize === "number"
            ? listedSize
            : (await stat(join(current.target, item.name))).size;
        entries.push({
          name: item.name,
          path,
          kind: "file",
          size,
          extension: extname(item.name).toLowerCase(),
        });
        if (entries.length >= MAX_RESULTS) break;
      }
    }
  }
  return {
    type: "search",
    query,
    entries,
    scanned,
    truncated: queue.length > 0 || scanned >= MAX_SEARCHED,
  };
}
async function read(
  root: string,
  value: unknown,
  offset?: unknown,
  expectedVersion?: unknown,
): Promise<Result> {
  const { rel, target } = await existing(root, value);
  return readTarget(target, rel, false, offset, expectedVersion);
}
async function readTarget(
  target: string,
  displayPath: string,
  external = false,
  offset?: unknown,
  expectedVersion?: unknown,
  defer = false,
): Promise<Extract<Result, { type: "file" }>> {
  const info = await stat(target);
  if (!info.isFile()) throw new Error("请选择文件");
  const version = `${info.mtimeMs}:${info.size}`;
  const base = {
    type: "file" as const,
    path: displayPath,
    content: "",
    version,
    size: info.size,
    ...(external ? { external: true } : {}),
  };
  const kind = previewKind(displayPath);
  if (kind) {
    const media = await fileCommand("yomni.fs.read", {
      operation: "preview",
      path: target,
    });
    return {
      ...base,
      previewKind: kind,
      source: media.url,
      mimeType: media.mimeType,
      readOnly: true,
    };
  }
  if (unsupportedFormat(displayPath))
    return { ...base, previewKind: "unsupported", readOnly: true };
  if (defer && info.size > 512 * 1024) return { ...base, deferred: true };
  if (info.size > MAX_TEXT_BYTES || offset !== undefined) {
    const position = offset === undefined ? 0 : offset;
    if (
      typeof position !== "number" ||
      !Number.isSafeInteger(position) ||
      position < 0
    )
      throw new Error("无效的文本页位置");
    const page = await fileCommand("yomni.fs.read", {
      operation: "readChunk",
      path: target,
      offset: position,
      length: TEXT_PAGE_BYTES,
      ...(typeof expectedVersion === "string" ? { expectedVersion } : {}),
    });
    let bytes = Buffer.from(page.content, "base64");
    if (bytes.includes(0))
      return { ...base, previewKind: "unsupported", readOnly: true };
    // End pages on a UTF-8 boundary, then resume at that exact byte on the next page.
    if (!page.eof && bytes.length) {
      let lead = bytes.length - 1;
      while (lead > 0 && (bytes[lead]! & 0xc0) === 0x80) lead--;
      const first = bytes[lead]!;
      const width = first < 0x80 ? 1 : first < 0xe0 ? 2 : first < 0xf0 ? 3 : 4;
      if (lead + width > bytes.length) bytes = bytes.subarray(0, lead);
    }
    return {
      ...base,
      version: page.version,
      content: bytes.toString("utf8"),
      readOnly: true,
      textPage: {
        offset: position,
        nextOffset: position + bytes.length,
        eof: page.eof,
      },
    };
  }
  const remote = isRemotePath(target)
    ? ((await remoteTransport().file("readVersion", [
        target,
        { maxBytes: MAX_TEXT_BYTES },
      ])) as { content: Buffer | null; version: unknown })
    : undefined;
  if (remote && !remote.content) throw new Error("文件已不存在，请重新打开");
  const bytes = remote?.content ?? (await readFile(target));
  if (bytes.length > MAX_TEXT_BYTES)
    throw new Error("文件大小已变化，请重新打开");
  if (bytes.includes(0))
    return { ...base, previewKind: "unsupported", readOnly: true };
  return {
    ...base,
    content: bytes.toString("utf8"),
    version: remote ? JSON.stringify(remote.version) : version,
  };
}
async function resourceFile(
  root: string,
  resource?: string,
): Promise<Extract<Result, { type: "file" }> | undefined> {
  const resolved = await resourceTarget(root, resource);
  if (resolved && (await stat(resolved.target)).isDirectory()) return undefined;
  return resolved
    ? ((await readTarget(
        resolved.target,
        resolved.path,
        resolved.external,
        undefined,
        undefined,
        true,
      )) as Extract<Result, { type: "file" }>)
    : undefined;
}
async function resourceDirectory(root: string, resource?: string) {
  const resolved = await resourceTarget(root, resource);
  return resolved && (await stat(resolved.target)).isDirectory()
    ? resolved
    : undefined;
}
async function resourceTarget(
  root: string,
  resource?: string,
  allowMissing = false,
) {
  if (!resource) return undefined;
  let requested = text(parse(resource).path, "path");
  if (requested.startsWith("file://")) {
    const url = new URL(requested);
    requested = decodeURIComponent(url.pathname).replace(
      /^\/([a-zA-Z]:\/)/,
      "$1",
    );
  }
  const candidate = isRemotePath(root)
    ? resolve(root, requested)
    : isAbsolute(requested)
      ? requested
      : resolve(root, cleanRelative(requested));
  const target = await realpath(candidate).catch((error) => {
    if (
      !allowMissing ||
      !["ENOENT", "ENOTDIR"].includes(
        String((error as NodeJS.ErrnoException).code),
      )
    )
      throw error;
    return candidate;
  });
  if (inside(root, target)) {
    const rel = relative(root, target).replace(/\\/g, "/");
    return { target, path: rel, external: false };
  }
  const parts = target.toLowerCase().split(/[\\/]/);
  if (
    parts.some((part) => [".ssh", ".aws", ".gnupg", ".git"].includes(part)) ||
    parts.some((part) => part === ".env" || part.startsWith(".env.")) ||
    [".pem", ".key", ".p12", ".pfx"].includes(extname(target).toLowerCase())
  )
    throw new Error("不允许预览敏感凭据文件");
  return { target, path: target, external: true };
}
async function changed(
  root: string,
  path: string,
  version?: string,
  removed?: string,
): Promise<Result> {
  const parent = dirname(path).replace(/\\/g, "/").replace(/^\.$/, "");
  return {
    type: "changed",
    path,
    parent,
    entries: await list(root, parent),
    ...(version ? { version } : {}),
    ...(removed ? { removed } : {}),
  };
}

async function executeFileCommand(
  id: string,
  input: Record<string, unknown>,
  execution: PluginCommandExecution,
  openPanel?: (path: string, context: ToolContext) => Promise<void>,
): Promise<{
  root: string;
  saveAs?: {
    saved: boolean;
    sourceReplaced?: boolean;
    version?: string;
    size?: number;
  };
  defaultApplication?: DefaultApplication;
  applications?: OpenWithApplication[];
  paths?: { absolute: string; relative: string };
  result?: Result;
  changes?: {
    cursor: string;
    paths: string[];
    reset: boolean;
    mode: "native" | "poll";
  };
  versions?: { path: string; stamp: string | null }[];
}> {
  return withFileCommands(execution, async () => {
    const { context, request } = execution;
    context.signal.throwIfAborted();
    const workspaceRoot = await rootOf(context);
    // A stale reference must not block another tree entry. Keep its external
    // classification; every actual target is still authorized by the host.
    const allowMissingReference = [
      "watch",
      "sync",
      "read",
      "list",
      "search",
    ].includes(id);
    const opened = await resourceTarget(
      workspaceRoot,
      request.resource,
      allowMissingReference,
    );
    const directory =
      opened &&
      (
        await stat(opened.target).catch((error) => {
          if (
            !allowMissingReference ||
            !["ENOENT", "ENOTDIR"].includes(
              String((error as NodeJS.ErrnoException).code),
            )
          )
            throw error;
          return undefined;
        })
      )?.isDirectory()
        ? opened
        : undefined;
    const root = directory?.target ?? workspaceRoot;
    if (
      opened?.external &&
      !(
        directory
          ? [
              "list",
              "search",
              "read",
              "open",
              "default-application",
              "save-as",
              "context-action",
              "watch",
              "sync",
            ]
          : [
              "read",
              "open",
              "default-application",
              "save-as",
              "context-action",
              "watch",
              "sync",
            ]
      ).includes(id)
    )
      throw new Error("项目外文件仅支持只读预览");
    if (id === "follow-link") {
      const source = await existing(root, input.path);
      const href = decodeURIComponent(
        text(input.href, "href").split(/[?#]/, 1)[0]!,
      );
      if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || /^[\\/]/.test(href))
        throw new Error("Invalid local file link");
      const candidate = resolve(
        dirname(source.target),
        href.replace(/\\/g, "/"),
      );
      if (!inside(root, candidate)) throw new Error("路径超出项目范围");
      const linked = await existing(root, relative(root, candidate));
      if (!(await stat(linked.target)).isFile())
        throw new Error("链接目标不是文件");
      const outcome = (await execution.command.execute("yomni.files.open", {
        path: linked.target,
      })) as { opened?: boolean; fileManagerTarget?: string } | undefined;
      context.signal.throwIfAborted();
      // Only our selected provider returns this hand-off. Other providers own navigation.
      if (outcome?.fileManagerTarget === linked.target) {
        if (input.multiple === true)
          return { root, result: await read(root, linked.rel) };
        if (!openPanel) throw new Error("Panel navigation unavailable");
        await openPanel(linked.target, context);
        return { root };
      }
      if (outcome?.opened === false) return { root };
      if (!outcome?.opened) throw new Error("文件未打开");
      return { root };
    }
    if (id === "watch") {
      const changes = await fileCommand("yomni.fs.read", {
        operation: "watch",
        path: opened?.external && !directory ? opened.path : root,
        ...(typeof input.cursor === "string" ? { cursor: input.cursor } : {}),
      });
      if (changes.paths.length && !(opened?.external && !directory)) {
        const rules = await ignoreRules(root);
        changes.paths = changes.paths.filter(
          (path: string) =>
            !path ||
            path.startsWith(".git/") ||
            path === ".git" ||
            !ignored(rules, path, false),
        );
      }
      return { root, changes };
    }
    if (id === "sync") {
      const versions = [];
      for (const path of input.paths as string[]) {
        context.signal.throwIfAborted();
        try {
          const source =
            opened?.external && !directory
              ? opened.path
              : (await existing(root, path)).target;
          if (opened?.external && !directory && path !== opened.path)
            throw new Error("File reference changed");
          const info = await stat(source);
          versions.push({ path, stamp: `${info.mtimeMs}:${info.size}` });
        } catch (error) {
          if (
            !["ENOENT", "ENOTDIR"].includes(
              String((error as NodeJS.ErrnoException).code),
            )
          )
            throw error;
          versions.push({ path, stamp: null });
        }
      }
      return { root, versions };
    }
    if (id === "git-status")
      return {
        root,
        result: {
          type: "git-status",
          entries: await gitStatus(root, context.signal),
        },
      };
    if (id === "save-as") {
      const source =
        opened?.external && !directory
          ? opened.path
          : (await existing(root, input.path)).target;
      const saveAs = (await execution.command.execute("yomni.files.save-as", {
        path: source,
        expectedVersion: text(input.version, "version"),
        ...(typeof input.content === "string"
          ? { content: input.content }
          : {}),
      })) as {
        saved: boolean;
        sourceReplaced?: boolean;
        version?: string;
        size?: number;
      };
      return { root, saveAs };
    }
    if (id === "context-action") {
      const source =
        opened?.external && !directory
          ? { target: opened.path, rel: opened.path }
          : await existing(root, input.path || "", true);
      const action = String(input.action);
      if (action === "paths")
        return {
          root,
          paths: {
            absolute: source.target,
            relative:
              relative(workspaceRoot, source.target).replace(/\\/g, "/") || ".",
          },
        };
      if (action === "applications")
        return {
          root,
          applications: await windowsOpenWith(source.target, context.signal),
        };
      if (action === "open-with") {
        await windowsOpenWith(
          source.target,
          context.signal,
          text(input.application, "application"),
        );
        return { root };
      }
      if (action === "choose-app") {
        await launchFile(source.target, "choose-app");
        return { root };
      }
      if (action === "reveal") {
        await launchFile(source.target, "folder");
        return { root };
      }
      if (action === "terminal") {
        await execution.command.execute("yomni.terminal.open", {
          cwd: (await stat(source.target)).isDirectory()
            ? source.target
            : dirname(source.target),
        });
        return { root };
      }
      if (action === "chat") {
        await execution.command.execute("yomni.files.add-to-chat", {
          path: source.target,
        });
        return { root };
      }
      if (action === "paste") {
        if (opened?.external) throw new Error("项目外文件仅支持只读预览");
        const target = await destination(root, input.target);
        const moving = input.move === true;
        if (!source.rel) throw new Error("不能剪切或复制项目根目录");
        try {
          await lstat(target.target);
          throw new Error("目标位置已有同名文件，请先重命名");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        if (
          source.target === target.target ||
          inside(source.target, target.target)
        )
          throw new Error("不能将文件夹粘贴到自身或其子目录");
        if (moving) await rename(source.target, target.target);
        else
          await copyEntry(
            resolve(root, source.rel),
            target.target,
            context.signal,
          );
        return {
          root,
          result: await changed(
            root,
            target.rel,
            undefined,
            moving ? source.rel : undefined,
          ),
        };
      }
      throw new Error("Unknown file context action");
    }
    let result: Result;
    if (id === "open" || id === "default-application") {
      const target =
        opened?.external && !directory
          ? opened.path
          : (await existing(root, input.path)).target;
      context.signal.throwIfAborted();
      if (id === "default-application")
        return {
          root,
          defaultApplication: await defaultApplication(
            target,
            context.signal,
          ).catch((error) => {
            console.warn(
              "[file-manager] Default application query failed",
              error,
            );
            return undefined;
          }),
        };
      await launchFile(target, input.opener);
      return { root };
    } else if (id === "list") {
      const path = cleanRelative(input.path);
      result = { type: "listing", path, entries: await list(root, path) };
    } else if (id === "search")
      result = await search(root, input.query, context.signal, input.path);
    else if (id === "read") {
      result =
        opened?.external && !directory
          ? await readTarget(
              opened.path,
              opened.path,
              true,
              input.offset,
              input.version,
            )
          : await read(root, input.path, input.offset, input.version);
    } else if (id === "save") {
      const { rel, target } = await existing(root, input.path);
      if (previewKind(rel) || unsupportedFormat(rel))
        throw new Error("此格式仅支持预览");
      if ((await stat(target)).size > MAX_TEXT_BYTES)
        throw new Error("大文件仅支持分页只读查看");
      if ((await readFile(target)).includes(0))
        throw new Error("二进制文件仅支持预览");
      const content = text(input.content, "content", true);
      if (Buffer.byteLength(content) > MAX_TEXT_BYTES)
        throw new Error("文件超过 10 MiB，无法直接编辑");
      if (isRemotePath(target)) {
        const expectedVersion = JSON.parse(text(input.version, "version"));
        if (
          expectedVersion?.exists !== true ||
          typeof expectedVersion.sha256 !== "string"
        )
          throw new Error("请重新打开文件以获取远程内容版本");
        const saved = (await remoteTransport().file("writeVersion", [
          target,
          {
            content,
            expectedVersion,
            signal: context.signal,
            workspaceRoot: root,
          },
        ])) as { version: unknown };
        result = await changed(root, rel, JSON.stringify(saved.version));
      } else {
        const info = await stat(target);
        if (`${info.mtimeMs}:${info.size}` !== text(input.version, "version"))
          throw new Error("文件已被其他程序修改，请重新打开后再保存");
        await fileCommand("yomni.fs.write", {
          path: target,
          content,
          expectedVersion: text(input.version, "version"),
        });
        const next = await stat(target);
        result = await changed(root, rel, `${next.mtimeMs}:${next.size}`);
      }
    } else if (id === "create") {
      const { rel, target } = await destination(root, input.path);
      context.signal.throwIfAborted();
      if (input.kind === "directory") await mkdir(target);
      else await writeFile(target, "", { flag: "wx" });
      result = await changed(root, rel);
    } else if (id === "rename") {
      const source = await existing(root, input.path);
      const target = await destination(root, input.target);
      context.signal.throwIfAborted();
      if (isRemotePath(source.target))
        await remoteTransport().file("renameExclusive", [
          source.target,
          target.target,
        ]);
      else await rename(source.target, target.target);
      result = await changed(root, target.rel, undefined, source.rel);
    } else if (id === "delete") {
      const source = await existing(root, input.path);
      const info = await lstat(source.target);
      context.signal.throwIfAborted();
      await rm(source.target, {
        recursive: info.isDirectory(),
        force: false,
      });
      const parent = dirname(source.rel)
        .replace(/\\/g, "/")
        .replace(/^\.$/, "");
      result = {
        type: "changed",
        parent,
        entries: await list(root, parent),
        removed: source.rel,
      };
    } else throw new Error("未知文件操作");
    context.signal.throwIfAborted();
    return { root, result };
  });
}

const plugin = definePlugin<DomainPluginContext>((yomni) => {
  for (const provider of manifest.declarations.provides.providers)
    yomni.providers.register(provider);
  for (const slot of manifest.declarations.provides.slots)
    yomni.slots.define(slot);
  const definitions = manifest.declarations.provides.commands;
  const ids = definitions.map((d) => d.id.slice("yomni.file-manager.".length));
  for (const declaration of definitions) {
    const name = declaration.id.slice("yomni.file-manager.".length);
    yomni.command.register({
      ...declaration,
      visibility: declaration.visibility as "public" | "private",
      run: async (input, execution) => {
        if (name === "reveal") {
          execution.context.signal.throwIfAborted();
          if (!yomni.context.panels)
            throw new Error("Panel navigation unavailable");
          // A request from our own panel can keep its editor and draft state.
          // The caller decides internal vs host tab after default-provider selection.
          if (execution.request.id === "yomni.file-manager.panel")
            return {
              opened: false,
              fileManagerTarget: (input as { path: string }).path,
            };
          await yomni.context.panels.open(
            "yomni.file-manager.panel",
            JSON.stringify({
              ...(input as Record<string, unknown>),
              navigationId: crypto.randomUUID(),
            }),
            execution.context,
          );
          return { opened: true };
        }
        return executeFileCommand(
          name,
          input as Record<string, unknown>,
          execution,
          async (path, context) => {
            if (!yomni.context.panels)
              throw new Error("Panel navigation unavailable");
            await yomni.context.panels.open(
              "yomni.file-manager.panel",
              JSON.stringify({ path }),
              context,
            );
          },
        );
      },
    });
  }
  yomni.ui.renderer({
    id: "yomni.file-manager.panel",
    scope: "project",
    commands: [
      ...ids
        .filter((name) => name !== "reveal")
        .map((name) => `yomni.file-manager.${name}`),
      "yomni.files.open",
      "yomni.host.browser.open",
      "yomni.terminal.open",
    ],
    commandLimits: {
      maxInputChars: 24 * 1024 * 1024,
      maxResultChars: 24 * 1024 * 1024,
      maxResultValues: 30000,
      timeoutMs: 150000,
    },
    viewLimits: { maxChars: 24 * 1024 * 1024, maxValues: 30000 },
    accepts: "file",
    hostRenderer: "manager",
    restoreVersion: 1,
    launcher: {
      title: "File Manager",
      icon: "folder",
      contentIcon: "file",
      locales: { "zh-CN": { title: "文件管理器" } },
    },
    requiredPermissions: ["yomni.fs.read", "yomni.fs.write", "yomni.process.spawn"],
    async render(request, context, execution) {
      return withFileCommands(execution, async () => {
        let root = context.workspacePath ?? "";
        let opened: Awaited<ReturnType<typeof resourceFile>>;
        let directory: Awaited<ReturnType<typeof resourceDirectory>>;
        let rootEntries: Entry[] | undefined;
        let rootError: string | undefined;
        let resourceError: string | undefined;
        try {
          root = await rootOf(context);
          try {
            directory = await resourceDirectory(root, request.resource);
          } catch (error) {
            resourceError = operationErrorDetail(error);
          }
          root = directory?.target ?? root;
          rootEntries = await list(root, "");
        } catch (error) {
          rootError = operationErrorDetail(error);
          rootEntries = [];
        }
        if (!rootError && !resourceError) {
          try {
            if (!directory) opened = await resourceFile(root, request.resource);
          } catch (error) {
            resourceError = operationErrorDetail(error);
          }
          if (opened?.external) rootEntries = [];
        }
        return {
          title: request.locale.startsWith("zh")
            ? "文件管理器"
            : "File Manager",
          data: {
            rootName: basename(root),
            allowPluginMenu: !directory?.external,
            menuBasePath:
              directory && !directory.external ? directory.path : "",
            canOpenExternally: !isRemotePath(
              opened?.external ? opened.path : root,
            ),
            ...(rootEntries ? { rootEntries } : {}),
            ...(rootError ? { rootError } : {}),
            ...(resourceError ? { resourceError } : {}),
            ...(opened
              ? {
                  resourceFile: opened,
                  resourceLocation: parse(request.resource ?? "{}"),
                }
              : {}),
            openers: (isRemotePath(root) || rootError
              ? []
              : await availableOpeners()
            ).map(({ id, label }) => ({
              id,
              label,
            })),
          },
          children: [],
        };
      });
    },
  });
});
export const activate: PluginModule<DomainPluginContext>["activate"] = async (
  context,
) => {
  workspaceServices(context);
  return {
    ...(await plugin.activate(context)),
  };
};
