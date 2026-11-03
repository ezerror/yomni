import { it, expect } from "vitest";
import type { ChatMessage } from "@anypal/contracts";
import { messagePluginAttachments } from "../ui/content/plugin-message-attachments";
const attachment = { owner: "fixture.plugin", id: "fixture.plugin.view", resource: "opaque-reference" };

it("reads old routes without copying review presentation or rewriting history", () => {
  const old = {
    changes: [
      {
        owner: attachment.owner,
        panelId: attachment.id,
        resource: attachment.resource,
      },
    ],
  } as unknown as ChatMessage;
  expect(messagePluginAttachments(old)).toEqual([attachment]);
  expect(messagePluginAttachments({ ...old, uiAttachments: [] })).toEqual([]);
  expect(old).not.toHaveProperty("uiAttachments");
});
