import { createHash, randomUUID } from "node:crypto";
import {
  cp,
  lstat,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, resolve, relative, extname } from "node:path";
import type { Session } from "electron";
import { extractZip, ZipLimitError } from "../extensions/skill-package";
import { BrowserExtensionInstallError } from "./browser-extension-errors";
import { readJson, writeJson } from "../infrastructure/atomic-json";

export const BROWSER_EXTENSION_LIMITS = {
  downloadBytes: 50 * 1024 * 1024,
  expandedBytes: 256 * 1024 * 1024,
  entries: 10000,
} as const;

export interface BrowserExtensionInfo {
  id: string;
  name: string;
  version: string;
  description: string;
  enabled: boolean;
  loaded?: boolean;
  permissions: string[];
  warning?: string;
  pinned?: boolean;
  icon?: string;
  hasPopup?: boolean;
  hasOptions?: boolean;
}
interface Installed extends BrowserExtensionInfo {
  directory: string;
}
export type BrowserExtensionSource =
  | { source: "directory" | "crx"; path: string }
  | { source: "store"; id: string };

export function chromiumExtensionId(value: string): string {
  const trimmed = value.trim();
  if (/^[a-p]{32}$/.test(trimmed)) return trimmed;
  const url = new URL(trimmed);
  const id = url.pathname.split("/").filter(Boolean).at(-1) ?? "";
  if (
    url.protocol !== "https:" ||
    url.hostname !== "chromewebstore.google.com" ||
    !/^[a-p]{32}$/.test(id)
  )
    throw new Error("请输入 Chrome 网上应用店链接或有效扩展 ID");
  return id;
}

/** CRX envelopes are unpacked explicitly; Electron only accepts unpacked extensions. */
export function crxPayload(data: Buffer): { zip: Buffer; key?: string } {
  if (data.length < 12 || data.toString("ascii", 0, 4) !== "Cr24")
    throw new Error("无效的 CRX 扩展文件");
  const version = data.readUInt32LE(4);
  let offset: number;
  let key: Buffer | undefined;
  if (version === 2) {
    if (data.length < 16) throw new Error("CRX 文件不完整");
    const length = data.readUInt32LE(8);
    offset = 16 + length + data.readUInt32LE(12);
    key = data.subarray(16, 16 + length);
  } else if (version === 3) {
    offset = 12 + data.readUInt32LE(8);
    const fields = protobufFields(data.subarray(12, offset));
    const signed = fields.find(([field]) => field === 10000)?.[1];
    const crxId =
      signed && protobufFields(signed).find(([field]) => field === 1)?.[1];
    for (const [field, proof] of fields) {
      if (field !== 2 && field !== 3) continue;
      key = protobufFields(proof).find(([number]) => number === 1)?.[1];
      if (
        key &&
        crxId &&
        createHash("sha256").update(key).digest().subarray(0, 16).equals(crxId)
      )
        break;
      key = undefined;
    }
  } else throw new Error("不支持此 CRX 版本");
  if (offset + 4 > data.length || data.readUInt32LE(offset) !== 0x04034b50)
    throw new Error("CRX 压缩数据不完整");
  return {
    zip: data.subarray(offset),
    ...(key ? { key: key.toString("base64") } : {}),
  };
}
function protobufFields(data: Buffer): [number, Buffer][] {
  let offset = 0;
  const number = () => {
    let value = 0;
    for (let shift = 0; shift < 35 && offset < data.length; shift += 7) {
      const byte = data[offset++]!;
      value += (byte & 127) * 2 ** shift;
      if (!(byte & 128)) return value;
    }
    throw new Error("无效的 CRX 标头");
  };
  const fields: [number, Buffer][] = [];
  while (offset < data.length) {
    const tag = number();
    if ((tag & 7) !== 2) throw new Error("不支持的 CRX 标头");
    const length = number();
    if (offset + length > data.length) throw new Error("CRX 标头不完整");
    fields.push([tag >>> 3, data.subarray(offset, offset + length)]);
    offset += length;
  }
  return fields;
}

