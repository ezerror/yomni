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
import type { BrowserExtensionNativePort } from "@anypal/contracts";
type Session = BrowserExtensionNativePort & { fetch: typeof globalThis.fetch };
import { extractZip, ZipLimitError } from "./package";
import { BrowserExtensionInstallError } from "./browser-extension-errors";

import { readJson, writeJson } from "./storage";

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
  drain(): Promise<unknown> {
    return this.queue;
  }
  private restored = false;
  private restoring: Promise<void> | undefined;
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
    if (this.restored) return;
    const pending = this.restoring;
    if (pending) return pending;
    const operation = this.restoreEntries(session);
    this.restoring = operation;
    try {
      await operation;
    } finally {
      this.restoring = undefined;
    }
  }
  private async restoreEntries(session: Session): Promise<void> {
    for (const entry of await this.entries()) {
      if (!entry.enabled) continue;
      try {
        await session.load(join(this.root, entry.directory));
      } catch {
        /* Keep installed state so the user can disable or remove a failed extension. */
      }
    }
    this.restored = true;
  }
  async list(session: Session): Promise<BrowserExtensionInfo[]> {
    await this.restore(session);
    const loadedItems = new Map(
      (await session.loaded()).map((item) => [item.id, item]),
    );
    return Promise.all(
      (await this.entries()).map(async ({ directory, ...entry }) => {
        const loaded = loadedItems.get(entry.id);
        const manifest = loaded?.manifest as
          | Record<string, unknown>
          | undefined;
        const action = (manifest?.action ?? manifest?.browser_action) as
          | { default_popup?: string }
          | undefined;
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
        if (source.source === "store") {
          expectedId = chromiumExtensionId(source.id);
          const url = new URL(
            "https://clients2.google.com/service/update2/crx",
          );
          url.searchParams.set("response", "redirect");
          url.searchParams.set("acceptformat", "crx2,crx3");
          url.searchParams.set(
            "prodversion",
            process.versions.chrome ?? "130.0.0.0",
          );
          url.searchParams.set(
            "x",
            new URLSearchParams({ id: expectedId, uc: "" }).toString(),
          );
          const response = await session.fetch(url, {
            signal: options?.signal ?? null,
          });
          if (!response.ok) throw new Error("Extension download failed");
          const chunks: Uint8Array[] = [];
          let downloaded = 0;
          if (!response.body) throw new Error("Extension download is empty");
          for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
            downloaded += chunk.byteLength;
            if (downloaded > BROWSER_EXTENSION_LIMITS.downloadBytes)
              throw new BrowserExtensionInstallError(
                "download",
                "Extension download exceeds 50 MB",
              );
            chunks.push(chunk);
          }
          const payload = crxPayload(Buffer.concat(chunks));
          key = payload.key;
          await writeFile(zipPath, payload.zip, { flag: "wx" });
          await mkdir(target);
          await extractZip(
            zipPath,
            target,
            options?.signal ?? new AbortController().signal,
            {
              maxEntries: BROWSER_EXTENSION_LIMITS.entries,
              maxBytes: BROWSER_EXTENSION_LIMITS.expandedBytes,
            },
          );
          stage = "unpack";
        } else if (source.source === "directory") {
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
          if (
            (await lstat(source.path)).size >
            BROWSER_EXTENSION_LIMITS.downloadBytes
          )
            throw new BrowserExtensionInstallError(
              "download",
              "扩展安装文件超过 50 MB。",
            );
          data = await readFile(source.path);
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
        const extension = await session.load(target);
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
        if (loadedId) await session.unload(loadedId);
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
      if (enabled) await session.load(join(this.root, entry.directory));
      else await session.unload(id);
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
      await session.unload(id);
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
