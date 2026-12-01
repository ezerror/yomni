import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { PluginSource } from "@yomni/plugin-host";
import type {
  PluginContext,
  PluginServiceMethod,
} from "@yomni/contracts/plugin";
import {
  RUN_EXECUTION_QUERY,
  type RunEvent,
} from "@yomni/contracts/run-execution";
import { AGENT_TOOLS_CATALOG_CONTRACT } from "@yomni/contracts/agent-tools";
import {
  PLATFORM_WORK_POWER_CONTRACT,
  WORK_POWER_MODES,
  WORK_POWER_POLICIES,
  type WorkPowerMode,
  type WorkPowerPreferences,
  type WorkPowerState,
  type WorkPowerStatus,
} from "@yomni/contracts/platform-window";
import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import { runExecutionClient } from "@yomni/plugin-sdk/run-execution";
import { z } from "zod";
import { readJson, writeJson } from "../infrastructure/atomic-json";
import { hasLocalAgentWork, type WorkPower } from "./work-power";

const OWNER = "yomni.platform.work-power";
const SERVICE = `${OWNER}.settings`;
const READ = `${OWNER}.read`;
const WRITE = `${OWNER}.write`;
const legacyModeSchema = z.enum(WORK_POWER_MODES);
const preferencesSchema = z.strictObject({
  policy: z.enum(WORK_POWER_POLICIES),
  agentOnAcOnly: z.boolean(),
});
const preferencePatchSchema = preferencesSchema
  .partial()
  .refine(
    (value) => value.policy !== undefined || value.agentOnAcOnly !== undefined,
    "At least one work power preference is required.",
  );
const legacyPreferences: Record<WorkPowerMode, WorkPowerPreferences> = {
  whenPluggedIn: { policy: "agent", agentOnAcOnly: true },
  always: { policy: "agent", agentOnAcOnly: false },
  never: { policy: "off", agentOnAcOnly: true },
};

function readPreferences(saved: unknown): WorkPowerPreferences {
  const current = preferencesSchema.safeParse(saved);
  if (current.success) return current.data;
  return legacyPreferences[
    legacyModeSchema.catch("whenPluggedIn").parse(saved)
  ];
}

function legacyStatus(state: WorkPowerState): WorkPowerStatus {
  const { policy, active, agentOnAcOnly } = state;
  const mode =
    policy === "off"
      ? "never"
      : policy === "on" || !agentOnAcOnly
        ? "always"
        : "whenPluggedIn";
  return { mode, active };
}

function observeWork(host: PluginContext, power: WorkPower): void {
  let revision = 0;
  let checking = false;
  const signal = host.signal;
  function change() {
    if (signal.aborted) return;
    revision++;
    if (!checking) void check();
  }
  async function check() {
    checking = true;
    let requested: number;
    do {
      requested = revision;
      let working = false;
      try {
        const query = host.services?.runs;
        if (query) {
          const catalog = host.services?.tools;
          const [runs, approvals] = await Promise.all([
            runExecutionClient({ query }, { signal }).list(),
            catalog
              ? new AgentToolsClient({ catalog }, { signal }).approvals()
              : undefined,
          ]);
          working = hasLocalAgentWork(runs, approvals?.pending ?? []);
        }
      } catch {
        // A provider may be revoked while reading its live state.
      }
      if (!signal.aborted && requested === revision) power.setWorking(working);
    } while (!signal.aborted && requested !== revision);
    checking = false;
  }
  async function observe(
    alias: "runs" | "tools",
    event: string,
    relevant: (value: unknown) => boolean,
  ) {
    while (!signal.aborted) {
      try {
        const subscription = host.services?.[alias]?.subscribe(event, {
          signal,
        });
        change();
        if (subscription) {
          for await (const value of subscription) if (relevant(value)) change();
        }
      } catch {
        // Rebind to the next provider after shutdown or replacement.
      }
      change();
      await delay(1000, undefined, { signal, ref: false }).catch(() => {});
    }
  }
  signal.addEventListener("abort", () => power.setWorking(false), {
    once: true,
  });
  void observe("runs", "event", (value) => {
    const event = value as RunEvent;
    return (
      event.type.startsWith("run.") ||
      event.type === "tool.started" ||
      event.type === "tool.finished"
    );
  });
  void observe("tools", "changed", () => true);
}

