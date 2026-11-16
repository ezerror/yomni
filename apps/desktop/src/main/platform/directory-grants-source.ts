import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { parsePluginManifest, type PluginSource } from "@yomni/plugin-host";
import {
  DIRECTORY_GRANTS_CONTRACT,
  type DirectoryGrantLease,
  type DirectoryGrantScope,
} from "@yomni/contracts/directory-grants";
import type { ServiceCallContext } from "@yomni/contracts/plugin";
import { z } from "zod";

const scopeSchema = z
  .object({
    projectId: z.string().min(1).optional(),
    sessionId: z.string().min(1).optional(),
  })
  .strict();
const requestSchema = z
  .object({ path: z.string().min(1).max(2000), scope: scopeSchema })
  .strict();
const within = (root: string, path: string) => {
  const value = relative(root, path);
  return (
    value !== "" &&
    !isAbsolute(value) &&
    value !== ".." &&
    !value.startsWith(`..\\`) &&
    !value.startsWith("../")
  );
};

/** Mechanical leases only: no conversation lookup, directory allocation or persistence. */
export class DirectoryGrantRegistry {
  private readonly leases = new Set<{
    path: string;
    scope: DirectoryGrantScope;
    controller: AbortController;
    release(): void;
  }>();
  constructor(
    private readonly storagePath: (owner: string) => Promise<string>,
  ) {}
  async grant(
    input: unknown,
    context: ServiceCallContext,
    providerSignal: AbortSignal,
  ): Promise<DirectoryGrantLease> {
    const value = requestSchema.parse(input);
    if (!context.ownerSignal || !context.callerAuthority?.available())
      throw new Error("Directory grants require an active plugin");
    context.signal.throwIfAborted();
    const root = await realpath(await this.storagePath(context.caller));
    const path = resolve(value.path);
    if (!isAbsolute(value.path) || !within(root, path))
      throw new Error("Choose a directory inside this plugin's storage");
    let current = root;
    for (const part of relative(root, path).split(/[\\/]/)) {
      current = join(current, part);
      const info = await lstat(current);
      if (info.isSymbolicLink() || !info.isDirectory())
        throw new Error("Choose a regular plugin directory");
    }
    const actual = await realpath(path);
    if (!within(root, actual))
      throw new Error("Directory outside plugin storage");
    const authorization = AbortSignal.any([
      providerSignal,
      context.ownerSignal,
      ...(context.authorizationSignal ? [context.authorizationSignal] : []),
    ]);
    authorization.throwIfAborted();
    context.signal.throwIfAborted();
    const controller = new AbortController();
    const entry = {
      path: actual,
      scope: {
        ...(value.scope.projectId ? { projectId: value.scope.projectId } : {}),
        ...(value.scope.sessionId ? { sessionId: value.scope.sessionId } : {}),
      },
      controller,
      release: () => {
        authorization.removeEventListener("abort", entry.release);
        this.leases.delete(entry);
        controller.abort(new Error("Directory grant released"));
      },
    };
    this.leases.add(entry);
    authorization.addEventListener("abort", entry.release, { once: true });
    return { signal: controller.signal, release: entry.release };
  }
  roots(scope: DirectoryGrantScope): readonly string[] {
    return [
      ...new Set(
        [...this.leases]
          .filter(
            (lease) =>
              !lease.controller.signal.aborted &&
              lease.scope.projectId === scope.projectId &&
              lease.scope.sessionId === scope.sessionId,
          )
          .map((lease) => lease.path),
      ),
    ];
  }
}

export function directoryGrantsSource(
  registry: DirectoryGrantRegistry,
): PluginSource {
  return {
    manifest: parsePluginManifest({
      id: "yomni.native-directory-grants",
      name: "Plugin directory grants",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: ["yomni.storage.write"],
      contributions: ["services"],
      provides: {
        "yomni.native-directory-grants.leases": DIRECTORY_GRANTS_CONTRACT,
      },
      declarations: {
        provides: {
          access: [
            {
              id: "yomni.native-directory-grants.grant",
              title: "Share a plugin directory",
              description:
                "Allow file operations in a plugin-owned directory for its declared scope until its lease is released.",
              locales: {
                zh: {
                  title: "共享插件目录",
                  description:
                    "在租约释放前，允许指定范围内的文件操作访问插件自己的目录。",
                },
              },
              group: {
                id: "yomni.storage",
                title: "Plugin storage",
                locales: { zh: { title: "插件存储" } },
              },
              effect: "write",
              scope: "global",
              target: {
                kind: "service-method",
                contract: DIRECTORY_GRANTS_CONTRACT.contract,
                operation: "grant",
              },
            },
          ],
        },
      },
    }),
    load: async () => ({
      activate: async (host) => ({
        services: {
          "yomni.native-directory-grants.leases": {
            ...DIRECTORY_GRANTS_CONTRACT,
            methods: {
              grant: {
                requiredPermissions: ["yomni.storage.write"],
                call: (input, context) =>
                  registry.grant(input, context, host.signal),
              },
            },
          },
        },
      }),
    }),
  };
}
