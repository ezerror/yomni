import { describe, expect, it, vi } from "vitest";
import type { ToolContext, StartRunInput } from "@anypal/contracts";
import { prepareConversationExecution } from "../src/conversation-execution";
const context: ToolContext = {
  projectId: "project",
  sessionId: "",
  runId: "",
  signal: new AbortController().signal,
};
const selection = {
  profileId: "api",
  model: "model",
  reasoningEffort: "medium" as const,
};
describe("conversation execution policy snapshots", () => {
  it("freezes model, tool policy and members and reuses the snapshot on follow-ups", async () => {
    const role = {
      id: "lead",
      name: "Lead",
      prompt: "coordinate",
      tools: "inherit" as const,
    };
    const member = {
      id: "review",
      name: "Review",
      prompt: "read",
      icon: "code" as const,
    };
    const resolve = vi.fn(async () => ({
      owner: "any.provider",
      definition: {
        id: "team",
        name: "Team",
        icon: "users" as const,
        kind: "team" as const,
        revision: "1",
        role,
        members: [member],
      },
    }));
    const resolveExecution = vi.fn(
      async (definition, _fallback, _context, _workflow, _primary) => ({
        prompt: definition.prompt,
        toolIds: ["read"],
        selection: { ...selection },
        limits: { maxSteps: 30 },
      }),
    );
    const input = {
      projectId: "project",
      sessionId: "session",
      content: "work",
      selection,
      executor: { source: "any.provider.source", id: "team" },
    } as StartRunInput;
    const binding = await prepareConversationExecution(
      input,
      undefined,
      resolve,
      { resolveExecution } as never,
      context,
    );
    expect(binding?.icon).toBe("users");
    expect(binding?.members[0]?.icon).toBe("code");
    member.prompt = "changed";
    expect(binding?.members[0]?.prompt).toBe("read");
    expect(resolveExecution.mock.calls[0]?.[4]).toBe(true);
    expect(
      await prepareConversationExecution(
        input,
        binding,
        resolve,
        { resolveExecution } as never,
        context,
      ),
    ).toBe(binding);
    expect(resolve).toHaveBeenCalledOnce();
    await expect(
      prepareConversationExecution(
        { ...input, executor: { source: "other", id: "team" } },
        binding,
        resolve,
        { resolveExecution } as never,
        context,
      ),
    ).rejects.toThrow("新建会话");
  });

  it("uses the conversation model for an opt-in provider and validates follow-up changes without replacing its saved tool policy", async () => {
    const saved = { ...selection, model: "provider-default" };
    const resolve = vi.fn(async () => ({
      owner: "any.provider",
      definition: {
        id: "selectable",
        name: "Selectable",
        kind: "agent" as const,
        revision: "1",
        modelPolicy: "conversation" as const,
        role: {
          id: "role",
          name: "Role",
          prompt: "Read",
          tools: ["read"],
          selection: saved,
        },
      },
    }));
    const resolveExecution = vi.fn(async (role) => ({
      prompt: role.prompt,
      toolIds: ["read"],
      selection: role.selection,
      limits: { maxSteps: 12 },
    }));
    const input = {
      projectId: "project",
      sessionId: "session",
      content: "Work",
      selection,
      executor: { source: "any.provider.source", id: "selectable" },
    } as StartRunInput;
    const binding = await prepareConversationExecution(
      input,
      undefined,
      resolve,
      { resolveExecution },
      context,
    );
    expect(binding?.modelPolicy).toBe("conversation");
    expect(binding?.execution.selection).toEqual(selection);
    expect((await resolve()).definition.role.selection).toEqual(saved);
    resolve.mockClear();
    const next = {
      ...selection,
      model: "other-model",
      reasoningEffort: "high" as const,
    };
    const updated = await prepareConversationExecution(
      { ...input, selection: next },
      binding,
      resolve,
      { resolveExecution },
      context,
    );
    expect(resolve).not.toHaveBeenCalled();
    expect(updated?.execution).toEqual({
      ...binding!.execution,
      selection: next,
    });
    expect(binding?.execution.selection).toEqual(selection);
    resolveExecution.mockRejectedValueOnce(new Error("Unavailable model"));
    await expect(
      prepareConversationExecution(
        { ...input, selection: next },
        binding,
        resolve,
        { resolveExecution },
        context,
      ),
    ).rejects.toThrow("Unavailable model");
  });

  it.each(["example.alpha", "other.beta"])(
    "refreshes latest policy from %s without changing its in-flight snapshot",
    async (owner) => {
      let revision = "one";
      const resolve = vi.fn(async () => ({
        owner,
        definition: {
          id: "role",
          name: "Role",
          kind: "team" as const,
          revision,
          policyMode: "latest" as const,
          modelPolicy: "conversation" as const,
          role: {
            id: "primary",
            name: "Primary",
            prompt: revision,
            tools: [`tool-${revision}`],
          },
          members: [
            {
              id: "member",
              name: "Member",
              prompt: `member-${revision}`,
              tools: [`member-${revision}`],
            },
          ],
        },
      }));
      const resolveExecution = vi.fn(async (role, fallback) => ({
        prompt: role.prompt,
        toolIds: role.tools,
        selection: role.selection ?? fallback,
        limits: {},
      }));
      const input = {
        projectId: "project",
        sessionId: "session",
        content: "Work",
        selection,
        executor: { source: `${owner}.source`, id: "role" },
      } as StartRunInput;
      const first = await prepareConversationExecution(
        input,
        undefined,
        resolve,
        { resolveExecution },
        context,
      );
      revision = "two";
      const changedModel = { ...selection, model: "next-model" };
      const next = await prepareConversationExecution(
        { ...input, selection: changedModel },
        first,
        resolve,
        { resolveExecution },
        context,
      );
      expect(next).toMatchObject({
        revision: "two",
        policyMode: "latest",
        execution: {
          prompt: "two",
          toolIds: ["tool-two"],
          selection: changedModel,
        },
        members: [{ prompt: "member-two", tools: ["member-two"] }],
      });
      expect(first).toMatchObject({
        revision: "one",
        execution: { prompt: "one", toolIds: ["tool-one"], selection },
        members: [{ prompt: "member-one", tools: ["member-one"] }],
      });
      const { policyMode: _legacyMode, ...legacy } = first!;
      const adopted = await prepareConversationExecution(
        input,
        legacy,
        resolve,
        { resolveExecution },
        context,
      );
      expect(adopted).toMatchObject({ policyMode: "latest", revision: "two" });
      resolve.mockResolvedValueOnce({
        owner: "replacement",
        definition: (await resolve()).definition,
      });
      await expect(
        prepareConversationExecution(
          input,
          first,
          resolve,
          { resolveExecution },
          context,
        ),
      ).rejects.toThrow("ownership changed");
    },
  );
});
