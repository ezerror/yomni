import { readPluginManifest } from "@yomni/plugin-host/testing";
import type { PluginSlotRequest, PluginSlotSnapshot } from "@yomni/contracts";
import { expect, it, vi } from "vitest";
import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";
import { SlotRegistry } from "../../../packages/plugin-host/src/slots/slot-registry";
import { SlotInstanceService } from "../../../packages/plugin-host/src/slots/slot-instance-service";
import { toolSettingsPage } from "../ui/features/chat/tool-setup";

const workspace = "yomni.app-shell.workspace";
const providerSections = "yomni.settings.sections";
type MountedSlot = { id: string; snapshot: PluginSlotSnapshot };

it.each([
  { label: "project side chat", projectId: "project-a", sessionId: "side-chat" },
  { label: "independent chat", projectId: undefined, sessionId: "independent-chat" },
])("opens the provider settings contribution in the $label from its recorded tool scope", async ({ projectId, sessionId }) => {
  const manifests = ["workbench", "conversation-views", "settings", "connectors"].map((name) =>
    readPluginManifest(new URL(`../../${name}/`, import.meta.url)),
  );
  const enabled = new Set(manifests.map(({ id }) => id));
  const available = (id: string) => enabled.has(id);
  const registry = new SlotRegistry(available);
  for (const manifest of manifests)
    registry.register(
      manifest.id,
      manifest.declarations?.provides?.kinds ?? [],
      manifest.declarations?.provides?.slots ?? [],
      manifest.declarations?.consumes?.slots ?? [],
    );
  const instance = new SlotInstanceService(registry, new CommandRegistry(available, () => []));
  const moduleSource = vi.fn(async () => "export default function Settings() {}");
  const source = {
    key: "window-workspace",
    owner: manifests[0]!.id,
    context: { sessionId: "", runId: "", signal: new AbortController().signal },
    request: { id: workspace, sessionId: "", locale: "en" },
  };
  const context = { locale: "en", ...(projectId ? { projectId } : {}), sessionId };
  const root = await instance.call(source, {
    operation: "mount", slot: workspace, context: { locale: "en" },
  }, moduleSource) as MountedSlot;
  const conversation = root.snapshot.contributions.find((item) => item.owner === manifests[1]!.id)!;
  const inConversation = (request: PluginSlotRequest) => instance.call(source, {
    operation: "nested", mount: root.id, handle: conversation.handle, request,
  }, moduleSource);

  await expect(inConversation({ operation: "mount", slot: providerSections, context }))
    .rejects.toThrow("Slot unavailable");
  const settings = await inConversation({
    operation: "mount", slot: toolSettingsPage.slot, context,
  }) as MountedSlot;
  const settingsPage = settings.snapshot.contributions.find((item) => item.id === toolSettingsPage.contributionId)!;
  const inSettings = (request: PluginSlotRequest) => inConversation({
    operation: "nested", mount: settings.id, handle: settingsPage.handle, request,
  });
  const sections = await inSettings({
    operation: "mount", slot: providerSections, context,
  }) as MountedSlot;
  expect(sections.snapshot.context).toEqual(context);
  const connector = sections.snapshot.contributions.find((item) => item.owner === manifests[3]!.id)!;
  await inSettings({ operation: "module", mount: sections.id, handle: connector.handle });
  expect(moduleSource).toHaveBeenCalledWith(manifests[3]!.id, "settings");
});
