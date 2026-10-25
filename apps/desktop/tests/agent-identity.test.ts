import { describe, expect, it } from "vitest";
import type { Conversation } from "@anypal/contracts";
import { conversationAgentIdentity } from "../src/renderer/src/features/chat/agent-identity";
import { delegationResultId } from "../src/renderer/src/features/chat/delegation-result";

describe("agent transcript presentation", () => {
  it("recognizes public and legacy delegation snapshots without depending on plugin IDs", () => {
    expect(delegationResultId({ id: "child", status: "running" })).toBe(
      "child",
    );
    expect(delegationResultId({ child: { id: "legacy" } })).toBe("legacy");
    for (const value of [
      null,
      [],
      "child",
      { id: 2 },
      { child: {} },
      { id: "" },
    ])
      expect(delegationResultId(value)).toBeUndefined();
  });
  it("uses saved identities and supplies icons for legacy conversations", () => {
    expect(conversationAgentIdentity(null, true)).toBeUndefined();
    expect(
      conversationAgentIdentity(
        { executionBinding: { name: "Team", kind: "team" } } as Conversation,
        true,
      ),
    ).toMatchObject({ name: "Team", icon: "users", role: "协调者" });
    expect(
      conversationAgentIdentity(
        {
          executionBinding: { name: "Research", kind: "agent", icon: "book" },
        } as Conversation,
        false,
      ),
    ).toMatchObject({ name: "Research", icon: "book" });
    expect(
      conversationAgentIdentity(
        {
          delegationSource: { agentName: "Reviewer", agentIcon: "code" },
        } as Conversation,
        false,
      ),
    ).toMatchObject({ name: "Reviewer", icon: "code", role: "Subagent" });
  });
});
