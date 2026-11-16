import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { PluginContext } from "@yomni/contracts";
import { parsePluginManifest } from "@yomni/plugin-host";
import {
  ConversationWorkspaceClient,
  WORKSPACE_BINDING_CONTRACT,
} from "@yomni/plugin-sdk/workspace-bindings";
import {
  WorkspaceResourceClient,
  WORKSPACE_RESOURCES_CONTRACT,
} from "@yomni/plugin-sdk/workspace-resources";
import { builtSource } from "../../../../tools/test-fixtures/run-owner";
import { conversationOwner } from "./conversation-owner";

/** Native adapters consume the same canonical context as ordinary plugins. */
export async function nativeWorkspaceFixture() {
  let host!: PluginContext;
  const owner = await conversationOwner({
    sources: [
      await builtSource("workspaces"),
      await builtSource("conversation-workspaces"),
      {
        manifest: parsePluginManifest({
          id: "example.native-workspace",
          name: "Native workspace consumer",
          version: "1",
          apiVersion: 1,
          main: "embedded",
          declarations: {},
          permissions: [
            "yomni.app-workspaces.read",
            "yomni.app-workspaces.write",
            "yomni.workspace-resources.manage",
          ],
          consumes: {
            bindings: { ...WORKSPACE_BINDING_CONTRACT, autoBind: true },
            resources: { ...WORKSPACE_RESOURCES_CONTRACT, autoBind: true },
          },
        }),
        load: async () => ({
          activate: async (context) => {
            host = context;
          },
        }),
      },
    ],
  });
  const contexts = new ConversationWorkspaceClient(host.services!.bindings!);
  const resources = new WorkspaceResourceClient(host.services!.resources!);
  return {
    owner,
    contexts,
    create: (projectId?: string) => owner.domainClient.create(projectId),
    async withWorkspace(projectId?: string) {
      const path = join(owner.root, crypto.randomUUID());
      await mkdir(path);
      const resource = await resources.register({ path });
      const conversation = await owner.domainClient.create(projectId);
      await contexts.bind(projectId, conversation.id, {
        resourceId: resource.id,
        path,
      });
      return { conversation, path };
    },
  };
}
