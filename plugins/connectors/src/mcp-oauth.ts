import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  auth,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
} from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import type { McpServerConfig } from "@yomni/contracts";
import type { SecretCodec } from "./secret-codec";
import { readJson, writeJson } from "./atomic-json";
import { browserPortAllowed } from "./browser-port";

interface Credentials {
  redirectUrl?: string;
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  discovery?: OAuthDiscoveryState;
  consentId?: string;
}

export class McpOAuthLoginRequired extends Error {
  constructor() {
    super("MCP OAuth login required");
  }
}

/** Credentials never enter configuration files or renderer IPC responses. */
export class McpOAuth {
  private readonly changes = new Set<(id: string) => void>();
  onChanged(callback: (id: string) => void) {
    this.changes.add(callback);
    return () => this.changes.delete(callback);
  }
  private notify(id: string) {
    for (const callback of this.changes) callback(id);
  }
  private writes: Promise<unknown> = Promise.resolve();
  private readonly pending = new Map<
    string,
    { controller: AbortController; done: Promise<void> }
  >();
  private readonly revisions = new Map<string, number>();
  constructor(
    private readonly file: string,
    private readonly codec: SecretCodec,
    private readonly openBrowser: (url: string) => Promise<unknown>,
  ) {}
  private key(config: McpServerConfig) {
    return (
      config.id +
      ":" +
      createHash("sha256")
        .update(JSON.stringify([config.url, config.oauth]))
        .digest("hex")
    );
  }
  private async read(config: McpServerConfig): Promise<Credentials> {
    await this.writes;
    const value = (await readJson<Record<string, string>>(this.file, {}))[
      this.key(config)
    ];
    return value
      ? (JSON.parse(await this.codec.decrypt(value)) as Credentials)
      : {};
  }
  private write(config: McpServerConfig, value: Credentials, revision: number) {
    const operation = this.writes.then(async () => {
      if ((this.revisions.get(config.id) ?? 0) !== revision)
        throw new Error("OAuth operation cancelled");
      const rows = await readJson<Record<string, string>>(this.file, {});
      rows[this.key(config)] = await this.codec.encrypt(JSON.stringify(value));
      await writeJson(this.file, rows);
      this.notify(config.id);
    });
    this.writes = operation.catch(() => {});
    return operation;
  }
  async state(
    config: McpServerConfig,
  ): Promise<"signed-in" | "signed-out" | "authorizing"> {
    if (this.pending.has(config.id)) return "authorizing";
    return (await this.read(config)).tokens ? "signed-in" : "signed-out";
  }
  async credentialIdentity(config: McpServerConfig) {
    const record = await this.read(config);
    if (!record.tokens) return "";
    return (
      record.consentId ??
      createHash("sha256")
        .update(record.tokens.refresh_token ?? record.tokens.access_token)
        .digest("hex")
    );
  }
  async provider(
    config: McpServerConfig,
    interactive?: {
      redirectUrl: string;
      state: string;
      signal: AbortSignal;
    },
  ): Promise<OAuthClientProvider> {
    const record = await this.read(config);
    const revision = this.revisions.get(config.id) ?? 0;
    let verifier: string | undefined;
    if (interactive) record.redirectUrl = interactive.redirectUrl;
    const persist = () => {
      interactive?.signal.throwIfAborted();
      return this.write(config, record, revision);
    };
    return {
      redirectUrl: record.redirectUrl,
      clientMetadata: {
        client_name: "Yomni",
        redirect_uris: record.redirectUrl ? [record.redirectUrl] : [],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        ...(config.oauth?.scopes?.length
          ? { scope: config.oauth.scopes.join(" ") }
          : {}),
      },
      state: () => interactive?.state ?? "",
      clientInformation: () => {
        if (record.client) return record.client;
        if (config.oauth?.clientId) return { client_id: config.oauth.clientId };
        if (!interactive) throw new McpOAuthLoginRequired();
        return undefined;
      },
      saveClientInformation: async (client) => {
        record.client = client;
        await persist();
      },
      tokens: () => record.tokens,
      saveTokens: async (tokens) => {
        if (interactive || !record.consentId)
          record.consentId = randomBytes(16).toString("hex");
        record.tokens = {
          ...tokens,
          ...(tokens.refresh_token
            ? {}
            : record.tokens?.refresh_token
              ? { refresh_token: record.tokens.refresh_token }
              : {}),
        };
        await persist();
      },
      redirectToAuthorization: async (url) => {
        if (!interactive) throw new McpOAuthLoginRequired();
        interactive.signal.throwIfAborted();
        await this.openBrowser(url.href);
      },
      saveCodeVerifier: (value) => {
        verifier = value;
      },
      codeVerifier: () => {
        if (!verifier) throw new Error("OAuth verifier missing");
        return verifier;
      },
      discoveryState: () => record.discovery,
      saveDiscoveryState: async (discovery) => {
        record.discovery = discovery;
        await persist();
      },
      invalidateCredentials: async (scope) => {
        if (scope === "all" || scope === "tokens") delete record.tokens;
        if (scope === "all" || scope === "client") delete record.client;
        if (scope === "all" || scope === "discovery") delete record.discovery;
        if (scope === "all" || scope === "verifier") verifier = undefined;
        await persist();
      },
    };
  }
  login(config: McpServerConfig, ownerSignal: AbortSignal): Promise<void> {
    const current = this.pending.get(config.id);
    if (current) return current.done;
    const controller = new AbortController();
    const done = this.authorize(
      config,
      AbortSignal.any([controller.signal, ownerSignal]),
    ).finally(() => this.pending.delete(config.id));
    this.pending.set(config.id, { controller, done });
    return done;
  }
  cancel(id: string) {
    this.pending.get(id)?.controller.abort(new Error("OAuth login cancelled"));
  }
  private async authorize(config: McpServerConfig, cancellation: AbortSignal) {
    const signal = AbortSignal.any([
      cancellation,
      AbortSignal.timeout(120_000),
    ]);
    const record = await this.read(config);
    signal.throwIfAborted();
    const state = randomBytes(32).toString("hex");
    let accept!: (code: string) => void;
    let reject!: (cause: unknown) => void;
    const code = new Promise<string>((resolve, fail) => {
      accept = resolve;
      reject = fail;
    });
    // A callback may fail before metadata discovery has completed.
    void code.catch(() => {});
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method !== "GET" || url.pathname !== "/oauth/callback") {
        res.writeHead(404).end();
        return;
      }
      if (url.searchParams.get("state") !== state) {
        res.writeHead(400).end("Invalid authorization state");
        return;
      }
      if (url.searchParams.has("error")) {
        res
          .writeHead(400, { "content-type": "text/plain; charset=utf-8" })
          .end("Authorization was declined. Return to Yomni.");
        reject(new Error("OAuth authorization declined"));
        return;
      }
      const value = url.searchParams.get("code");
      if (!value) {
        res.writeHead(400).end("Missing authorization code");
        return;
      }
      res
        .writeHead(200, { "content-type": "text/plain; charset=utf-8" })
        .end("Authorization received. Return to Yomni.");
      accept(value);
    });
    const abort = () => {
      reject(signal.reason);
      server.closeAllConnections();
      server.close();
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      let port =
        config.oauth?.callbackPort ??
        (record.redirectUrl ? Number(new URL(record.redirectUrl).port) : 0);
      if (!browserPortAllowed(port)) {
        if (config.oauth?.callbackPort)
          throw new Error("Choose a browser-accessible OAuth callback port");
        port = 0;
      }
      for (;;) {
        signal.throwIfAborted();
        await new Promise<void>((resolve, fail) => {
          server.once("error", fail);
          server.listen(port, "127.0.0.1", () => {
            server.off("error", fail);
            resolve();
          });
        });
        if (browserPortAllowed((server.address() as AddressInfo).port)) break;
        await new Promise<void>((resolve) => server.close(() => resolve()));
        port = 0;
      }
      signal.throwIfAborted();
      const redirectUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/oauth/callback`;
      const provider = await this.provider(config, {
        redirectUrl,
        state,
        signal,
      });
      const options = {
        serverUrl: config.url!,
        ...(config.oauth?.scopes?.length
          ? { scope: config.oauth.scopes.join(" ") }
          : {}),
        fetchFn: (input: string | URL, init?: RequestInit) =>
          fetch(input, {
            ...init,
            signal: AbortSignal.any([
              signal,
              AbortSignal.timeout(15_000),
              ...(init?.signal ? [init.signal] : []),
            ]),
          }),
      };
      const result = await auth(provider, options);
      if (result === "REDIRECT")
        await auth(provider, { ...options, authorizationCode: await code });
      signal.throwIfAborted();
    } finally {
      signal.removeEventListener("abort", abort);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
  async clear(id: string) {
    this.cancel(id);
    this.revisions.set(id, (this.revisions.get(id) ?? 0) + 1);
    await this.pending.get(id)?.done.catch(() => {});
    const operation = this.writes.then(async () => {
      const rows = await readJson<Record<string, string>>(this.file, {});
      for (const key of Object.keys(rows))
        if (key.startsWith(id + ":")) delete rows[key];
      await writeJson(this.file, rows);
      this.notify(id);
    });
    this.writes = operation.catch(() => {});
    await operation;
  }
  async close() {
    const pending = [...this.pending.values()];
    for (const value of pending) value.controller.abort();
    await Promise.allSettled(pending.map((value) => value.done));
    await this.writes;
  }
}
