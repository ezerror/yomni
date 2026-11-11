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
          manifest.declarations?.consumes?.slots ?? [],
        ),
      );
    const context = {
      projectId: "project",
      sessionId: "conversation",
      locale: "en",
      accountKey: "account",
    };
    const expected: [string, string, string][] = [
      ["pal.app-shell", "workspace", "pal.app-conversations.application"],
      ["pal.app-shell", "account-gate", "pal.user-accounts.account-gate"],
      ["pal.app-shell", "effects", "pal.app-conversations.window-policy"],
      ["pal.app-conversations", "project-state", "pal.app-projects.state"],
      [
        "pal.app-conversations",
        "project-selector",
        "pal.app-projects.selector",
      ],
      [
        "pal.app-conversations",
        "project-navigation",
        "pal.app-projects.navigation",
      ],
      ["pal.app-conversations", "composer", "pal.composer.input"],
      ["pal.app-conversations", "settings", "pal.settings.page"],
      ["pal.app-conversations", "plugins", "pal.plugin-manager.page"],
      ["pal.app-conversations", "connectors", "pal.connectors.page"],
      [
        "pal.app-conversations",
        "notification-presenter",
        "pal.notifications.presenter",
      ],
    ];
    for (const [owner, region, contribution] of expected) {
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
      ).toEqual([contribution]);
    }
    const sections = slots.resolve(
      "pal.settings",
      "pal.settings.sections",
      { projectId: "project", sessionId: "conversation", locale: "en" },
      "project",
    );
    expect(sections.diagnostics).toEqual([]);
    expect(sections.matches.length).toBeGreaterThan(8);
  } finally {
    for (const dispose of cleanup.reverse()) dispose();
  }
});
