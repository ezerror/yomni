import {
  spawn,
  execFile,
  type ChildProcessWithoutNullStreams,
} from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";

function uriKey(uri: string): string {
  try {
    const path = fileURLToPath(uri);
    return process.platform === "win32" ? path.toLowerCase() : path;
  } catch {
    return uri;
  }
}

export interface ServerConfig {
  id: string;
  command: string;
  args: string[];
  languageId: string;
  extensions: string[];
}
interface Pending {
  resolve(value: any): void;
  reject(error: Error): void;
  dispose(): void;
}
export class LanguageClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private buffer = Buffer.alloc(0);
  private sequence = 0;
  private pending = new Map<number, Pending>();
  private documents = new Map<
    string,
    { uri: string; text: string; version: number }
  >();
  private diagnostics = new Map<
    string,
    { items: unknown[]; version?: number }
  >();
  private stderr = "";
  private stopped = false;
  readonly ready: Promise<void>;
  capabilities: Record<string, any> = {};
  lastUsed = Date.now();
  get alive() {
    return !this.stopped;
  }
  constructor(
    readonly config: ServerConfig,
    readonly root: string,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    this.child = spawn(config.command, config.args, {
      cwd: root,
      windowsHide: true,
      shell: false,
      detached: process.platform !== "win32",
      stdio: "pipe",
    });
    const abort = () => this.close();
    signal.addEventListener("abort", abort, { once: true });
    this.child.once("exit", () => {
      signal.removeEventListener("abort", abort);
      this.fail(
        new Error("Language server exited: " + this.stderr.slice(-1000)),
      );
    });
    this.child.once("error", (error) => this.fail(error));
    this.child.stdin.on("error", (error) => this.fail(error));
    this.child.stderr.on("data", (chunk) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-4000);
    });
    this.child.stdout.on("data", (chunk) => {
      try {
        this.receive(chunk);
      } catch (error) {
        this.fail(error as Error);
      }
    });
    this.ready = this.request(
      "initialize",
      {
        processId: process.pid,
        rootUri: pathToFileURL(root).href,
        workspaceFolders: [{ uri: pathToFileURL(root).href, name: "Project" }],
        capabilities: {
          general: { positionEncodings: ["utf-16"] },
          textDocument: {
            synchronization: { dynamicRegistration: false },
            publishDiagnostics: { versionSupport: true },
            diagnostic: { dynamicRegistration: false },
          },
        },
      },
      signal,
      30000,
    )
      .then((result) => {
        this.capabilities = result?.capabilities ?? {};
        if (
          this.capabilities.positionEncoding &&
          this.capabilities.positionEncoding !== "utf-16"
        )
          throw new Error("Server must support UTF-16 positions");
        this.notify("initialized", {});
      })
      .catch((error) => {
        this.close();
        throw error;
      });
    // A caller can be cancelled before it begins awaiting ready.
    void this.ready.catch(() => {});
  }
  private send(message: unknown) {
    if (this.stopped) throw new Error("Language server is closed");
    const content = Buffer.from(JSON.stringify(message));
    if (
      content.length > 2 * 1024 * 1024 ||
      this.child.stdin.writableLength > 4 * 1024 * 1024
    )
      throw new Error("Language server input limit exceeded");
    this.child.stdin.write(
      Buffer.concat([
        Buffer.from(`Content-Length: ${content.length}\r\n\r\n`),
        content,
      ]),
    );
  }
  notify(method: string, params: unknown) {
    this.send({ jsonrpc: "2.0", method, params });
  }
  request(
    method: string,
    params: unknown,
    signal: AbortSignal,
    timeout = 10000,
  ): Promise<any> {
    signal.throwIfAborted();
    this.lastUsed = Date.now();
    if (this.pending.size >= 32)
      return Promise.reject(new Error("Too many language server requests"));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const stop = (message: string) => {
        const pending = this.pending.get(id);
        if (!pending) return;
        this.pending.delete(id);
        pending.dispose();
        try {
          this.notify("$/cancelRequest", { id });
        } catch {
          /* server already closed */
        }
        reject(new Error(message));
      };
      const abort = () => stop("Language request cancelled");
      const timer = setTimeout(
        () => stop("Language request timed out"),
        timeout,
      );
      signal.addEventListener("abort", abort, { once: true });
      this.pending.set(id, {
        resolve,
        reject,
        dispose: () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", abort);
        },
      });
      try {
        this.send({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        const pending = this.pending.get(id);
        this.pending.delete(id);
        pending?.dispose();
        reject(error);
      }
    });
  }
  private receive(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) {
        if (this.buffer.length > 8192) throw new Error("Invalid LSP header");
        return;
      }
      if (headerEnd > 8192) throw new Error("LSP header too large");
      const header = this.buffer.subarray(0, headerEnd).toString("ascii");
      const matches = [...header.matchAll(/^Content-Length:\s*(\d+)\s*$/gim)];
      const length = Number(matches[0]?.[1]);
      if (
        matches.length !== 1 ||
        !Number.isSafeInteger(length) ||
        length < 1 ||
        length > 4 * 1024 * 1024
      )
        throw new Error("Invalid LSP frame length");
      if (this.buffer.length < headerEnd + 4 + length) return;
      const message = JSON.parse(
        this.buffer
          .subarray(headerEnd + 4, headerEnd + 4 + length)
          .toString("utf8"),
      );
      this.buffer = this.buffer.subarray(headerEnd + 4 + length);
      if (message.method) {
        if (message.method === "textDocument/publishDiagnostics") {
          const { uri, diagnostics, version } = message.params ?? {};
          const key = typeof uri === "string" ? uriKey(uri) : "";
          const document = this.documents.get(key);
          if (
            document &&
            Array.isArray(diagnostics) &&
            (version === undefined || version === document.version)
          )
            this.diagnostics.set(key, {
              items: diagnostics.slice(0, 200),
              version,
            });
        }
        if (message.id !== undefined) {
          if (message.method === "workspace/configuration")
            this.send({
              jsonrpc: "2.0",
              id: message.id,
              result: (message.params?.items ?? []).map(() => null),
            });
          else if (message.method === "workspace/workspaceFolders")
            this.send({
              jsonrpc: "2.0",
              id: message.id,
              result: [{ uri: pathToFileURL(this.root).href, name: "Project" }],
            });
          else if (message.method === "workspace/applyEdit")
            this.send({
              jsonrpc: "2.0",
              id: message.id,
              result: {
                applied: false,
                failureReason: "Read-only language intelligence",
              },
            });
          else
            this.send({
              jsonrpc: "2.0",
              id: message.id,
              error: { code: -32601, message: "Unsupported client request" },
            });
        }
      } else {
        const pending = this.pending.get(message.id);
        if (!pending) continue;
        this.pending.delete(message.id);
        pending.dispose();
        if (message.error)
          pending.reject(new Error(String(message.error.message)));
        else pending.resolve(message.result);
      }
    }
  }
  sync(uri: string, text: string) {
    const key = uriKey(uri);
    let document = this.documents.get(key);
    if (document?.text === text) return document.version;
    this.diagnostics.delete(key);
    if (!document) {
      if (this.documents.size >= 64) {
        const first = this.documents.keys().next().value!;
        this.notify("textDocument/didClose", {
          textDocument: { uri: this.documents.get(first)!.uri },
        });
        this.documents.delete(first);
        this.diagnostics.delete(first);
      }
      document = { uri, text, version: 1 };
      this.documents.set(key, document);
      this.notify("textDocument/didOpen", {
        textDocument: {
          uri,
          languageId: this.config.languageId,
          version: 1,
          text,
        },
      });
    } else {
      document.text = text;
      document.version++;
      this.notify("textDocument/didChange", {
        textDocument: { uri, version: document.version },
        contentChanges: [{ text }],
      });
    }
    return document.version;
  }
  pushedDiagnostics(uri: string) {
    return this.diagnostics.get(uriKey(uri));
  }
  private fail(error: Error) {
    for (const pending of this.pending.values()) {
      pending.dispose();
      pending.reject(error);
    }
    this.pending.clear();
    this.close();
  }
  close() {
    if (this.stopped) return;
    this.stopped = true;
    for (const pending of this.pending.values()) {
      pending.dispose();
      pending.reject(new Error("Language server closed"));
    }
    this.pending.clear();
    this.documents.clear();
    this.diagnostics.clear();
    const pid = this.child.pid;
    if (pid && process.platform === "win32")
      execFile(
        "taskkill",
        ["/pid", String(pid), "/T", "/F"],
        { windowsHide: true },
        () => {},
      );
    else if (pid) {
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        this.child.kill();
      }
    }
    this.child.stdin.destroy();
  }
}