export function workPowerSource(power: WorkPower): PluginSource {
  const permissions = [
    {
      id: READ,
      scope: "global" as const,
      title: "Read keep-awake settings",
      description: "Read the current policy and whether it is active",
    },
    {
      id: WRITE,
      scope: "global" as const,
      title: "Change keep-awake settings",
      description:
        "Set when the application requests protection from idle sleep",
    },
  ];
  return {
    manifest: {
      id: OWNER,
      name: "Agent work power settings",
      locales: { zh: { name: "Agent 工作电源设置" } },
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: [READ, WRITE, "yomni.runs.read", "yomni.agent-tools.read"],
      contributions: ["permissions", "services"],
      declarations: { provides: { permissions } },
      consumes: {
        runs: {
          ...RUN_EXECUTION_QUERY,
          autoBind: true,
          optional: true,
          bindingMode: "dynamic",
        },
        tools: {
          ...AGENT_TOOLS_CATALOG_CONTRACT,
          autoBind: true,
          optional: true,
          bindingMode: "dynamic",
        },
      },
      provides: { [SERVICE]: PLATFORM_WORK_POWER_CONTRACT },
    },
    load: async () => ({
      activate: async (host) => {
        const file = join(host.storagePath, "work-power.json");
        const saved = await readJson<unknown>(file, undefined).catch(
          (error) => {
            console.warn("Unable to read agent work power settings", error);
            return undefined;
          },
        );
        let preferences = readPreferences(saved);
        let writes = Promise.resolve();
        if (!host.signal.aborted) power.setPreferences(preferences);
        observeWork(host, power);
        host.signal.addEventListener(
          "abort",
          () => power.setPreferences({ ...preferences, policy: "off" }),
          { once: true },
        );

        function configure(
          update: z.infer<typeof preferencePatchSchema>,
          signal: AbortSignal,
        ) {
          const write = writes.then(async () => {
            signal.throwIfAborted();
            host.signal.throwIfAborted();
            const next = {
              policy: update.policy ?? preferences.policy,
              agentOnAcOnly: update.agentOnAcOnly ?? preferences.agentOnAcOnly,
            };
            if (
              preferences.policy !== next.policy ||
              preferences.agentOnAcOnly !== next.agentOnAcOnly
            ) {
              await writeJson(file, next);
              preferences = next;
              if (!host.signal.aborted) power.setPreferences(next);
            }
            return power.state();
          });
          writes = write.then(
            () => {},
            () => {},
          );
          return write;
        }

        const get: PluginServiceMethod = {
          requiredPermissions: [READ],
          call: async () => legacyStatus(power.state()).mode,
        };
        const set: PluginServiceMethod = {
          requiredPermissions: [WRITE],
          call: async (input, { signal }) => {
            const mode = legacyModeSchema.parse(input);
            return legacyStatus(
              await configure(legacyPreferences[mode], signal),
            ).mode;
          },
        };
        host.lifetime.defer(() => writes);
        return {
          permissions,
          services: {
            [SERVICE]: {
              ...PLATFORM_WORK_POWER_CONTRACT,
              methods: {
                get,
                set,
                status: {
                  requiredPermissions: [READ],
                  call: async () => legacyStatus(power.state()),
                },
                state: {
                  requiredPermissions: [READ],
                  call: async () => power.state(),
                },
                configure: {
                  requiredPermissions: [WRITE],
                  call: (input, { signal }) =>
                    configure(preferencePatchSchema.parse(input), signal),
                },
              },
              events: {
                changed: {
                  requiredPermissions: [READ],
                  subscribe: (emit) =>
                    power.subscribe((state) => emit(legacyStatus(state))),
                },
                stateChanged: {
                  requiredPermissions: [READ],
                  subscribe: (emit) => power.subscribe(emit),
                },
              },
            },
          },
        };
      },
    }),
  };
}
