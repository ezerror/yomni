import { expect, it, vi } from "vitest";
import { ToolRegistry } from "@anypal/tool-runtime";
import { AgentPluginRuntime } from "@anypal/agent-host";
import { parsePluginManifest } from "@anypal/plugin-host";
import { PromptSectionRegistry } from "../../../packages/agent-host/src/prompt-section-registry";
import type {
  PromptSectionContribution,
  PromptSectionDeclaration,
} from "@anypal/contracts";

const base = {
  apiVersion: 1,
  id: "example.prompts",
  name: "Prompts",
  version: "1.0.0",
  main: "index.cjs",
  permissions: [],
  declarations: {},
};
const request = () => ({
  projectId: "p",
  sessionId: "s",
  runId: "r",
  signal: new AbortController().signal,
});
const fixed: PromptSectionDeclaration = {
  id: "format",
  description: "File formatting",
  mode: "static",
  text: "Use named links.",
};

it("carries declared source attribution through the public manifest and prompt registry", async () => {
  const manifest = parsePluginManifest({
    ...base,
    promptSections: [{ ...fixed, contextCategory: "skills" }],
  });
  const registry = new PromptSectionRegistry(() => true);
  registry.register("example.prompts", manifest.promptSections!);
  expect(await registry.collect(request())).toMatchObject([
    {
      text: fixed.mode === "static" ? fixed.text : undefined,
      contextCategory: "skills",
    },
  ]);
});
const dynamic: PromptSectionDeclaration = {
  id: "project",
  description: "Project convention",
  mode: "dynamic",
};

it("delivers selected mode guidance only while its tool is available", async () => {
  const registry = new PromptSectionRegistry(
    () => true,
    (id) => id === "flow_generate",
  );
  registry.register(
    "example.mode",
    [
      {
        id: "composer-mode",
        description: "Selected mode",
        mode: "dynamic",
        purpose: "mode",
        when: { anyToolAvailable: ["flow_generate"] },
      },
    ],
    [{ id: "composer-mode", provide: async () => "Design the graph first." }],
  );
  expect(
    await registry.collect({ ...request(), availableToolIds: [] }),
  ).toEqual([]);
  expect(
    await registry.collect({
      ...request(),
      availableToolIds: ["flow_generate"],
    }),
  ).toMatchObject([
    {
      owner: "example.mode",
      id: "composer-mode",
      purpose: "mode",
      text: "Design the graph first.",
    },
  ]);
});

it("rejects the removed entry, category-only declarations, duplicate IDs and mixed static/dynamic metadata", () => {
  for (const extra of [
    { agentGuidance: "old" },
    { contributions: ["promptSections"] },
    { promptSections: [fixed, fixed] },
    { promptSections: [{ ...dynamic, text: "undeclared static override" }] },
    { promptSections: [{ ...fixed, when: { anyToolAvailable: [] } }] },
  ])
    expect(() => parsePluginManifest({ ...base, ...extra })).toThrow();
});

it.each([
  ["undeclared", [], [{ id: "project", provide: async () => "hidden" }]],
  ["missing handler", [dynamic], []],
  [
    "static override",
    [fixed],
    [{ id: "format", provide: async () => "override" }],
  ],
  [
    "duplicate handler",
    [dynamic],
    [
      { id: "project", provide: async () => "one" },
      { id: "project", provide: async () => "two" },
    ],
  ],
] as [string, PromptSectionDeclaration[], PromptSectionContribution[]][])(
  "blocks %s before publishing any contribution",
  async (_label, promptSections, handlers) => {
    const adapter = vi.fn();
    const runtime = new AgentPluginRuntime(
      new ToolRegistry(),
      () => true,
      async () => "unused",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      [{ activate: adapter }],
    );
    runtime.add({
      manifest: parsePluginManifest({ ...base, promptSections }),
      load: async () => ({
        activate: async () => ({ promptSections: handlers }),
      }),
    });
    try {
      await runtime.reconcile(new Set([base.id]));
      expect(runtime.list()[0]).toMatchObject({ state: "error" });
      expect(adapter).not.toHaveBeenCalled();
      expect(await runtime.promptSections.collect(request())).toEqual([]);
    } finally {
      await runtime.close();
    }
  },
);

