import { expect, it, vi } from "vitest";
import type { ToolContext } from "@yomni/plugin-sdk/agent";
import { BrowserTakeovers } from "../src/takeover";

function fixture() {
  const abort = new AbortController();
  const context = {
    projectId: "fixture",
    sessionId: "session",
    runId: "run",
    signal: abort.signal,
  } as ToolContext;
  const page = {
    instanceId: "original",
    url: "https://example.test/account",
    title: "Local account",
    active: true,
    loading: false,
  };
  const tabs = [page];
  let gate: string | null = "authentication";
  const execute = vi.fn(async (cmd: { type: string }) => {
    if (cmd.type === "list") return tabs;
    if (cmd.type === "evaluate") return gate;
    if (cmd.type === "focus") return page;
    throw Error(cmd.type);
  });
  const takeovers = new BrowserTakeovers({
    signal: abort.signal,
    webPages: { execute },
  } as unknown as ConstructorParameters<typeof BrowserTakeovers>[0]);
  const card = () => takeovers.view(context);
  const respond = (action: string) =>
    takeovers.respond(context, card()?.id, action);
  return {
    takeovers,
    context,
    abort,
    card,
    respond,
    page,
    tabs,
    execute,
    change: (next: string | null) => (gate = next),
  };
}

it("keeps a manual request bound to its tab and ignores stale or unrelated completions", async () => {
  const f = fixture();
  f.change(null);
  const read = vi.fn(async () => ({ text: "ready" }));
  const run = f.takeovers.run(
    "browser_get_tab_content",
    { takeover: "user_requested" },
    f.context,
    read,
  );
  await vi.waitFor(() => expect(f.card()?.reason).toBe("user_requested"));
  const id = f.card()!.id;
  f.takeovers.respond({ ...f.context, sessionId: "elsewhere" }, id, "complete");
  f.takeovers.respond(f.context, "old", "complete");
  const other = vi.fn();
  await expect(
    f.takeovers.run("browser_click", {}, f.context, other),
  ).resolves.toMatchObject({ completed: false });
  expect(other).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  f.tabs.unshift({ ...f.page, instanceId: "other" });
  f.respond("complete");
  await expect(run).resolves.toMatchObject({
    takeover: "returned",
    text: "ready",
  });
  expect(read).toHaveBeenCalledWith("original");
  expect(f.card()).toBeUndefined();
});

it("handles login followed by verification without replaying a blocked write", async () => {
  const f = fixture();
  const write = vi.fn();
  const run = f.takeovers.run("browser_type", {}, f.context, write);
  await vi.waitFor(() => expect(f.card()?.reason).toBe("authentication"));
  f.change("verification");
  f.respond("complete");
  await vi.waitFor(() => expect(f.card()?.reason).toBe("verification"));
  f.change(null);
  f.respond("complete");
  await expect(run).resolves.toMatchObject({
    operationPerformed: false,
    takeover: "returned",
  });
  expect(write).not.toHaveBeenCalled();
});

it.each(["skip", "close", "abort"])(
  "cleans up on %s without assuming success",
  async (mode) => {
    const f = fixture();
    const run = f.takeovers.run(
      "browser_create",
      {},
      f.context,
      async () => f.page,
    );
    await vi.waitFor(() => expect(f.card()).toBeDefined());
    if (mode === "abort") {
      f.abort.abort();
      await expect(run).rejects.toThrow();
    } else {
      if (mode === "close") f.tabs.length = 0;
      f.respond(mode === "skip" ? "skip" : "complete");
      await expect(run).resolves.toMatchObject({
        completed: false,
        takeover: mode === "close" ? "closed" : "skipped",
      });
    }
    expect(f.card()).toBeUndefined();
  },
);

it("discards queued actions after a handoff and strips redirect parameters", async () => {
  const f = fixture();
  const navigation = f.takeovers.run(
    "browser_navigate",
    {},
    f.context,
    async () => f.page,
  );
  const click = vi.fn();
  const queued = f.takeovers.run("browser_click", {}, f.context, click);
  await vi.waitFor(() => expect(f.card()).toBeDefined());
  f.change(null);
  f.page.url = "https://example.test/home?code=fixture#redirect";
  f.respond("complete");
  await expect(navigation).resolves.toMatchObject({
    url: "https://example.test/home",
    takeover: "returned",
  });
  await expect(queued).resolves.toMatchObject({ completed: false });
  expect(click).not.toHaveBeenCalled();
  await expect(
    f.takeovers.run("browser_get_tab_content", {}, f.context, async () => ({
      text: "next",
    })),
  ).resolves.toEqual({ text: "next" });
});
