import type { PluginContext } from "@modera/contracts";
import { join } from "node:path";
import { readJson, writeJson } from "../infrastructure/atomic-json";
import { generateImage } from "./image-generation";
export function localData(
  owner: string,
  allowed: () => boolean,
  browser: () => boolean,
  images: () => boolean = () => false,
  attachment?: (
    id: string,
    context: import("@modera/contracts").ToolContext,
  ) => Promise<Buffer>,
  cli?: {
    connections(): Promise<
      readonly { id: string; name: string; models: readonly string[] }[]
    >;
    generate(
      input: import("./image-generation").ImageRequest,
      context: import("@modera/contracts").ToolContext,
    ): Promise<unknown>;
  },
): NonNullable<PluginContext["localData"]> {
  const check = () => {
    if (!allowed()) throw new Error("Local data capability disabled");
  };
  const encryption = async () => {
    check();
    const { safeStorage } = await import("electron");
    if (
      !safeStorage.isEncryptionAvailable() ||
      safeStorage.getSelectedStorageBackend?.() === "basic_text"
    )
      throw new Error("OS secure storage unavailable");
    return safeStorage;
  };
  const cookies = async () => {
    check();
    if (!browser()) throw new Error("Browser control permission required");
    const { session } = await import("electron");
    return session.fromPartition(`persist:plugin-web-${owner}`).cookies;
  };
  return {
    ...(owner === "modera.imagegen"
      ? {
          imagegen: {
            status: async () => {
              check();
              const { app } = await import("electron");
              const record = await readJson<{ key?: string }>(
                join(app.getPath("userData"), "image-credentials.json"),
                {},
              );
              return {
                configured: !!record.key,
                ...(cli ? { connections: await cli.connections() } : {}),
              };
            },
            save: async (key: string) => {
              check();
              if (
                typeof key !== "string" ||
                !key.trim() ||
                key.length > 1000 ||
                /[\r\n]/.test(key)
              )
                throw new Error("Invalid OpenAI API key");
              const secure = await encryption();
              const { app } = await import("electron");
              await writeJson(
                join(app.getPath("userData"), "image-credentials.json"),
                { key: secure.encryptString(key.trim()).toString("base64") },
              );
            },
            clear: async () => {
              check();
              const { app } = await import("electron");
              await writeJson(
                join(app.getPath("userData"), "image-credentials.json"),
                {},
              );
            },
            generate: async (
              input: import("./image-generation").ImageRequest,
              context: import("@modera/contracts").ToolContext,
            ) => {
              check();
              if (!images())
                throw new Error("Image generation permissions unavailable");
              if (input.provider === "codex-cli") {
                if (!cli) throw new Error("CODEX_IMAGE_UNAVAILABLE");
                return cli.generate(input, context);
              }
              if (input.provider && input.provider !== "openai")
                throw new Error("IMAGE_PROVIDER_UNSUPPORTED");
              const secure = await encryption();
              const { app, nativeImage } = await import("electron");
              const record = await readJson<{ key?: string }>(
                join(app.getPath("userData"), "image-credentials.json"),
                {},
              );
              if (!record.key)
                throw new Error(
                  "IMAGE_NOT_CONFIGURED: save an OpenAI API key in Image generation settings / 请在图片生成设置中保存 OpenAI 密钥",
                );
              let key: string;
              try {
                key = secure.decryptString(Buffer.from(record.key, "base64"));
              } catch {
                throw new Error(
                  "IMAGE_CREDENTIAL_UNAVAILABLE: save the credential again",
                );
              }
              return generateImage(
                input,
                context,
                key,
                fetch,
                async (bytes) => !nativeImage.createFromBuffer(bytes).isEmpty(),
                attachment,
              );
            },
          },
        }
      : {}),
    protect: async (text) =>
      (await encryption()).encryptString(text).toString("base64"),
    unprotect: async (ciphertext) =>
      (await encryption()).decryptString(Buffer.from(ciphertext, "base64")),
    cookies: async () =>
      (await (await cookies()).get({})).map(({ name, domain }) => ({
        name,
        domain: domain ?? "",
      })),
    setCookie: async (cookie) => {
      const store = await cookies();
      await store.set(cookie);
      await store.flushStore();
    },
  };
}
