import { afterEach, expect, it, vi } from "vitest";
import { conversationDisclosure } from "../ui/features/chat/conversation-disclosure";

afterEach(() => vi.unstubAllGlobals());

it("restores explicit open and closed choices without sharing them across scopes or levels", async () => {
  const entries = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => entries.get(key),
      setItem: (key: string, value: string) => entries.set(key, value),
    },
  });
  const scope = JSON.stringify(["reader", "chat-a"]);
  const choices = conversationDisclosure(scope)!;
  choices.set("turn", "same-id", true);
  choices.set("group", "same-id", false);
  choices.set("tool", "call-1", true);
  expect(conversationDisclosure(JSON.stringify(["reader", "chat-b"]))?.get("tool", "call-1")).toBeUndefined();
  expect(conversationDisclosure(JSON.stringify(["other-reader", "chat-a"]))?.get("turn", "same-id")).toBeUndefined();

  vi.resetModules();
  const reopened = (await import("../ui/features/chat/conversation-disclosure")).conversationDisclosure(scope);
  expect(reopened?.get("turn", "same-id")).toBe(true);
  expect(reopened?.get("group", "same-id")).toBe(false);
  expect(reopened?.get("tool", "call-1")).toBe(true);
  expect(reopened?.get("tool", "untouched")).toBeUndefined();
});

it("keeps manual state available in the window when storage is blocked", () => {
  vi.stubGlobal("window", {
    get localStorage() { throw Error("Unavailable"); },
  });
  conversationDisclosure("in-memory")?.set("tool", "call-2", false);
  expect(conversationDisclosure("in-memory")?.get("tool", "call-2")).toBe(false);
});
