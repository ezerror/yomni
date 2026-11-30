import { AsyncLocalStorage, AsyncResource } from "node:async_hooks";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import type {
  PluginContext,
  ServiceHandle,
  ServiceCallScope,
} from "@yomni/contracts/plugin";
import {
  REMOTE_WORKSPACE_READ,
  REMOTE_WORKSPACE_WRITE,
  REMOTE_WORKSPACE_PROCESS,
} from "@yomni/contracts/ssh";
import {
  bindWorkspaceTransport,
  optionalRemoteOperations,
  type RemoteWorkspaceTransport,
  type WorkspacePty,
} from "./workspace-transport";
import { currentYomniOperationContext } from "./yomni-binding";

const workspaceScope = new AsyncLocalStorage<{
  owner: PluginContext;
  scope: ServiceCallScope & { signal: AbortSignal };
}>();

/** Scope workspace I/O to a service invocation, including unsent project drafts. */
export function withWorkspaceOperation<T>(
  owner: PluginContext,
  scope: ServiceCallScope & { signal: AbortSignal },
  operation: () => T,
): T {
  scope.signal.throwIfAborted();
  return workspaceScope.run({ owner, scope }, operation);
}

const writing = (operation: string, args: unknown[]) => {
  if (operation === "open")
    return typeof args[1] === "number"
      ? (args[1] & 3) !== 0 || (args[1] & 64) !== 0
      : /[wa+]/.test(String(args[1] ?? "r"));
  return ![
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
  ].includes(operation);
};
export const REMOTE_WORKSPACE_ALIASES = {
  read: "remoteWorkspaceRead",
  write: "remoteWorkspaceWrite",
  process: "remoteWorkspaceProcess",
} as const;
const contracts = {
  read: REMOTE_WORKSPACE_READ,
  write: REMOTE_WORKSPACE_WRITE,
  process: REMOTE_WORKSPACE_PROCESS,
} as const;

