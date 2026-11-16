import { expect, it, vi } from "vitest";
import { parsePluginManifest } from "../../../packages/plugin-host/src/manifest";
import { PluginRuntime } from "../../../packages/plugin-host/src/runtime";
import { validateDeclarations } from "../../../packages/plugin-host/src/declarations";

const base = {
  apiVersion: 1,
  id: "example.cards",
  name: "Cards",
  version: "1.0.0",
  main: "index.cjs",
  extensions: ["yomni.ui.panel"],
  hostRenderers: { card: { root: "ui", entry: "card.js" } },
};
const entry = { id: "example.cards.panel", slot: "yomni.ui.panel" };
const command = {
  id: "example.cards.read",
  title: "Read",
  requiredPermissions: [],
  inputSchema: { type: "object" },
};
const context = {
  projectId: "p",
  sessionId: "s",
  runId: "ui",
  signal: new AbortController().signal,
};

it.each([
  ["missing declarations", undefined],
  ["missing UI entry", { provides: { commands: [command] } }],
  ["missing flag", { provides: { ui: [entry], commands: [command] } }],
  [
    "false flag",
    {
      provides: {
        ui: [{ ...entry, messagePresentation: false }],
        commands: [command],
      },
    },
  ],
  [
    "different entry",
    {
      provides: {
        ui: [
          { ...entry, id: "example.cards.other", messagePresentation: true },
        ],
        commands: [command],
      },
    },
  ],
])(
  "blocks %s before publishing UI, commands or calling adapters",
  async (_label, declarations) => {
    const adapter = vi.fn();
    const render = vi.fn(async () => ({ title: "Card", children: [] }));
    const run = vi.fn();
    const manifest = parsePluginManifest({
      ...base,
      contributions: ["commands"],
      declarations,
    });
    const runtime = new PluginRuntime(
      [{ activate: adapter }],
      () => true,
      async () => "unused",
    );
    runtime.add({
      manifest,
      load: async () => ({
        activate: async () => ({
          commands: [{ ...command, run }],
          ui: [
            {
              ...entry,
              slot: "yomni.ui.panel",
              hostRenderer: "card",
              messagePresentation: true,
              requiredPermissions: [],
              render,
            },
          ],
        }),
      }),
      readFrontend: async () => ({
        body: new Uint8Array(),
        mime: "text/javascript",
      }),
    });
    try {
      await runtime.reconcile(new Set([manifest.id]));
      expect(runtime.list()[0]).toMatchObject({ state: "error" });
      expect(runtime.list()[0]?.error).toContain(
        declarations
          ? "Undeclared message presentation"
          : "Plugin declarations required",
      );
      expect(adapter).not.toHaveBeenCalled();
      expect(runtime.ui.list("p")).toEqual([]);
      expect(runtime.commands.list("p")).toEqual([]);
      await expect(
        runtime.ui.request(
          {
            id: entry.id,
            sessionId: "s",
            locale: "en",
            presentation: "message",
          },
          context,
        ),
      ).rejects.toThrow("unavailable");
      expect(render).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
    } finally {
      await runtime.close();
    }
  },
);

it.each(["yomni.ui.panel"])(
  "accepts declared message rendering with %s and revokes it on disable",
  async (slot) => {
    const manifest = parsePluginManifest({
      ...base,
      declarations: {
        provides: { ui: [{ ...entry, slot, messagePresentation: true }] },
      },
    });
    const runtime = new PluginRuntime(
      [],
      () => true,
      async () => "unused",
    );
    runtime.add({
      manifest,
      load: async () => ({
        activate: async () => ({
          ui: [
            {
              ...entry,
              slot: "yomni.ui.panel",
              hostRenderer: "card",
              messagePresentation: true,
              requiredPermissions: [],
              render: async (request) => ({
                title: "Card",
                children: [],
                data: request.presentation ?? "panel",
              }),
            },
          ],
        }),
      }),
      readFrontend: async () => ({
        body: new Uint8Array(),
        mime: "text/javascript",
      }),
    });
    const request = {
      id: entry.id,
      sessionId: "s",
      locale: "en",
      presentation: "message" as const,
    };
    try {
      await runtime.reconcile(new Set([manifest.id]));
      expect(runtime.list()[0]?.state).toBe("active");
      expect((await runtime.ui.request(request, context)).data).toBe("message");
      expect(
        (
          await runtime.ui.request(
            { id: entry.id, sessionId: "s", locale: "en" },
            context,
          )
        ).data,
      ).toBe("panel");
      await runtime.reconcile(new Set());
      expect(runtime.ui.list("p")).toEqual([]);
      await expect(runtime.ui.request(request, context)).rejects.toThrow(
        "unavailable",
      );
    } finally {
      await runtime.close();
    }
  },
);

it("validates message declaration types and rejects non-panel declarations", () => {
  for (const invalid of [
    { ...entry, messagePresentation: "true" },
    { ...entry, slot: "yomni.conversation.header", messagePresentation: true },
  ]) {
    expect(() =>
      parsePluginManifest({
        ...base,
        declarations: { provides: { ui: [invalid] } },
      }),
    ).toThrow();
  }
});

it("rejects an ordinary legacy panel without declarations", () => {
  expect(() =>
    validateDeclarations(parsePluginManifest(base), {
      ui: [
        {
          ...entry,
          slot: "yomni.ui.panel",
          requiredPermissions: [],
          render: async () => ({ title: "Panel", children: [] }),
        },
      ],
    }),
  ).toThrow("Plugin declarations required");
});
