import { describe, expect, it } from "vitest";
import {
  AssistantNavigation,
  assistantConversationReady,
  assistantNavigationPending,
} from "../ui/assistant-navigation";

const first = { projectId: "independent", sessionId: "assistant-a-chat" };
const second = { projectId: "independent", sessionId: "assistant-b-chat" };
const executor = { source: "provider.source", id: "assistant-b" };

describe("assistant navigation", () => {
  it("lets a new contact click revoke the previous source's late ownership and context", () => {
    const navigation = new AssistantNavigation(first);
    const oldRoute = { id: 10, ...second };
    navigation.observe({ ...first, navigation: oldRoute });
    const third = { projectId: "independent", sessionId: "assistant-c-chat" };
    const attempt = navigation.begin(undefined, "assistant-c");
    const revision = navigation.version;
    const lateRoute = { ...oldRoute, contextKey: "assistant-b" };
    navigation.observe({
      ...first,
      context: { key: "assistant-c" },
      navigation: lateRoute,
    });
    expect(navigation.acceptsRoute(lateRoute.id)).toBe(false);
    expect(navigation.pending).toBe(false);
    expect(navigation.version).toBe(revision);
    expect(navigation.setTarget(attempt, third)).toBe(true);
    const ownRoute = { id: 11, ...third, contextKey: "assistant-c" };
    expect(
      navigation.observe({
        ...first,
        context: { key: "assistant-c" },
        navigation: ownRoute,
      }),
    ).toBe("internal");
    expect(navigation.acceptsRoute(ownRoute.id)).toBe(true);
    navigation.observe({
      ...third,
      context: { key: "assistant-c" },
      navigation: ownRoute,
    });
    expect(navigation.finish(attempt)).toBe(true);
    const next = navigation.begin(undefined, "assistant-a");
    navigation.observe({ ...third, navigation: { ...lateRoute, id: 12 } });
    expect(navigation.setTarget(next, first)).toBe(false);
    expect(navigation.acceptsRoute(12)).toBe(true);
  });
  it("supersedes an old contact lookup as soon as a source request arrives before ownership resolves", () => {
    const navigation = new AssistantNavigation(first);
    const old = navigation.begin(undefined, "assistant-a");
    const request = { id: 1, ...second };
    expect(navigation.observe({ ...first, navigation: request })).toBe(
      "external",
    );
    const revision = navigation.version;
    expect(navigation.setTarget(old, first)).toBe(false);
    expect(navigation.pending).toBe(true);
    const resolved = { ...request, contextKey: "assistant-b" };
    navigation.observe({
      ...first,
      navigation: resolved,
      context: { key: "assistant-a" },
    });
    navigation.observe({
      projectId: first.projectId,
      context: { key: "assistant-b" },
      navigation: resolved,
    });
    expect(navigation.version).toBe(revision);
    expect(navigation.pending).toBe(true);
    navigation.observe({
      ...second,
      context: { key: "assistant-b", executor },
      navigation: resolved,
    });
    expect(navigation.pending).toBe(false);
    expect(navigation.version).toBe(revision);
  });
  it("keeps an internal contact open through context reset and remembered history until its precise target arrives", () => {
    const navigation = new AssistantNavigation(first);
    const attempt = navigation.begin(undefined, "assistant-b");
    const revision = navigation.version;
    expect(
      navigation.observe({
        projectId: "independent",
        context: { key: "assistant-b" },
      }),
    ).toBe("internal");
    navigation.observe({
      ...second,
      sessionId: "remembered-old-b-chat",
      context: { key: "assistant-b" },
    });
    expect(navigation.setTarget(attempt, second)).toBe(true);
    const route = { id: 2, ...second, contextKey: "assistant-b" };
    navigation.observe({
      ...first,
      context: { key: "assistant-b" },
      navigation: route,
    });
    expect(navigation.version).toBe(revision);
    expect(navigation.isCurrent(attempt)).toBe(true);
    navigation.observe({
      ...second,
      context: { key: "assistant-b" },
      navigation: route,
    });
    expect(navigation.finish(attempt)).toBe(true);
  });
  it("supersedes an internal open with a newer source request even while context switches", () => {
    const navigation = new AssistantNavigation(first);
    const attempt = navigation.begin(undefined, "assistant-b");
    navigation.observe({
      projectId: "independent",
      context: { key: "assistant-b" },
    });
    navigation.observe({
      ...first,
      context: { key: "assistant-b" },
      navigation: { id: 3, projectId: "project", sessionId: "external-chat" },
    });
    expect(navigation.setTarget(attempt, second)).toBe(false);
    expect(navigation.finish(attempt)).toBe(false);
  });
  it("rejects a contact open that resolves after an external conversation selection", async () => {
    const navigation = new AssistantNavigation(first);
    const attempt = navigation.begin();
    const inspected = navigation.version;
    let opened!: () => void;
    const response = new Promise<void>((resolve) => {
      opened = resolve;
    });
    const lateOpen = response.then(() => navigation.setTarget(attempt, first));
    expect(navigation.observe(second)).toBe("external");
    opened();
    expect(navigation.version).not.toBe(inspected);
    expect(await lateOpen).toBe(false);
    expect(navigation.finish(attempt)).toBe(false);
  });

  it("permits its own target selection without invalidating the ownership lookup", () => {
    const navigation = new AssistantNavigation(first);
    const attempt = navigation.begin();
    expect(navigation.setTarget(attempt, second)).toBe(true);
    const inspected = navigation.version;
    expect(navigation.observe(second)).toBe("internal");
    expect(navigation.version).toBe(inspected);
    expect(navigation.isCurrent(attempt)).toBe(true);
    expect(navigation.finish(attempt)).toBe(true);
  });

  it("keeps only the newest contact open and invalidates an older ownership lookup", () => {
    const navigation = new AssistantNavigation(first);
    const inspected = navigation.version;
    const outdated = navigation.begin();
    const latest = navigation.begin();
    expect(navigation.version).not.toBe(inspected);
    expect(navigation.setTarget(outdated, second)).toBe(false);
    expect(navigation.setTarget(latest, second)).toBe(true);
  });

  it("treats project changes and opening another conversation after arrival as new navigation", () => {
    const navigation = new AssistantNavigation(first);
    const attempt = navigation.begin(second);
    navigation.observe(second);
    navigation.observe({ ...second, projectId: "ordinary-project" });
    expect(navigation.isCurrent(attempt)).toBe(false);
    expect(navigation.finish(attempt)).toBe(false);
  });

  it("revokes pending navigation when the mode is unmounted", () => {
    const navigation = new AssistantNavigation(first);
    const attempt = navigation.begin();
    navigation.cancel();
    expect(navigation.setTarget(attempt, second)).toBe(false);
  });
});

