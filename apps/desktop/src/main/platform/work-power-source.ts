import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { PluginAccessDefinition } from "@yomni/contracts";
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
  ] as const;
  const group = {
    id: OWNER,
    title: "Keep-awake settings",
    locales: { zh: { title: "保持唤醒设置" } },
  };
  const permissionAccess: readonly PluginAccessDefinition[] = [
    {
      ...permissions[0],
      group,
      effect: "read",
      target: { kind: "permission", id: READ },
      locales: {
        zh: {
          title: "读取保持唤醒设置",
          description: "读取当前保持唤醒策略及其生效状态。",
        },
      },
    },
    {
      ...permissions[1],
      group,
      effect: "write",
      target: { kind: "permission", id: WRITE },
      locales: {
        zh: {
          title: "更改保持唤醒设置",
          description: "设置应用在何时请求阻止空闲休眠。",
        },
      },
    },
  ];
  const serviceOperations = [
    {
      operation: "get",
      effect: "read",
      title: "Read keep-awake mode",
      description: "Read the current keep-awake mode for older callers.",
      zh: {
        title: "读取保持唤醒模式",
        description: "为旧版调用方读取当前保持唤醒模式。",
      },
    },
    {
      operation: "set",
      effect: "write",
      title: "Set keep-awake mode",
      description: "Change the policy using a legacy keep-awake mode.",
      zh: {
        title: "设置保持唤醒模式",
        description: "使用旧版保持唤醒模式更改唤醒策略。",
      },
    },
    {
      operation: "status",
      effect: "read",
      title: "Read keep-awake status",
      description: "Check the current mode and whether protection is active.",
      zh: {
        title: "读取保持唤醒状态",
        description: "查看当前模式和保持唤醒是否生效。",
      },
    },
    {
      operation: "state",
      effect: "read",
      title: "Read keep-awake preferences and state",
      description:
        "Read the current policy, AC power preference and active state.",
      zh: {
        title: "读取保持唤醒偏好和状态",
        description: "读取当前策略、接通电源时的偏好及生效状态。",
      },
    },
    {
      operation: "configure",
      effect: "write",
      title: "Update keep-awake preferences",
      description:
        "Change the current policy or require AC power for agent work.",
      zh: {
        title: "更新保持唤醒偏好",
        description:
          "更改保持唤醒策略，或将智能体工作期间的保持唤醒限制为接通电源时。",
      },
    },
    {
      operation: "changed",
      effect: "observe",
      title: "Watch keep-awake status",
      description: "Receive legacy mode and active-status updates.",
      zh: {
        title: "监听保持唤醒状态",
        description: "接收旧版保持唤醒模式及生效状态的变化。",
      },
    },
    {
      operation: "stateChanged",
      effect: "observe",
      title: "Watch keep-awake preferences and state",
      description: "Receive updates when preferences or active state change.",
      zh: {
        title: "监听保持唤醒偏好和状态",
        description: "在保持唤醒偏好或生效状态变化时接收更新。",
      },
    },
  ] as const;
  const serviceAccess: PluginAccessDefinition[] = serviceOperations.map(
    ({ operation, effect, title, description, zh }) => ({
      id:
        SERVICE +
        "." +
        operation.replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase()),
      title,
      description,
      group,
      locales: { zh },
      effect,
      scope: "global",
      target: {
        kind: effect === "observe" ? "service-event" : "service-method",
        contract: PLATFORM_WORK_POWER_CONTRACT.contract,
        operation,
      },
    }),
  );
  return {
    manifest: {
      id: OWNER,
      name: "Agent work power settings",
      description:
        "Choose when to keep your computer awake during agent tasks in General settings or from the status bar.",
      locales: {
        zh: {
          name: "Agent 工作电源设置",
          description:
            "在通用设置或底部状态栏，选择智能体执行任务时是否让电脑保持唤醒。",
        },
      },
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: [READ, WRITE, "yomni.runs.read", "yomni.agent-tools.read"],
      contributions: ["permissions", "services"],
      declarations: {
        provides: {
          permissions,
          access: [...permissionAccess, ...serviceAccess],
        },
      },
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