/** Explicit activation setup. No transport instance is shared with another plugin or installed by main. */
export function workspaceServices(host: PluginContext): void {
  const owned = AsyncResource.bind(<T>(operation: () => T) => operation());
  const scope = (): ServiceCallScope & { signal: AbortSignal } => {
    const active = workspaceScope.getStore();
    const context = active?.owner === host
      ? active.scope
      : currentYomniOperationContext({ context: host });
    context?.signal?.throwIfAborted();
    return {
      signal: context?.signal ?? host.signal,
      ...(context?.projectId ? { projectId: context.projectId } : {}),
      ...(context?.sessionId ? { sessionId: context.sessionId } : {}),
    };
  };
  const handle = async (
    kind: keyof typeof contracts,
    current: ServiceCallScope,
  ): Promise<ServiceHandle> => {
    const alias = REMOTE_WORKSPACE_ALIASES[kind];
    const bound = host.services?.[alias];
    if (bound) return bound;
    const contract = contracts[kind];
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
              value.contract === contract.contract &&
              value.apiVersion === contract.apiVersion &&
              value.transport === "reference",
          )
          .map(([service]) => ({ provider: entry.manifest.id, service })),
      );
    if (candidates.length !== 1)
      throw new Error(
        "Enable an SSH workspace provider before accessing this remote workspace",
      );
    return host.selectService!(alias, candidates[0]!, current);
  };
  let status: { connected(profileId: string): boolean } | undefined;
  let statusKey = "";
  let closed = false;
  const followStatus = async () => {
    if (closed) return;
    const rows = host.catalog!.list(),
      own = rows.find((entry) => entry.manifest.id === host.pluginId);
    if (!own?.available) return;
    const candidates = rows.filter(
      (entry) =>
        entry.available &&
        Object.values(entry.manifest.provides ?? {}).some(
          (value) => value.contract === REMOTE_WORKSPACE_READ.contract,
        ),
    );
    const key =
      candidates
        .map((entry) => `${entry.manifest.id}:${entry.generation}`)
        .sort()
        .join(";") +
      ":" +
      own.grantedPermissions.join(",");
    if (key === statusKey) return;
    statusKey = key;
    status = undefined;
    if (!candidates.length || !host.services?.[REMOTE_WORKSPACE_ALIASES.read])
      return;
    const selected = await handle("read", { signal: host.signal });
    status = (await selected.call(
      "status",
      {},
      { signal: host.signal },
    )) as typeof status;
  };
  const transport: RemoteWorkspaceTransport = {
    async directory(root, input = ".") {
      const current = scope(),
        selected = await handle("process", current);
      return selected.call(
        "directory",
        { root, input, lifetime: current.signal },
        current,
      ) as Promise<string>;
    },
    connected(profileId) {
      try {
        return status?.connected(profileId) ?? false;
      } catch {
        return false;
      }
    },
    async file(operation, args) {
      const current = scope(),
        selected = await handle(
          writing(operation, args) ? "write" : "read",
          current,
        );
      return selected.call(
        "file",
        {
          operation,
          args,
          lifetime: current.signal,
          optional: optionalRemoteOperations(),
        },
        current,
      );
    },
    spawn(executable, args, options) {
      const current = scope(),
        controller = new AbortController();
      const lifetime = AbortSignal.any([
        current.signal,
        controller.signal,
        ...(options.signal ? [options.signal] : []),
      ]);
      const child = new EventEmitter() as ChildProcess;
      const stdin = new PassThrough(),
        stdout = new PassThrough(),
        stderr = new PassThrough();
      Object.assign(child, {
        stdin,
        stdout,
        stderr,
        pid: undefined,
        exitCode: null,
        signalCode: null,
        killed: false,
        yomniRemote: true,
      });
      let remote: ChildProcess | undefined,
        finished = false;
      const finish = (code: number | null, signal: NodeJS.Signals | null) => {
        if (finished) return;
        finished = true;
        Object.assign(child, { exitCode: code, signalCode: signal });
        stdout.end();
        stderr.end();
        stdin.destroy();
        child.emit("exit", code, signal);
        child.emit("close", code, signal);
      };
      child.kill = (signal = "SIGTERM") => {
        if (finished) return false;
        Object.assign(child, { killed: true });
        if (remote) return remote.kill(signal);
        controller.abort();
        return true;
      };
      void (async () => {
        const selected = await handle("process", current);
        remote = (await selected.call(
          "spawn",
          {
            executable,
            args,
            options: { ...options, signal: undefined },
            lifetime,
          },
          { ...current, signal: lifetime },
        )) as ChildProcess;
        if (lifetime.aborted) remote.kill();
        Object.assign(child, { pid: remote.pid });
        remote.stdout?.pipe(stdout);
        remote.stderr?.pipe(stderr);
        if (remote.stdin) stdin.pipe(remote.stdin);
        remote.once("error", (error) => child.emit("error", error));
        remote.once("close", (code, signal) => finish(code, signal));
        child.emit("spawn");
        if (remote.exitCode !== null || remote.signalCode !== null)
          finish(remote.exitCode, remote.signalCode);
      })().catch((error) => {
        child.emit("error", error);
        finish(null, null);
      });
      return child;
    },
    async pty(cwd, cols, rows) {
      const current = scope(),
        selected = await handle("process", current);
      return selected.call(
        "pty",
        { cwd, cols, rows, lifetime: current.signal },
        current,
      ) as Promise<WorkspacePty>;
    },
  };
  const unbind = bindWorkspaceTransport(transport);
  const watching = owned(async () => {
    try {
      for await (const _revision of host.catalog!.changes(host.signal))
        await followStatus();
    } catch (error) {
      if (!host.signal.aborted)
        console.warn("Remote workspace status is unavailable", error);
    }
  });
  host.lifetime.defer(async () => {
    closed = true;
    unbind();
    await watching;
  });
}
