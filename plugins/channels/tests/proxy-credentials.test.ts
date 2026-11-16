import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { accountProxy } from "../src/adapters/account-proxy";
import { definition, normalizeFields } from "../src/catalog";
import { ChannelStore } from "../src/store";
import type { ChannelAccount } from "../src/types";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

const encryptionKey = randomBytes(32);
const secrets = {
  async protect(value: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", encryptionKey, iv);
    const encrypted = Buffer.concat([
      cipher.update(value, "utf8"),
      cipher.final(),
    ]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString(
      "base64",
    );
  },
  async unprotect(value: string) {
    const data = Buffer.from(value, "base64");
    const decipher = createDecipheriv(
      "aes-256-gcm",
      encryptionKey,
      data.subarray(0, 12),
    );
    decipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([
      decipher.update(data.subarray(28)),
      decipher.final(),
    ]).toString("utf8");
  },
};

async function fixture(
  kind: "telegram" | "discord",
  legacy?: Record<string, unknown>,
) {
  const directory = await mkdtemp(join(tmpdir(), "yomni-proxy-credentials-"));
  directories.push(directory);
  const path = join(directory, "channels.json");
  const account: ChannelAccount = {
    id: "legacy-account",
    kind,
    name: "Proxy fixture",
    projectId: "project",
    enabled: true,
    fields: { bot_token: "fixture-bot-token", allow_all_channels: false },
    selection: {
      profileId: "profile",
      model: "model",
      reasoningEffort: "medium",
    },
    responseMode: "invoke",
    showThinking: false,
    showToolHints: false,
  };
  if (legacy) {
    const { fields, ...rest } = account;
    await writeFile(
      path,
      JSON.stringify({
        version: 1,
        accounts: [
          {
            ...rest,
            protectedFields: await secrets.protect(
              JSON.stringify({ ...fields, ...legacy }),
            ),
          },
        ],
        routes: [],
        seen: [],
      }),
    );
  }
  const store = new ChannelStore(path, secrets);
  await store.initialize();
  return { store, account, path };
}

describe.each(["telegram", "discord"] as const)(
  "%s proxy credential boundary",
  (kind) => {
    it("declares separate proxy credentials as a secret field", () => {
      expect(
        definition(kind).fields.find((field) => field.key === "http_proxy_auth")
          ?.secret,
      ).toBe(true);
    });

    it("extracts credentials before a draft can be merged with previous secrets", () => {
      expect(
        normalizeFields(kind, {
          http_proxy: "http://new-user:new-password@proxy.test:8080",
          http_proxy_auth: "",
        }),
      ).toMatchObject({
        http_proxy: "http://proxy.test:8080/",
        http_proxy_auth: "new-user:new-password",
      });
    });

    it("publishes only a credential-free URL and configured secret status through save and reload", async () => {
      const { store, account, path } = await fixture(kind);
      const saved = await store.save({
        ...account,
        fields: {
          ...account.fields,
          http_proxy:
            "http://private-user:private-password@proxy.test:8080/path?region=local",
        },
      });
      expect(saved.fields).toMatchObject({
        http_proxy: "http://proxy.test:8080/path?region=local",
        http_proxy_auth: "private-user:private-password",
      });
      const [publicAccount] = await store.publicAccounts();
      expect(publicAccount.fields.http_proxy).toBe(
        "http://proxy.test:8080/path?region=local",
      );
      expect(publicAccount.fields).not.toHaveProperty("http_proxy_auth");
      expect(publicAccount.secretKeys).toContain("http_proxy_auth");
      const disk = await readFile(path, "utf8");
      const protectedFields = JSON.parse(disk).accounts[0].protectedFields;
      for (const hidden of [
        "private-user",
        "private-password",
        "fixture-bot-token",
        protectedFields,
      ])
        expect(JSON.stringify(publicAccount)).not.toContain(hidden);
      expect(disk).not.toContain("private-user");
      expect(disk).not.toContain("private-password");
      await store.save({
        ...saved,
        fields: { ...publicAccount.fields, http_proxy_auth: "", bot_token: "" },
      });
      const reopened = new ChannelStore(path, secrets);
      await reopened.initialize();
      expect((await reopened.accounts())[0].fields).toMatchObject({
        http_proxy: "http://proxy.test:8080/path?region=local",
        http_proxy_auth: "private-user:private-password",
        bot_token: "fixture-bot-token",
      });
    });

    it("gives explicitly supplied separate credentials priority over embedded URL credentials", async () => {
      const { store, account } = await fixture(kind);
      const saved = await store.save({
        ...account,
        fields: {
          ...account.fields,
          http_proxy: "http://ignored-user:ignored-password@proxy.test:8080",
          http_proxy_auth: "explicit-user:explicit-password",
        },
      });
      expect(saved.fields.http_proxy).toBe("http://proxy.test:8080/");
      expect(saved.fields.http_proxy_auth).toBe(
        "explicit-user:explicit-password",
      );
      expect(JSON.stringify(await store.publicAccounts())).not.toContain(
        "ignored-user",
      );
    });

    it.each([undefined, ""])(
      "replaces old credentials from a new URL when separate auth is %s",
      async (http_proxy_auth) => {
        const { store, account } = await fixture(kind);
        const saved = await store.save({
          ...account,
          fields: {
            ...account.fields,
            http_proxy: "http://proxy.test:8080",
            http_proxy_auth: "old-user:old-password",
          },
        });
        const edited = await store.save({
          ...saved,
          fields: {
            http_proxy: "http://new-user:new-password@next-proxy.test:8081",
            http_proxy_auth,
          },
        });
        expect(edited.fields.http_proxy).toBe("http://next-proxy.test:8081/");
        expect(edited.fields.http_proxy_auth).toBe("new-user:new-password");
        if (kind === "discord")
          expect(edited.fields.allow_all_channels).toBe(false);
      },
    );

    it.each([undefined, ""])(
      "preserves old credentials for a plain URL when separate auth is %s",
      async (http_proxy_auth) => {
        const { store, account } = await fixture(kind);
        const saved = await store.save({
          ...account,
          fields: {
            ...account.fields,
            http_proxy: "http://proxy.test:8080",
            http_proxy_auth: "saved-user:saved-password",
          },
        });
        const edited = await store.save({
          ...saved,
          fields: {
            http_proxy: "http://next-proxy.test:8081",
            http_proxy_auth,
          },
        });
        expect(edited.fields.http_proxy_auth).toBe("saved-user:saved-password");
        expect(edited.fields.http_proxy).toBe("http://next-proxy.test:8081/");
      },
    );

    it("normalizes encrypted legacy URL credentials in memory without writing during reads", async () => {
      const { store, path } = await fixture(kind, {
        http_proxy: "http://legacy-user:legacy-password@legacy-proxy.test:8080",
      });
      const before = await readFile(path, "utf8");
      const [account] = await store.accounts();
      expect(account.fields).toMatchObject({
        http_proxy: "http://legacy-proxy.test:8080/",
        http_proxy_auth: "legacy-user:legacy-password",
      });
      const [publicAccount] = await store.publicAccounts();
      expect(publicAccount.fields.http_proxy).toBe(
        "http://legacy-proxy.test:8080/",
      );
      expect(publicAccount.secretKeys).toContain("http_proxy_auth");
      expect(JSON.stringify(publicAccount)).not.toContain("legacy-user");
      expect(JSON.stringify(publicAccount)).not.toContain(
        JSON.parse(before).accounts[0].protectedFields,
      );
      expect(await readFile(path, "utf8")).toBe(before);
      await store.save({
        ...account,
        fields: { ...publicAccount.fields, http_proxy_auth: "" },
      });
      expect((await store.accounts())[0].fields.http_proxy_auth).toBe(
        "legacy-user:legacy-password",
      );
      const stored = JSON.parse(
        await secrets.unprotect(
          JSON.parse(await readFile(path, "utf8")).accounts[0].protectedFields,
        ),
      );
      expect(stored.http_proxy).toBe("http://legacy-proxy.test:8080/");
    });

    it("keeps legacy independent credentials ahead of legacy URL credentials", async () => {
      const { store } = await fixture(kind, {
        http_proxy:
          "http://ignored-legacy-user:ignored-legacy-password@proxy.test:8080",
        http_proxy_auth: "legacy-explicit:legacy-chosen",
      });
      const [account] = await store.accounts();
      expect(account.fields.http_proxy).toBe("http://proxy.test:8080/");
      expect(account.fields.http_proxy_auth).toBe(
        "legacy-explicit:legacy-chosen",
      );
      expect(JSON.stringify(await store.publicAccounts())).not.toContain(
        "ignored-legacy",
      );
    });

    it("preserves percent-encoded userinfo as the same actual proxy authorization", async () => {
      let authorization: string | undefined;
      const server = createServer();
      server.on("connect", (request, socket) => {
        authorization = request.headers["proxy-authorization"];
        socket.end(
          "HTTP/1.1 502 Fixture Complete\r\nConnection: close\r\n\r\n",
        );
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Missing proxy port");
      const controller = new AbortController();
      try {
        const { store, account } = await fixture(kind);
        const saved = await store.save({
          ...account,
          fields: {
            ...account.fields,
            http_proxy: `http://percent%40user:p%3Ass%25%40@127.0.0.1:${address.port}`,
          },
        });
        expect(saved.fields.http_proxy_auth).toBe(
          "percent%40user:p%3Ass%25%40",
        );
        const proxy = accountProxy(saved, controller.signal);
        await expect(
          fetch("https://target.invalid/", {
            ...proxy.request,
            signal: AbortSignal.timeout(2000),
          }),
        ).rejects.toThrow();
        expect(authorization).toBe(
          `Basic ${Buffer.from("percent@user:p:ss%@").toString("base64")}`,
        );
        const exposed = JSON.stringify(await store.publicAccounts());
        expect(exposed).not.toContain("percent%40user");
        expect(exposed).not.toContain("p%3Ass%25%40");
      } finally {
        controller.abort();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });

    it.each([
      "http://bad-user:bad-password@[",
      "not a URL bad-user:bad-password@proxy.test",
      "ftp://bad-user:bad-password@proxy.test",
      "http://bad-user:bad%invalid@proxy.test",
    ])(
      "rejects invalid new proxy input without including its userinfo (%#)",
      async (http_proxy) => {
        const { store, account } = await fixture(kind);
        const error = await store
          .save({ ...account, fields: { ...account.fields, http_proxy } })
          .then(
            () => undefined,
            (error: unknown) => error,
          );
        expect(error).toBeInstanceOf(Error);
        expect(String(error)).not.toContain("bad-user");
        expect(String(error)).not.toContain("bad-password");
        expect(String(error)).not.toContain(http_proxy);
      },
    );

    it("fails closed for malformed legacy URLs in public snapshots without rewriting encrypted data", async () => {
      const { store, path } = await fixture(kind, {
        http_proxy: "http://malformed-user:malformed-password@[",
      });
      const before = await readFile(path, "utf8");
      const [publicAccount] = await store.publicAccounts();
      expect(publicAccount.fields.http_proxy || "").toBe("");
      expect(JSON.stringify(publicAccount)).not.toContain("malformed-user");
      expect(JSON.stringify(publicAccount)).not.toContain("malformed-password");
      expect(JSON.stringify(publicAccount)).not.toContain(
        JSON.parse(before).accounts[0].protectedFields,
      );
      expect(await readFile(path, "utf8")).toBe(before);
    });
  },
);