describe("assistant conversation readiness", () => {
  const snapshot = {
    ...second,
    context: { key: executor.id, executor },
  };
  const ownership = {
    location: second,
    identity: { id: executor.id, kind: "chat" as const },
  };

  it("enables the verified conversation after its actual owner becomes the active executor", () => {
    expect(assistantConversationReady(snapshot, ownership, executor)).toBe(
      true,
    );
  });
  it("requires the original assistant namespace and exact routed target before enabling the composer", () => {
    const route = { id: 4, ...second, contextKey: executor.id };
    expect(
      assistantConversationReady(
        { ...snapshot, navigation: route },
        ownership,
        executor,
      ),
    ).toBe(true);
    expect(
      assistantNavigationPending({
        ...snapshot,
        navigation: { ...route, contextKey: undefined },
      }),
    ).toBe(true);
    expect(
      assistantConversationReady(
        { ...snapshot, navigation: { ...route, sessionId: "another-b-chat" } },
        ownership,
        executor,
      ),
    ).toBe(false);
    expect(
      assistantConversationReady(
        { ...snapshot, context: { ...snapshot.context, key: "conversations" } },
        ownership,
        executor,
      ),
    ).toBe(false);
  });

  it("blocks old ownership, a previous assistant executor and unowned project conversations", () => {
    expect(assistantConversationReady(snapshot, undefined, executor)).toBe(
      false,
    );
    expect(assistantConversationReady(snapshot, ownership, undefined)).toBe(
      false,
    );
    expect(
      assistantConversationReady(
        snapshot,
        { ...ownership, location: first },
        executor,
      ),
    ).toBe(false);
    expect(
      assistantConversationReady(
        {
          ...snapshot,
          context: {
            ...snapshot.context,
            executor: { ...executor, id: "assistant-a" },
          },
        },
        ownership,
        executor,
      ),
    ).toBe(false);
    expect(
      assistantConversationReady(
        snapshot,
        { ...ownership, identity: null },
        executor,
      ),
    ).toBe(false);
    expect(
      assistantConversationReady(
        snapshot,
        { ...ownership, identity: { ...ownership.identity, kind: "task" } },
        executor,
      ),
    ).toBe(false);
    expect(
      assistantConversationReady(
        { ...snapshot, projectId: "ordinary-project" },
        ownership,
        executor,
      ),
    ).toBe(false);
  });
});
