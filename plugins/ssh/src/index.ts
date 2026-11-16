import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { SshHostKeyChallenge } from "@yomni/contracts/ssh";
import { AsyncResource } from "node:async_hooks";
import { z } from "zod";
import type {
  PluginModule,
  PluginServiceMethod,
  PluginPermissionDefinition,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import {
  SSH_CATALOG,
  SSH_MANAGEMENT,
  SSH_OPERATIONS,
  SSH_READ_PERMISSION as READ,
  SSH_MANAGE_PERMISSION as MANAGE,
  SSH_CONNECT_PERMISSION as CONNECT,
  workspaceUri,
  remotePath,
} from "@yomni/contracts/ssh";
import { SECURE_STORAGE_CONTRACT } from "@yomni/contracts/secure-storage";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import manifest from "../yomni-manifest.json";
import { SshService } from "./ssh-service";
import { profileId, profileInput } from "./schema";
import { WorkspacePorts } from "./workspace-ports";

const empty = z.object({}).strict(),
  identified = z.object({ id: profileId }).strict();
export const activate: PluginModule["activate"] = async (host) => {
  const owned = AsyncResource.bind(<T>(operation: () => T) => operation());
  const secure = async (method: string, input: unknown) => {
    let handle = host.services?.secureStorage;
    if (!handle) {
      const candidates = host
        .catalog!.list()
        .filter(
          (entry) =>
            entry.enabled && (entry.available || entry.state === "inactive"),
        )
        .flatMap((entry) =>
          Object.entries(entry.manifest.provides ?? {})
            .filter(
              ([, value]) =>
                value.contract === SECURE_STORAGE_CONTRACT.contract &&
                value.apiVersion === 1,
            )
            .map(([service]) => ({ provider: entry.manifest.id, service })),
        );
      if (candidates.length === 1)
        handle = await host.selectService!("secureStorage", candidates[0]!, {
          signal: host.signal,
        });
    }
    if (!handle)
      throw new Error(
        "Enable OS secure storage before saving SSH credentials, or connect without saving the secret",
      );
    return handle.call(method, input, { signal: host.signal });
  };
  const trustListeners = new Set<(input: SshHostKeyChallenge) => void>();
  const trustRequests = new Map<
    string,
    { input: SshHostKeyChallenge; finish(accepted: boolean): void }
  >();
  host.lifetime.defer(() => {
    for (const request of trustRequests.values()) request.finish(false);
    trustListeners.clear();
  });
  const service = new SshService(
    join(host.storagePath, "connections.json"),
    {
      encrypt: (value) =>
        owned(
          async () =>
            z
              .object({ ciphertext: z.string() })
              .parse(await secure("encrypt", { value })).ciphertext,
        ),
      decrypt: (ciphertext) =>
        owned(
          async () =>
            z
              .object({ value: z.string() })
              .parse(await secure("decrypt", { ciphertext })).value,
        ),
    },
    async (address, fingerprint, previous) => {
      const input = {
        id: randomUUID(),
        host: address,
        fingerprint,
        ...(previous ? { previous } : {}),
      };
      return new Promise<boolean>((resolve) => {
        const finish = (accepted: boolean) => {
          clearTimeout(timer);
          trustRequests.delete(input.id);
          resolve(accepted);
        };
        const timer = setTimeout(() => finish(false), 30_000);
        trustRequests.set(input.id, { input, finish });
        for (const emit of trustListeners) emit(input);
      });
    },
  );
  await service.initialize();
  const ports = new WorkspacePorts(host, service);
  host.lifetime.defer(() => service.close());
  let revision = 0;
  const listeners = new Set<(revision: number) => void>();
  const off = service.subscribe(() => {
    revision++;
    for (const emit of listeners) emit(revision);
  });
  host.lifetime.defer(() => {
    off();
    listeners.clear();
  });
  const method = (
    permission: string,
    readOnly: boolean,
    call: (raw: unknown, context: ServiceCallContext) => unknown,
  ): PluginServiceMethod => ({
    requiredPermissions: [permission],
    timeoutMs: 120_000,
    async call(raw, context) {
      assertServiceCallPermissions(context, [permission], { readOnly });
      return owned(() => call(raw, context));
    },
  });
  return {
    kinds: manifest.declarations.provides
      .kinds as import("@yomni/contracts").PluginKindDefinition[],
    slots: manifest.declarations.provides
      .slots as import("@yomni/contracts").PluginSlotDefinition[],
    slotContributions: manifest.declarations.consumes
      .slots as import("@yomni/contracts").PluginSlotContribution[],
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      ...ports.services(),
      "yomni.ssh.catalog": {
        ...SSH_CATALOG,
        methods: {
          list: method(READ, true, (raw) => {
            empty.parse(raw);
            return service.list();
          }),
        },
        events: {
          changed: {
            requiredPermissions: [READ],
            subscribe: (emit) => {
              listeners.add(emit);
              return () => listeners.delete(emit);
            },
          },
        },
      },
      "yomni.ssh.management": {
        ...SSH_MANAGEMENT,
        methods: {
          save: method(MANAGE, false, (raw) => {
            const value = z
              .object({ input: profileInput, id: profileId.optional() })
              .strict()
              .parse(raw);
            return service.save(value.input, value.id);
          }),
          remove: method(MANAGE, false, (raw) =>
            service.remove(identified.parse(raw).id),
          ),
          importConfig: method(MANAGE, false, (raw) =>
            service.importConfig(
              z
                .object({ alias: z.string().trim().min(1).max(255) })
                .strict()
                .parse(raw).alias,
            ),
          ),
        },
      },
      "yomni.ssh.operations": {
        ...SSH_OPERATIONS,
        methods: {
          connect: method(CONNECT, false, (raw) => {
            const value = identified
              .extend({ secret: z.string().max(8192).optional() })
              .parse(raw);
            return service.connect(value.id, value.secret);
          }),
          disconnect: method(CONNECT, false, (raw) =>
            service.disconnect(identified.parse(raw).id),
          ),
          trust: method(CONNECT, false, (raw) => {
            const value = identified
              .extend({ accepted: z.boolean() })
              .parse(raw);
            const request = trustRequests.get(value.id);
            if (!request)
              throw new Error(
                "This server confirmation has expired; connect again",
              );
            request.finish(value.accepted);
          }),
          browse: method(CONNECT, true, async (raw) => {
            const value = identified
              .extend({
                path: z.string().min(1).max(4096).startsWith("/").optional(),
              })
              .parse(raw);
            await service.connect(value.id);
            const uri = (await service.file("realpath", [
              workspaceUri(value.id, value.path ?? "/~"),
            ])) as string;
            const entries = (await service.file("readdir", [
              uri,
              { withFileTypes: true },
            ])) as { name: string; isDirectory(): boolean }[];
            return {
              path: remotePath(uri).path,
              directories: entries
                .filter((item) => item.isDirectory())
                .map((item) => item.name)
                .sort(),
            };
          }),
        },
        events: {
          hostKey: {
            requiredPermissions: [CONNECT],
            subscribe: (emit) => {
              trustListeners.add(emit);
              for (const request of trustRequests.values()) emit(request.input);
              return () => trustListeners.delete(emit);
            },
          },
        },
      },
    },
  };
};
