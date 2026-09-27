import { readFile, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { declaredTools, type PluginModule } from "@modera/plugin-sdk";
import { LanguageClient, type ServerConfig } from "./client";
import manifest from "../plugin.json";

export function parseServers(raw: unknown): ServerConfig[] {
  if (typeof raw !== "string" || raw.length > 30000)
    throw new Error("Language server configuration must be JSON");
  const value = JSON.parse(raw);
  if (!Array.isArray(value) || value.length > 16)
    throw new Error("Configure at most 16 language servers");
  const ids = new Set<string>();
  return value.map((item) => {
    if (
      !item ||
      typeof item.id !== "string" ||
      !/^[a-z0-9_-]{1,80}$/i.test(item.id) ||
      ids.has(item.id) ||
      typeof item.command !== "string" ||
      !item.command ||
      item.command.length > 2000 ||
      typeof item.languageId !== "string" ||
      !item.languageId ||
      !Array.isArray(item.args ?? []) ||
      (item.args ?? []).some(
        (arg: unknown) => typeof arg !== "string" || arg.length > 4000,
      ) ||
      !Array.isArray(item.extensions) ||
      !item.extensions.length ||
      item.extensions.some(
        (ext: unknown) =>
          typeof ext !== "string" || !/^\.[a-z0-9]+$/i.test(ext),
      )
    )
      throw new Error("Invalid language server configuration");
    ids.add(item.id);
    return {
      id: item.id,
      command: item.command,
      args: item.args ?? [],
      languageId: item.languageId,
      extensions: item.extensions,
    };
  });
}
export const activate: PluginModule["activate"] = async (host) => {
  const clients = new Map<string, LanguageClient>();
  const cleanup = setInterval(() => {
    for (const [key, client] of clients)
      if (!client.alive || Date.now() - client.lastUsed > 300000) {
        client.close();
        clients.delete(key);
      }
  }, 30000);
  cleanup.unref();
  host.signal.addEventListener(
    "abort",
    () => {
      clearInterval(cleanup);
      for (const client of clients.values()) client.close();
      clients.clear();
    },
    { once: true },
  );
  return {
    tools: declaredTools(manifest).map((definition) => ({
      definition,
      isAvailable: (context) => !!context.workspacePath,
      async execute(raw, context) {
        const input = raw as {
          action: string;
          path?: string;
          line?: number;
          column?: number;
          server?: string;
        };
        const config = await host.config?.read(context.projectId);
        const servers = parseServers(config?.values.servers ?? "[]");
        if (input.action === "status")
          return {
            servers,
            sessions: [...clients.values()]
              .filter((client) => client.root === context.workspacePath)
              .map((client) => ({
                server: client.config.id,
                running: client.alive,
                capabilities: client.capabilities,
              })),
          };
        if (
          !context.workspacePath ||
          !input.path ||
          isAbsolute(input.path) ||
          /^[a-z]:/i.test(input.path) ||
          input.path
            .split(/[\\/]/)
            .some((part) => part === ".." || part.toLowerCase() === ".git")
        )
          throw new Error("Choose a project-relative source file");
        const root = await realpath(context.workspacePath);
        const path = await realpath(resolve(root, input.path));
        const suffix = relative(root, path);
        if (
          !suffix ||
          suffix.startsWith("..") ||
          isAbsolute(suffix) ||
          suffix.split(/[\\/]/).some((part) => part.toLowerCase() === ".git") ||
          (await stat(path)).size > 512 * 1024
        )
          throw new Error(
            "Source file must be inside the project and at most 512 KiB",
          );
        const server = servers.find(
          (server) =>
            (!input.server || input.server === server.id) &&
            server.extensions.includes(extname(path).toLowerCase()),
        );
        if (!server)
          throw new Error(
            "No configured language server matches this file; configure servers in plugin settings",
          );
        const prefix = JSON.stringify([context.projectId, root, server.id]);
        const key = prefix + JSON.stringify(server);
        for (const [oldKey, oldClient] of clients)
          if (oldKey.startsWith(prefix) && oldKey !== key) {
            oldClient.close();
            clients.delete(oldKey);
          }
        let client = clients.get(key);
        if (!client?.alive) {
          if (clients.size >= 8) {
            const oldest = [...clients].sort(
              (a, b) => a[1].lastUsed - b[1].lastUsed,
            )[0]!;
            oldest[1].close();
            clients.delete(oldest[0]);
          }
          client = new LanguageClient(
            server,
            root,
            host.scopeSignal?.(context.projectId) ?? host.signal,
          );
          clients.set(key, client);
        }
        await client.ready;
        context.signal.throwIfAborted();
        const text = await readFile(path, "utf8");
        if (Buffer.byteLength(text) > 512 * 1024 || text.includes("\0"))
          throw new Error("Source file is too large or binary");
        const uri = pathToFileURL(path).href;
        const version = client.sync(uri, text);
        const signal = AbortSignal.any([context.signal, host.signal]);
        const textDocument = { uri };
        if (input.action === "diagnostics") {
          if (client.capabilities.diagnosticProvider) {
            const result = await client.request(
              "textDocument/diagnostic",
              { textDocument },
              signal,
            );
            return {
              version,
              pending: false,
              diagnostics: result?.items?.slice(0, 200) ?? [],
              truncated: result?.items?.length > 200,
            };
          }
          for (let i = 0; i < 10 && !client.pushedDiagnostics(uri); i++)
            await delay(100, undefined, { signal });
          const result = client.pushedDiagnostics(uri);
          return {
            version,
            pending: !result,
            diagnostics: result?.items ?? [],
            versionConfirmed: result?.version === version,
          };
        }
        const methods: Record<string, [string, string]> = {
          hover: ["textDocument/hover", "hoverProvider"],
          definition: ["textDocument/definition", "definitionProvider"],
          references: ["textDocument/references", "referencesProvider"],
          symbols: ["textDocument/documentSymbol", "documentSymbolProvider"],
        };
        const method = methods[input.action];
        if (!method) throw new Error("Unknown language query action");
        if (!client.capabilities[method[1]])
          throw new Error("Language server does not advertise this capability");
        let position;
        if (input.action !== "symbols") {
          const line = input.line ?? 0,
            column = input.column ?? 0;
          const lines = text.split(/\r?\n/);
          if (
            !Number.isInteger(line) ||
            !Number.isInteger(column) ||
            line < 1 ||
            line > lines.length ||
            column < 1 ||
            column > lines[line - 1]!.length + 1
          )
            throw new Error(
              "Position must be a valid 1-based UTF-16 line and column",
            );
          position = { line: line - 1, character: column - 1 };
        }
        const result = await client.request(
          method[0],
          {
            textDocument,
            ...(position ? { position } : {}),
            ...(input.action === "references"
              ? { context: { includeDeclaration: true } }
              : {}),
          },
          signal,
        );
        const bounded = Array.isArray(result) ? result.slice(0, 100) : result;
        const serialized = JSON.stringify(bounded);
        return {
          version,
          result:
            serialized?.length > 50000 ? serialized.slice(0, 50000) : bounded,
          truncated:
            (Array.isArray(result) && result.length > 100) ||
            serialized?.length > 50000,
        };
      },
    })),
  };
};
