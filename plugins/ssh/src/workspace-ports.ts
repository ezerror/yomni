import {
  resolve,
  relative,
  isAbsolute,
} from "@yomni/plugin-sdk/workspace-path";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import type {
  PluginContext,
  PluginService,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import {
  REMOTE_WORKSPACE_READ,
  REMOTE_WORKSPACE_WRITE,
  REMOTE_WORKSPACE_PROCESS,
} from "@yomni/contracts/ssh";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import {
  withOptionalRemoteOperations,
  type WorkspacePty,
} from "@yomni/plugin-sdk/workspace-transport";
import type { SshService } from "./ssh-service";

const reads = new Set([
  "access",
  "stat",
  "lstat",
  "statIdentity",
  "realpath",
  "readlink",
  "readFile",
  "readdir",
  "opendir",
  "readVersion",
]);
const writes = new Set([
  "chmod",
  "copyFile",
  "mkdir",
  "mkdtemp",
  "rename",
  "renameExclusive",
  "rm",
  "rmdir",
  "unlink",
  "link",
  "writeFile",
  "appendFile",
  "writeVersion",
]);
const writeOpen = (flags: unknown) =>
  typeof flags === "number"
    ? (flags & 3) !== 0 || (flags & 64) !== 0
    : /[wa+]/.test(String(flags ?? "r"));

/** Reference objects stay owned by the SSH activation and their original caller lifetime. */
export class WorkspacePorts {
  private readonly pending = new Set<Promise<unknown>>();
  constructor(
    private readonly host: PluginContext,
    private readonly ssh: SshService,
  ) {
    host.signal.addEventListener("abort", () => ssh.dispose(), { once: true });
    host.lifetime.finalize(async () => {
      await Promise.allSettled([...this.pending]);
    });
  }
  private lifetime(context: ServiceCallContext, supplied?: AbortSignal) {
    if (supplied && !(supplied instanceof AbortSignal))
      throw new Error("Provide the remote operation's active lifetime");
    return AbortSignal.any([
      this.host.signal,
      ...(context.ownerSignal ? [context.ownerSignal] : []),
      ...(context.authorizationSignal ? [context.authorizationSignal] : []),
      ...(supplied ? [supplied] : []),
    ]);
  }
  private guard(
    context: ServiceCallContext,
    signal: AbortSignal,
    permission: string,
    readOnly = false,
  ) {
    assertServiceCallPermissions({ ...context, signal }, [permission], {
      readOnly,
    });
  }
  private own(
    signal: AbortSignal,
    close: () => Promise<unknown> | unknown,
    done?: Promise<unknown>,
  ) {
    let closing: Promise<unknown> | undefined;
    const cleanup = () => {
      signal.removeEventListener("abort", abort);
      if (!closing) {
        closing = Promise.resolve().then(close);
        this.pending.add(closing);
        const tracked = closing;
        void tracked
          .finally(() => this.pending.delete(tracked))
          .catch(() => {});
      }
      return closing;
    };
    const abort = () => {
      void cleanup().catch(() => {});
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    if (done) {
      this.pending.add(done);
      void done
        .finally(() => {
          signal.removeEventListener("abort", abort);
          this.pending.delete(done);
        })
        .catch(() => {});
    }
    return cleanup;
  }
  services(): Record<string, PluginService> {
    const file = (write: boolean): PluginService => ({
      ...(write ? REMOTE_WORKSPACE_WRITE : REMOTE_WORKSPACE_READ),
      methods: {
        ...(!write
          ? {
              status: {
                requiredPermissions: ["yomni.fs.read"],
                call: async (_input: unknown, context: ServiceCallContext) => {
                  const lifetime = this.lifetime(context);
                  this.guard(context, lifetime, "yomni.fs.read", true);
                  return {
                    connected: (profileId: string) => {
                      this.guard(context, lifetime, "yomni.fs.read", true);
                      return this.ssh.connected(profileId);
                    },
                  };
                },
              },
            }
          : {}),
        file: {
          requiredPermissions: [write ? "yomni.fs.write" : "yomni.fs.read"],
          call: async (raw, context) => {
            const input = raw as {
              operation: string;
              args: unknown[];
              lifetime: AbortSignal;
              optional?: boolean;
            };
            if (
              !input ||
              !Array.isArray(input.args) ||
              !(input.lifetime instanceof AbortSignal)
            )
              throw new Error("Provide a remote file operation and lifetime");
            const permission = write ? "yomni.fs.write" : "yomni.fs.read",
              signal = this.lifetime(context, input.lifetime);
            this.guard(context, signal, permission, !write);
            if (
              input.operation === "open"
                ? writeOpen(input.args[1]) !== write
                : !(write ? writes : reads).has(input.operation)
            )
              throw new Error(
                "Choose the declared read or write workspace service for this file operation",
              );
            const operation = () =>
              this.ssh.file(input.operation, input.args, signal);
            const value = await (input.optional
              ? withOptionalRemoteOperations(operation)
              : operation());
            if (input.operation !== "open") return value;
            const handle = value as Record<
              string,
              (...args: unknown[]) => Promise<unknown>
            >;
            const close = this.own(signal, () => handle.close!());
            return Object.fromEntries(
              Object.entries(handle).map(([method, callback]) => [
                method,
                method === "close"
                  ? close
                  : (...args: unknown[]) => {
                      this.guard(
                        context,
                        signal,
                        ["stat", "read", "readFile"].includes(method)
                          ? "yomni.fs.read"
                          : "yomni.fs.write",
                        ["stat", "read", "readFile"].includes(method),
                      );
                      return callback(...args);
                    },
              ]),
            );
          },
        },
      },
    });
    return {
      "yomni.ssh.workspace-read": file(false),
      "yomni.ssh.workspace-write": file(true),
      "yomni.ssh.workspace-process": {
        ...REMOTE_WORKSPACE_PROCESS,
        methods: {
          directory: {
            requiredPermissions: ["yomni.process.spawn"],
            call: async (raw, context) => {
              const input = raw as {
                root: string;
                input: string;
                lifetime: AbortSignal;
              };
              if (
                !input ||
                typeof input.root !== "string" ||
                typeof input.input !== "string" ||
                !(input.lifetime instanceof AbortSignal)
              )
                throw new Error(
                  "Provide the remote workspace directory and lifetime",
                );
              const signal = this.lifetime(context, input.lifetime);
              this.guard(context, signal, "yomni.process.spawn");
              const root = (await this.ssh.file(
                "realpath",
                [input.root],
                signal,
              )) as string;
              const directory = (await this.ssh.file(
                "realpath",
                [resolve(root, input.input || ".")],
                signal,
              )) as string;
              const within = relative(root, directory);
              if (
                within === ".." ||
                within.startsWith("../") ||
                isAbsolute(within) ||
                !(
                  (await this.ssh.file("stat", [directory], signal)) as {
                    isDirectory(): boolean;
                  }
                ).isDirectory()
              )
                throw new Error(
                  "Choose an existing directory inside the bound workspace",
                );
              this.guard(context, signal, "yomni.process.spawn");
              return directory;
            },
          },
          spawn: {
            requiredPermissions: ["yomni.process.spawn"],
            call: async (raw, context) => {
              const input = raw as {
                executable: string;
                args: string[];
                options: SpawnOptions;
                lifetime: AbortSignal;
              };
              if (
                !input ||
                typeof input.executable !== "string" ||
                !Array.isArray(input.args) ||
                !(input.lifetime instanceof AbortSignal)
              )
                throw new Error(
                  "Provide a remote executable, arguments and lifetime",
                );
              const signal = this.lifetime(context, input.lifetime);
              this.guard(context, signal, "yomni.process.spawn");
              const child = this.ssh.spawn(input.executable, input.args, {
                ...input.options,
                signal,
              });
              const done = new Promise<void>((resolve) =>
                child.once("close", () => resolve()),
              );
              child.on("error", () => {});
              this.own(
                signal,
                () => {
                  child.kill();
                  return done;
                },
                done,
              );
              await new Promise<void>((resolve, reject) => {
                child.once("spawn", resolve);
                child.once("error", reject);
              });
              return child;
            },
          },
          pty: {
            requiredPermissions: ["yomni.process.spawn"],
            call: async (raw, context) => {
              const input = raw as {
                cwd: string;
                cols: number;
                rows: number;
                lifetime: AbortSignal;
              };
              if (
                !input ||
                typeof input.cwd !== "string" ||
                !Number.isInteger(input.cols) ||
                !Number.isInteger(input.rows) ||
                !(input.lifetime instanceof AbortSignal)
              )
                throw new Error(
                  "Provide a remote terminal directory, dimensions and lifetime",
                );
              const signal = this.lifetime(context, input.lifetime);
              this.guard(context, signal, "yomni.process.spawn");
              const pty = await this.ssh.pty(input.cwd, input.cols, input.rows);
              const done = new Promise<void>((resolve) =>
                pty.onExit(() => resolve()),
              );
              const close = this.own(
                signal,
                () => {
                  pty.kill();
                  return done;
                },
                done,
              );
              const guarded: WorkspacePty = {
                ...pty,
                ...(pty.remoteConnection ? {
                  remoteConnection: () => {
                    this.guard(context, signal, "yomni.process.spawn");
                    return pty.remoteConnection!();
                  },
                } : {}),
                ...(pty.forwardLoopback ? {
                  forwardLoopback: (target, request) => {
                    this.guard(context, signal, "yomni.process.spawn");
                    return pty.forwardLoopback!(target, AbortSignal.any([signal, request]));
                  },
                } : {}),
                kill: () => {
                  void close();
                },
                write: (value) => {
                  this.guard(context, signal, "yomni.process.spawn");
                  pty.write(value);
                },
                resize: (cols, rows) => {
                  this.guard(context, signal, "yomni.process.spawn");
                  pty.resize(cols, rows);
                },
              };
              return guarded;
            },
          },
        },
      },
    };
  }
}
