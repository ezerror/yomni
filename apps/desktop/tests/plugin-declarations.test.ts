import { skillEnvelope } from "./fixtures/skill-envelope";
import { expect, it, vi } from "vitest";
import type {
  PluginContributions,
  PluginManifest,
  PluginUiContribution,
} from "@yomni/contracts";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import { ToolRegistry } from "@yomni/tool-runtime";
import { AgentPluginRuntime } from "@yomni/agent-host";
import { validateContributionDeclarations } from "../../../packages/plugin-host/src/contribution-declarations";
import { validateAgentContributions } from "../../../packages/agent-host/src/validate-agent-contributions";

const manifest: PluginManifest = {
  declarations: {},
  apiVersion: 1,
  id: "example.declarations",
  name: "Declarations",
  version: "1.0.0",
  main: "index.cjs",
  permissions: [],
};
const keys: NonNullable<PluginManifest["contributions"]> = [
  "commands",
  "composer",
  "services",
  "openers",
  "translations",
  "runChanges",
  "contextProviders",
  "promptPolicy",
  "promptEditor",
  "runCompleted",
  "observationSchedule",
  "sessionDeleted",
  "validateSkillSource",
];
it.each(keys)(
  "rejects undeclared %s before invoking any host adapter",
  async (key) => {
    const activate = vi.fn();
    const runtime = new PluginRuntime(
      [
        {
          contributionKeys: keys.filter(
            (item) =>
              ![
                "commands",
                "composer",
                "services",
                "openers",
                "translations",
              ].includes(item),
          ),
          activate,
        },
      ],
      () => true,
      async () => "unused",
    );
    const value =
      key === "services"
        ? {
            "example.declarations.legacy": {
              contract: "example.service",
              apiVersion: 1,
              methods: {},
            },
          }
        : [{}];
    runtime.add({
      manifest,
      load: async () => ({
        activate: async () => ({ [key]: value }) as PluginContributions,
      }),
    });
    try {
      await runtime.reconcile(new Set([manifest.id]));
      expect(runtime.list()[0]).toMatchObject({ state: "error" });
      expect(runtime.list()[0]?.error).toContain(
        key === "composer" ? "Unsupported contribution" : "Undeclared",
      );
      expect(activate).not.toHaveBeenCalled();
      expect(runtime.available(manifest.id)).toBe(false);
    } finally {
      await runtime.close();
    }
  },
);
it.each(keys)(
  "accepts an explicit %s declaration without granting extra permissions",
  (key) => {
    const value =
      key === "services" ? { "example.declarations.legacy": {} } : [{}];
    const declared = parsePluginManifest({ ...manifest, contributions: [key] });
    expect(() =>
      validateContributionDeclarations(declared, {
        [key]: value,
      } as PluginContributions),
    ).not.toThrow();
    expect(declared.permissions).toEqual([]);
  },
);
const slots: PluginUiContribution["slot"][] = [
  "yomni.ui.panel",
  "yomni.ui.workbench",
  "yomni.conversation.before-composer",
  "yomni.conversation.header",
  "yomni.conversation.composer",
  "yomni.conversation.composer.dock",
  "yomni.sidebar.footer.action",
  "yomni.settings.general.item",
  "yomni.settings.theme.item",
  "yomni.composer.environment",
  "yomni.conversation.stage",
  "yomni.window.overlay",
  "yomni.tool.result",
  "yomni.tool.approval",
];
it.each(slots)("requires the exact UI slot declaration for %s", (slot) => {
  const contributions: PluginContributions = {
    ui: [
      {
        id: manifest.id + ".card",
        slot,
        requiredPermissions: [],
        render: async () => ({ title: "Card", children: [] }),
      },
    ],
  };
  expect(() =>
    validateContributionDeclarations(manifest, contributions),
  ).toThrow(`Undeclared UI extension: ${slot}`);
  expect(() =>
    validateContributionDeclarations(
      { ...manifest, extensions: [slot] },
      contributions,
    ),
  ).not.toThrow();
});
it("publishes no declared commands when another contribution is undeclared", async () => {
  const execute = vi.fn();
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "unused",
  );
  runtime.add({
    manifest: {
      ...manifest,
      contributions: ["commands"],
      declarations: {
        provides: {
          commands: [
            {
              id: manifest.id + ".run",
              title: "Run",
              requiredPermissions: [],
              inputSchema: { type: "object" },
              accountMenu: { title: "Run" },
            },
          ],
        },
      },
    },
    load: async () => ({
      activate: async () => ({
        commands: [
          {
            id: manifest.id + ".run",
            title: "Run",
            run: execute,
            requiredPermissions: [],
            inputSchema: { type: "object" },
            accountMenu: { title: "Run" },
          },
        ],
        ui: [
          {
            id: manifest.id + ".card",
            slot: "yomni.conversation.header",
            requiredPermissions: [],
            render: async () => ({ title: "Card", children: [] }),
          },
        ],
      }),
    }),
  });
  try {
    await runtime.reconcile(new Set([manifest.id]));
    expect(runtime.commands.list("p")).toEqual([]);
    expect(runtime.ui.list("p")).toEqual([]);
    await expect(
      runtime.commands.execute(manifest.id + ".run", "p", "s"),
    ).rejects.toThrow("unavailable");
    expect(execute).not.toHaveBeenCalled();
  } finally {
    await runtime.close();
  }
});
it("activates declared commands, executes them and revokes them on disable", async () => {
  let active = false;
  const execute = vi.fn(() => {
    active = !active;
  });
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "unused",
  );
  runtime.add({
    manifest: {
      ...manifest,
      contributions: ["commands"],
      declarations: {
        provides: {
          commands: [
            {
              id: manifest.id + ".run",
              title: "Run",
              requiredPermissions: [],
              inputSchema: { type: "object" },
              accountMenu: { title: "Run" },
            },
          ],
        },
      },
    },
    load: async () => ({
      activate: async () => ({
        commands: [
          {
            id: manifest.id + ".run",
            title: "Run",
            run: execute,
            requiredPermissions: [],
            inputSchema: { type: "object" },
            accountMenu: { title: "Run" },
            resolveAccountMenu: () => ({ title: active ? "Stop" : "Run" }),
          },
        ],
      }),
    }),
  });
  try {
    await runtime.reconcile(new Set([manifest.id]));
    expect(runtime.list()[0]?.state).toBe("active");
    expect(runtime.commands.list("p")).toHaveLength(1);
    expect(runtime.commands.list("p")[0]?.accountMenu?.title).toBe("Run");
    await runtime.commands.execute(manifest.id + ".run", "p", "s");
    expect(execute).toHaveBeenCalledOnce();
    expect(runtime.commands.list("p")[0]?.accountMenu?.title).toBe("Stop");
    await runtime.reconcile(new Set());
    expect(runtime.commands.list("p")).toEqual([]);
    await expect(
      runtime.commands.execute(manifest.id + ".run", "p", "s"),
    ).rejects.toThrow("unavailable");
  } finally {
    await runtime.close();
  }
});
it.each([false, true])(
  "only renders a UI contribution when its slot is declared (%s)",
  async (declared) => {
    const render = vi.fn(async () => ({ title: "Card", children: [] }));
    const runtime = new PluginRuntime(
      [],
      () => true,
      async () => "unused",
    );
    const id = manifest.id + ".card";
    runtime.add({
      manifest: {
        ...manifest,
        extensions: declared ? ["yomni.conversation.header"] : ["yomni.ui.panel"],
        hostRenderers: { entry: { root: "ui", entry: "entry.js" } },
        declarations: {
          provides: { ui: [{ id, slot: "yomni.conversation.header" }] },
        },
      },
      load: async () => ({
        activate: async () => ({
          ui: [
            {
              id,
              slot: "yomni.conversation.header",
              hostRenderer: "entry",
              requiredPermissions: [],
              render,
            },
          ],
        }),
      }),
      readFrontend: async () => ({
        mime: "text/javascript",
        body: new Uint8Array(),
      }),
    });
    const request = () =>
      runtime.ui.request(
        { id, sessionId: "s", locale: "en" },
        {
          projectId: "p",
          sessionId: "s",
          runId: "r",
          signal: new AbortController().signal,
        },
      );
    try {
      await runtime.reconcile(new Set([manifest.id]));
      if (declared) {
        expect(runtime.ui.list("p")).toHaveLength(1);
        expect(await request()).toMatchObject({ title: "Card" });
        expect(render).toHaveBeenCalledOnce();
      } else {
        expect(runtime.ui.list("p")).toEqual([]);
        await expect(request()).rejects.toThrow("unavailable");
        expect(render).not.toHaveBeenCalled();
      }
    } finally {
      await runtime.close();
    }
  },
);
it("exposes a declared skill and revokes its model loader when disabled", async () => {
  const skill = { id: manifest.id, name: "Skill", description: "Instructions" };
  const tools = new ToolRegistry();
  const runtime = new AgentPluginRuntime(
    tools,
    () => true,
    async () => "unused",
  );
  runtime.add({
    manifest: { ...manifest, skills: [skill] },
    load: async () => ({
      activate: async () => ({
        skills: [{ ...skill, read: async () => "Declared instructions" }],
      }),
    }),
  });
  try {
    await runtime.reconcile(new Set([manifest.id]));
    expect(runtime.list()[0]?.state).toBe("active");
    const execute = tools.get("skill_execute")!.contribution.execute;
    expect(
      skillEnvelope(
        await execute(
          { skill: skill.id },
          {
            projectId: "p",
            sessionId: "s",
            runId: "r",
            signal: new AbortController().signal,
          },
        ),
      ),
    ).toMatchObject({ instructions: "Declared instructions" });
    await runtime.reconcile(new Set());
    expect(tools.get("skill_execute")).toBeUndefined();
  } finally {
    await runtime.close();
  }
});
it.each(["absent", "changed", "duplicate", "missing"])(
  "rejects %s skill declarations without exposing skill_execute",
  async (mode) => {
    const skill = { id: manifest.id, name: "Skill", description: "Original" };
    const tools = new ToolRegistry();
    const runtime = new AgentPluginRuntime(
      tools,
      () => true,
      async () => "unused",
    );
    const read = vi.fn(async () => "Instructions");
    const active = {
      ...skill,
      ...(mode === "changed" ? { description: "Changed" } : {}),
      read,
    };
    runtime.add({
      manifest: {
        ...manifest,
        ...(mode !== "absent" ? { skills: [skill] } : {}),
      },
      load: async () => ({
        activate: async () => ({
          skills:
            mode === "missing"
              ? []
              : mode === "duplicate"
                ? [active, active]
                : [active],
        }),
      }),
    });
    try {
      await runtime.reconcile(new Set([manifest.id]));
      expect(runtime.list()[0]?.state).toBe("error");
      expect(tools.get("skill_execute")).toBeUndefined();
      expect(read).not.toHaveBeenCalled();
    } finally {
      await runtime.close();
    }
  },
);
it("accepts all fifteen UI declarations and rejects duplicates and unknown contributions", () => {
  expect(
    parsePluginManifest({
      ...manifest,
      extensions: [...slots, "yomni.ui.settings"],
    }).extensions,
  ).toHaveLength(15);
  expect(() =>
    parsePluginManifest({
      ...manifest,
      extensions: ["yomni.ui.panel", "yomni.ui.panel"],
    }),
  ).toThrow("extensions");
  expect(() =>
    parsePluginManifest({
      ...manifest,
      contributions: ["commands", "commands"],
    }),
  ).toThrow("contributions");
  expect(() =>
    parsePluginManifest({ ...manifest, contributions: ["unknown"] }),
  ).toThrow();
});
it("requires dedicated catalogs rather than accepting similarly named UI declarations", () => {
  const tool = {
    id: "declared_tool",
    title: "Tool",
    description: "Tool",
    inputSchema: { type: "object" as const },
    requiredPermissions: [],
  };
  const skill = { id: manifest.id, name: "Skill", description: "Skill" };
  const settings = { commands: [] };
  const contributions = {
    tools: [{ definition: tool, execute: async () => ({}) }],
    skills: [{ ...skill, read: async () => "Instructions" }],
    settings,
  };
  for (const key of ["tools", "skills"] as const)
    expect(() =>
      validateAgentContributions(
        { ...manifest, extensions: ["yomni.ui.settings"] },
        { [key]: contributions[key] },
      ),
    ).toThrow(`Undeclared contribution: ${key}`);
  const declared = {
    ...manifest,
    tools: [tool],
    skills: [skill],
    settings: { title: "Settings", frontend: "settings" },
  };
  expect(() =>
    validateAgentContributions(declared, contributions),
  ).not.toThrow();
  expect(() =>
    validateContributionDeclarations(manifest, { settings }),
  ).toThrow("Undeclared contribution: settings");
  expect(() =>
    validateContributionDeclarations(
      declared,
      contributions,
      new Set(["tools", "skills"]),
    ),
  ).not.toThrow();
});
it("accepts advertised contract services and separately declared legacy services", () => {
  const name = manifest.id + ".service";
  const contributions = {
    services: {
      [name]: { apiVersion: 1, contract: "example.service", methods: {} },
    },
  };
  expect(() =>
    validateContributionDeclarations(manifest, contributions),
  ).toThrow("Undeclared service");
  expect(() =>
    validateContributionDeclarations(
      {
        ...manifest,
        provides: { [name]: { contract: "example.service", apiVersion: 1 } },
      },
      contributions,
    ),
  ).not.toThrow();
  expect(() =>
    validateContributionDeclarations(
      { ...manifest, contributions: ["services"] },
      {
        services: {
          [name]: { contract: "example.service", apiVersion: 1, methods: {} },
        },
      },
    ),
  ).not.toThrow();
});
it.each(["inherited", "non-enumerable", "getter"])(
  "rejects %s contributions that could escape declaration enumeration",
  async (mode) => {
    const ui = [
      {
        id: manifest.id + ".card",
        slot: "yomni.conversation.header",
        requiredPermissions: [],
        render: vi.fn(async () => ({ title: "Card", children: [] })),
      },
    ];
    const contributions =
      mode === "inherited"
        ? Object.create({ ui })
        : Object.defineProperty(
            {},
            "ui",
            mode === "getter"
              ? { enumerable: true, get: () => ui }
              : { value: ui },
          );
    const runtime = new PluginRuntime(
      [],
      () => true,
      async () => "unused",
    );
    runtime.add({
      manifest,
      load: async () => ({ activate: async () => contributions }),
    });
    try {
      await runtime.reconcile(new Set([manifest.id]));
      expect(runtime.list()[0]?.state).toBe("error");
      expect(runtime.ui.list("p")).toEqual([]);
      expect(ui[0]!.render).not.toHaveBeenCalled();
    } finally {
      await runtime.close();
    }
  },
);