it("collects static text without tools and declared dynamic text, then revokes, re-enables and removes both", async () => {
  let enabled = true;
  const provide = vi.fn(
    async ({ sessionId }: { sessionId: string }) => `Session ${sessionId}`,
  );
  const runtime = new AgentPluginRuntime(
    new ToolRegistry(),
    () => enabled,
    async () => "unused",
  );
  runtime.add({
    manifest: parsePluginManifest({
      ...base,
      promptSections: [fixed, dynamic],
    }),
    load: async () => ({
      activate: async () => ({ promptSections: [{ id: "project", provide }] }),
    }),
  });
  try {
    await runtime.reconcile(new Set([base.id]));
    expect(runtime.list()[0]?.state).toBe("active");
    expect(
      (await runtime.promptSections.collect(request())).map((s) => s.text),
    ).toEqual(["Use named links.", "Session s"]);
    enabled = false;
    expect(await runtime.promptSections.collect(request())).toEqual([]);
    await runtime.reconcile(new Set());
    enabled = true;
    await runtime.reconcile(new Set([base.id]));
    expect(await runtime.promptSections.collect(request())).toHaveLength(2);
    await runtime.remove(base.id);
    expect(await runtime.promptSections.collect(request())).toEqual([]);
    expect(provide).toHaveBeenCalledTimes(2);
  } finally {
    await runtime.close();
  }
});

it("honors explicit tool conditions including an empty model tool snapshot", async () => {
  const registry = new PromptSectionRegistry(
    () => true,
    () => true,
  );
  registry.register("owner", [
    { ...fixed, when: { anyToolAvailable: ["read_file"] } },
  ]);
  expect(
    await registry.collect({ ...request(), availableToolIds: [] }),
  ).toEqual([]);
  expect(
    await registry.collect({ ...request(), availableToolIds: ["read_file"] }),
  ).toHaveLength(1);
});

it.each(["disabled", "removed", "replaced", "tool revoked"])(
  "discards pending dynamic text when %s",
  async (change) => {
    let enabled = true;
    let toolEnabled = true;
    const registry = new PromptSectionRegistry(
      () => enabled,
      () => toolEnabled,
    );
    let finish!: (value: string) => void;
    const dispose = registry.register(
      "owner",
      [{ ...dynamic, when: { anyToolAvailable: ["read_file"] } }],
      [
        {
          id: "project",
          provide: () =>
            new Promise<string>((resolve) => {
              finish = resolve;
            }),
        },
      ],
    );
    const pending = registry.collect({
      ...request(),
      availableToolIds: ["read_file"],
    });
    if (change === "disabled") enabled = false;
    else if (change === "tool revoked") toolEnabled = false;
    else {
      dispose();
      if (change === "replaced") registry.register("owner", [fixed]);
    }
    finish("stale");
    expect(await pending).toEqual([]);
  },
);

it("isolates failed dynamic providers and retains complete text without suppressing static sections", async () => {
  const registry = new PromptSectionRegistry(() => true);
  registry.register(
    "one",
    [dynamic, fixed],
    [
      {
        id: "project",
        provide: async () => {
          throw new Error("offline");
        },
      },
    ],
  );
  registry.register(
    "two",
    [dynamic],
    [{ id: "project", provide: async () => "x".repeat(40000) }],
  );
  const sections = await registry.collect(request());
  expect(sections[0]?.text).toBe(fixed.text);
  expect(sections[1]?.text).toHaveLength(40000);
});

it("waits for dynamic providers without an implicit deadline and retains subsequent static text", async () => {
  vi.useFakeTimers();
  try {
    let finish!: (value: string) => void;
    const registry = new PromptSectionRegistry(() => true);
    registry.register(
      "owner",
      [dynamic, fixed],
      [
        {
          id: "project",
          provide: () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        },
      ],
    );
    let settled = false;
    const pending = registry.collect(request()).then((value) => {
      settled = true;
      return value;
    });
    await vi.advanceTimersByTimeAsync(3000);
    expect(settled).toBe(false);
    finish("Complete delayed guidance");
    expect((await pending).map((section) => section.text)).toEqual([
      "Complete delayed guidance",
      fixed.mode === "static" ? fixed.text : "",
    ]);
  } finally {
    vi.useRealTimers();
  }
});

it("cancels collection and discards earlier text if its owner is revoked during another provider", async () => {
  let enabled = true;
  const registry = new PromptSectionRegistry(
    (owner) => owner !== "first" || enabled,
  );
  registry.register("first", [fixed]);
  registry.register(
    "second",
    [dynamic],
    [
      {
        id: "project",
        provide: async () => {
          enabled = false;
          return "Current";
        },
      },
    ],
  );
  expect(
    (await registry.collect(request())).map((section) => section.owner),
  ).toEqual(["second"]);
  const controller = new AbortController();
  registry.register(
    "third",
    [dynamic],
    [
      {
        id: "project",
        provide: async () => {
          controller.abort(new Error("cancelled"));
          return "Stale";
        },
      },
    ],
  );
  await expect(
    registry.collect({ ...request(), signal: controller.signal }),
  ).rejects.toThrow("cancelled");
});
