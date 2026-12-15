import { resolve } from "node:path";
import { expect, it } from "vitest";
import type { PluginManifest } from "@yomni/contracts";
import { SlotRegistry } from "../../../packages/plugin-host/src/slots/slot-registry";
import { readPluginManifest } from "./fixtures/plugin-package";

it("connects the shipped application regions through their public declarations", async () => {
  const names = [
    "workbench",
    "conversation-views",
    "projects",
    "composer",
    "settings",
    "plugin-manager",
    "user-accounts",
    "models",
    "connectors",
    "notifications",
    "updates",
    "model-cli",
    "storage-usage",
    "network-proxy",
    "agent-tools",
  ];
  const manifests: PluginManifest[] = names.map((name) =>
    readPluginManifest(resolve("../../plugins", name)),
  );
  const slots = new SlotRegistry(() => true);
  const cleanup: (() => void)[] = [];
  try {
    // All owners' positions exist before matching; registration order is independent of UI load order.
    for (const manifest of manifests)
      cleanup.push(
        slots.register(
          manifest.id,
          manifest.declarations?.provides?.kinds ?? [],
          manifest.declarations?.provides?.slots ?? [],
          [],
        ),
      );
    for (const manifest of [...manifests].reverse())
      cleanup.push(
        slots.register(
          manifest.id,
          [],
          [],
          // The runtime binds executable renderers separately. This fixture
          // exercises application components and data submitted to SlotRegistry.
          (manifest.declarations?.consumes?.slots ?? []).filter(
            (entry) => entry.content.renderer !== entry.id,
          ),
        ),
      );
    const context = {
      projectId: "project",
      sessionId: "conversation",
      locale: "en",
      accountKey: "account",
    };
    const expected: [string, string, ...string[]][] = [
      ["yomni.app-shell", "workspace", "yomni.app-conversations.application"],
      ["yomni.app-shell", "account-gate", "yomni.user-accounts.account-gate"],
      [
        "yomni.app-shell",
        "effects",
        "yomni.app-conversations.window-policy",
        "yomni.updates.startup-highlights",
      ],
      ["yomni.app-conversations", "project-state", "yomni.app-projects.state"],
      [
        "yomni.app-conversations",
        "project-selector",
        "yomni.app-projects.selector",
      ],
      [
        "yomni.app-conversations",
        "project-navigation",
        "yomni.app-projects.navigation",
      ],
      ["yomni.app-conversations", "composer", "yomni.composer.input"],
      ["yomni.app-conversations", "settings", "yomni.settings.page"],
      ["yomni.app-conversations", "plugins", "yomni.plugin-manager.page"],
      ["yomni.app-conversations", "connectors", "yomni.connectors.page"],
      [
        "yomni.app-conversations",
        "notification-presenter",
        "yomni.notifications.presenter",
      ],
    ];
    for (const [owner, region, ...contributions] of expected) {
      const result = slots.resolve(
        owner,
        `${owner}.${region}`,
        context,
        "project",
      );
      expect(result.diagnostics, `${owner}.${region}`).toEqual([]);
      expect(
        result.matches.map((item) => item.contribution.id),
        `${owner}.${region}`,
      ).toEqual(contributions);
    }
    const highlightExamples = slots.resolve(
      "yomni.updates",
      "yomni.updates.highlight-examples",
      {},
      "project",
    );
    expect(highlightExamples.diagnostics).toEqual([]);
    expect(
      highlightExamples.matches.map((item) => item.contribution.id),
    ).toEqual(["yomni.model-cli.history-example"]);
    const sections = slots.resolve(
      "yomni.settings",
      "yomni.settings.sections",
      { projectId: "project", sessionId: "conversation", locale: "en" },
      "project",
    );
    expect(sections.diagnostics).toEqual([]);
    expect(sections.matches.map((item) => item.contribution.id).sort()).toEqual(
      [
        "yomni.connectors.settings",
        "yomni.models.agent-launch-settings",
        "yomni.models.settings",
        "yomni.network-proxy.settings",
        "yomni.notifications.settings",
        "yomni.plugin-manager.settings",
        "yomni.storage-usage.diagnostics",
        "yomni.storage-usage.settings",
      ],
    );
    const panels = slots.resolve(
      "yomni.settings",
      "yomni.settings.general.panels",
      { projectId: "project", sessionId: "conversation", locale: "en" },
      "project",
    );
    expect(panels.diagnostics).toEqual([]);
    expect(
      panels.matches.map(({ contribution }) => contribution),
    ).toContainEqual(
      expect.objectContaining({
        id: "yomni.user-accounts.settings",
        content: expect.objectContaining({ placement: "top" }),
      }),
    );
  } finally {
    for (const dispose of cleanup.reverse()) dispose();
  }
});