/** One instance belongs to one plugin owner and its persistent browser session. */
export class BrowserExtensions {
  private restored = new WeakSet<Session>();
  private restoring = new WeakMap<Session, Promise<void>>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private root: string) {}
  private async entries(): Promise<Installed[]> {
    return readJson<Installed[]>(join(this.root, "installed.json"), []);
  }
  private async save(entries: Installed[]) {
    await mkdir(this.root, { recursive: true });
    await writeJson(join(this.root, "installed.json"), entries);
  }
  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.catch(() => {});
    return result;
  }
  async restore(session: Session): Promise<void> {
    if (!session.isPersistent())
      throw new Error("浏览器扩展需要持久浏览器会话");
    if (this.restored.has(session)) return;
    const pending = this.restoring.get(session);
    if (pending) return pending;
    const operation = this.restoreEntries(session);
    this.restoring.set(session, operation);
    try {
      await operation;
    } finally {
      this.restoring.delete(session);
    }
  }
  private async restoreEntries(session: Session): Promise<void> {
    for (const entry of await this.entries()) {
      if (!entry.enabled) continue;
      try {
        await session.extensions.loadExtension(
          join(this.root, entry.directory),
        );
      } catch {
        /* Keep installed state so the user can disable or remove a failed extension. */
      }
    }
    this.restored.add(session);
  }
  async list(session: Session): Promise<BrowserExtensionInfo[]> {
    await this.restore(session);
    return Promise.all(
      (await this.entries()).map(async ({ directory, ...entry }) => {
        const loaded = session.extensions.getExtension(entry.id);
        const manifest = loaded?.manifest as
          Record<string, unknown> | undefined;
        const action = (manifest?.action ?? manifest?.browser_action) as
          { default_popup?: string } | undefined;
        let icon: string | undefined;
        const icons = manifest?.icons as Record<string, unknown> | undefined;
        const iconPath =
          icons?.["32"] ?? icons?.["16"] ?? Object.values(icons ?? {})[0];
        if (typeof iconPath === "string") {
          const base = resolve(this.root, directory);
          const path = resolve(base, iconPath);
          if (
            !relative(base, path).startsWith("..") &&
            [".png", ".jpg", ".webp"].includes(extname(path).toLowerCase())
          ) {
            const bytes = await readFile(path).catch(() => undefined);
            if (bytes && bytes.length <= 128000)
              icon = `data:image/${extname(path).slice(1).replace("jpg", "jpeg")};base64,${bytes.toString("base64")}`;
          }
        }
        return {
          ...entry,
          ...(icon ? { icon } : {}),
          hasPopup: !!action?.default_popup,
          hasOptions: !!(manifest?.options_page || manifest?.options_ui),
          loaded: Boolean(loaded),
          ...(entry.enabled && !loaded
            ? { warning: "扩展未能加载，请检查其 Electron 兼容性" }
            : {}),
        };
      }),
    );
  }
  setPinned(
    session: Session,
    id: string,
    pinned: boolean,
  ): Promise<BrowserExtensionInfo[]> {
    return this.serial(async () => {
      await this.restore(session);
      const entries = await this.entries();
      const entry = entries.find((item) => item.id === id);
      if (!entry) throw new Error("Extension unavailable");
      entry.pinned = pinned;
      await this.save(entries);
      return this.list(session);
    });
  }
  isLoadedUrl(session: Session, value: string): boolean {
    try {
      const url = new URL(value);
      return (
        url.protocol === "chrome-extension:" &&
        Boolean(session.extensions.getExtension(url.hostname))
      );
    } catch {
      return false;
    }
  }
  page(
    session: Session,
    id: string,
    preferOptions = false,
  ): string | undefined {
    const extension = session.extensions.getExtension(id);
    if (!extension) return undefined;
    const manifest = extension.manifest as Record<string, unknown>;
    const action = (manifest.action ?? manifest.browser_action) as
      { default_popup?: unknown } | undefined;
    const options = manifest.options_ui as { page?: unknown } | undefined;
    const page = preferOptions
      ? (options?.page ?? manifest.options_page)
      : (action?.default_popup ?? options?.page ?? manifest.options_page);
    if (
      typeof page !== "string" ||
      !page ||
      /^[a-z]+:|^[/\\]/i.test(page) ||
      page.split(/[\\/]/).includes("..")
    )
      return undefined;
    const url = new URL(page, `chrome-extension://${id}/`);
    return url.protocol === "chrome-extension:" && url.hostname === id
      ? url.href
      : undefined;
  }
  install(
    session: Session,
    source: BrowserExtensionSource,
    options?: {
      signal?: AbortSignal;
      approve?(manifest: Record<string, unknown>): Promise<boolean>;
    },
  ): Promise<BrowserExtensionInfo[]> {
    return this.serial(async () => {
      options?.signal?.throwIfAborted();
      await this.restore(session);
      await mkdir(this.root, { recursive: true });
      const directory = randomUUID();
      const target = join(this.root, directory);
      const zipPath = join(this.root, `${directory}.zip`);
      let loadedId: string | undefined;
      let stage: "download" | "unpack" | "load" | "save" =
        source.source === "directory" ? "unpack" : "download";
      try {
        let expectedId: string | undefined;
        let key: string | undefined;
        if (source.source === "directory") {
          let count = 0,
            size = 0;
          const check = async (path: string): Promise<void> => {
            const stat = await lstat(path);
            if (stat.isSymbolicLink())
              throw new Error("扩展目录不能包含符号链接");
            if (
              ++count > BROWSER_EXTENSION_LIMITS.entries ||
              (size += stat.size) > BROWSER_EXTENSION_LIMITS.expandedBytes
            )
              throw new BrowserExtensionInstallError(
                "unpack",
                "扩展目录超过 10000 项或 256 MB。",
              );
            if (stat.isDirectory())
              for (const name of await readdir(path))
                await check(join(path, name));
            else if (!stat.isFile())
              throw new Error("扩展目录包含不支持的文件");
          };
          await check(source.path);
          await cp(source.path, target, {
            recursive: true,
            dereference: false,
          });
        } else {
          let data: Buffer;
          if (source.source === "store") {
            expectedId = chromiumExtensionId(source.id);
            const url = new URL(
              "https://clients2.google.com/service/update2/crx",
            );
            url.search = new URLSearchParams({
              response: "redirect",
              prodversion: process.versions.chrome ?? "130.0.0.0",
              acceptformat: "crx2,crx3",
              x: `id=${expectedId}&uc`,
            }).toString();
            const response = await session.fetch(url.href, {
              signal: AbortSignal.any([
                AbortSignal.timeout(60000),
                ...(options?.signal ? [options.signal] : []),
              ]),
            });
            if (!response.ok || !response.body)
              throw new BrowserExtensionInstallError(
                "download",
                "无法下载此扩展，请检查网络或尝试从本地 CRX 安装。",
              );
            const chunks: Uint8Array[] = [];
            let size = 0;
            const reader = response.body.getReader();
            while (true) {
              const { done, value: chunk } = await reader.read();
              if (done) break;
              size += chunk.length;
              if (size > BROWSER_EXTENSION_LIMITS.downloadBytes)
                throw new BrowserExtensionInstallError(
                  "download",
                  "扩展下载文件超过 50 MB。",
                );
              chunks.push(chunk);
            }
            data = Buffer.concat(chunks);
          } else {
            if (
              (await lstat(source.path)).size >
              BROWSER_EXTENSION_LIMITS.downloadBytes
            )
              throw new BrowserExtensionInstallError(
                "download",
                "扩展安装文件超过 50 MB。",
              );
            data = await readFile(source.path);
          }
          stage = "unpack";
          const payload = crxPayload(data);
          key = payload.key;
          await writeFile(zipPath, payload.zip, { flag: "wx" });
          await mkdir(target);
          await extractZip(
            zipPath,
            target,
            AbortSignal.any([
              AbortSignal.timeout(60000),
              ...(options?.signal ? [options.signal] : []),
            ]),
            {
              maxEntries: BROWSER_EXTENSION_LIMITS.entries,
              maxBytes: BROWSER_EXTENSION_LIMITS.expandedBytes,
            },
          );
        }
        const manifestPath = join(target, "manifest.json");
        const manifest = JSON.parse(
          await readFile(manifestPath, "utf8"),
        ) as Record<string, unknown>;
        if (
          ![2, 3].includes(Number(manifest.manifest_version)) ||
          typeof manifest.name !== "string" ||
          typeof manifest.version !== "string"
        )
          throw new Error("扩展清单无效");
        if (key && !manifest.key) {
          manifest.key = key;
          await writeFile(manifestPath, JSON.stringify(manifest));
        }
        const entries = await this.entries();
        if (typeof manifest.key === "string") {
          const id = createHash("sha256")
            .update(Buffer.from(manifest.key, "base64"))
            .digest("hex")
            .slice(0, 32)
            .replace(/[0-9a-f]/g, (c) =>
              String.fromCharCode(97 + parseInt(c, 16)),
            );
          if (expectedId && id !== expectedId)
            throw new Error("下载扩展与所选扩展不匹配");
          if (entries.some((entry) => entry.id === id))
            throw new Error("此扩展已安装，请先移除旧版本");
        }
        options?.signal?.throwIfAborted();
        let displayName = manifest.name;
        const message =
          typeof displayName === "string"
            ? /^__MSG_(\w+)__$/i.exec(displayName)?.[1]
            : undefined;
        if (
          message &&
          typeof manifest.default_locale === "string" &&
          /^[a-z_\-]{2,20}$/i.test(manifest.default_locale)
        ) {
          const messages = await readFile(
            join(target, "_locales", manifest.default_locale, "messages.json"),
            "utf8",
          )
            .then(
              (text) =>
                JSON.parse(text) as Record<string, { message?: string }>,
            )
            .catch(() => undefined);
          displayName = messages?.[message]?.message ?? displayName;
        }
        if (
          options?.approve &&
          !(await options.approve({ ...manifest, name: displayName }))
        )
          throw new Error("Extension installation cancelled");
        options?.signal?.throwIfAborted();
        stage = "load";
        const extension = await session.extensions.loadExtension(target);
        loadedId = extension.id;
        options?.signal?.throwIfAborted();
        if (expectedId && loadedId !== expectedId)
          throw new Error("下载扩展与所选扩展不匹配");
        if (entries.some((entry) => entry.id === loadedId))
          throw new Error("此扩展已安装，请先移除旧版本");
        const permissions = [
          ...(Array.isArray(manifest.permissions) ? manifest.permissions : []),
          ...(Array.isArray(manifest.host_permissions)
            ? manifest.host_permissions
            : []),
        ].filter((value): value is string => typeof value === "string");
        entries.push({
          id: extension.id,
          name: extension.name,
          version: extension.version,
          description:
            typeof manifest.description === "string"
              ? manifest.description
              : "",
          enabled: true,
          permissions,
          directory,
        });
        stage = "save";
        await this.save(entries);
        return this.list(session);
      } catch (error) {
        if (loadedId) session.extensions.removeExtension(loadedId);
        await rm(target, {
          recursive: true,
          force: true,
          maxRetries: 10,
          retryDelay: 100,
        });
        if (error instanceof BrowserExtensionInstallError) throw error;
        if (error instanceof ZipLimitError)
          throw new BrowserExtensionInstallError(
            "unpack",
            error.reason === "bytes"
              ? "扩展解压后超过 256 MB。"
              : "扩展解压后超过 10000 项。",
            error,
          );
        if (
          options?.signal?.aborted ||
          (error instanceof Error &&
            error.message === "Extension installation cancelled")
        )
          throw error;
        const message = {
          download: "扩展下载失败，请检查网络后重试。",
          unpack: "扩展安装包无法解包或校验失败。",
          load: "扩展无法加载，当前浏览器可能不支持其所需能力。",
          save: "扩展安装状态无法保存，请检查磁盘空间。",
        }[stage];
        console.warn("Browser extension installation failed", { stage }, error);
        throw new BrowserExtensionInstallError(stage, message, error);
      } finally {
        await rm(zipPath, { force: true });
      }
    });
  }
  setEnabled(
    session: Session,
    id: string,
    enabled: boolean,
  ): Promise<BrowserExtensionInfo[]> {
    return this.serial(async () => {
      await this.restore(session);
      const entries = await this.entries();
      const entry = entries.find((item) => item.id === id);
      if (!entry) throw new Error("扩展不存在");
      if (enabled)
        await session.extensions.loadExtension(
          join(this.root, entry.directory),
        );
      else session.extensions.removeExtension(id);
      entry.enabled = enabled;
      await this.save(entries);
      return this.list(session);
    });
  }
  remove(session: Session, id: string): Promise<BrowserExtensionInfo[]> {
    return this.serial(async () => {
      await this.restore(session);
      const entries = await this.entries();
      const entry = entries.find((item) => item.id === id);
      if (!entry) throw new Error("扩展不存在");
      session.extensions.removeExtension(id);
      await this.save(entries.filter((item) => item !== entry));
      await rm(join(this.root, entry.directory), {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
      return this.list(session);
    });
  }
}
