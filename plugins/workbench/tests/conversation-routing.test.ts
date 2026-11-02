import { afterEach, describe, expect, it, vi } from "vitest";
import type { Conversation, PluginUiDescriptor } from "@anypal/contracts";
import type { WorkspaceModeEntry } from "../src/frontend/app/workspace-modes";
import {
  ConversationNavigation,
  resolveConversationRoute,
  isConversationNavigationPending,
  waitForConversationNavigation,
} from "../src/frontend/app/conversation-routing";

const conversation = {
  id: "conversation",
  projectId: "actual-project",
  title: "Chat",
  messages: [],
  createdAt: "2026-10-30",
  updatedAt: "2026-10-30",
} as unknown as Conversation;
const mode = (
  id: string,
  resolver?: () => Promise<unknown>,
  project = false,
): WorkspaceModeEntry => ({
  item: {
    id,
    owner: "example.owner",
    handle: id,
    content: {
      ...(project ? { conversationSource: "project" } : {}),
      ...(resolver ? { resolveConversation: `${id}.resolve` } : {}),
    },
  },
  mount: {
    invoke: vi.fn(resolver ?? (async () => null)),
  } as unknown as WorkspaceModeEntry["mount"],
  title: id,
  order: 0,
  isDefault: false,
});
const project = () => mode("example.projects", undefined, true);
const signal = () => new AbortController().signal;
afterEach(() => vi.restoreAllMocks());

describe("conversation source routing", () => {
  it("opens the one owning mode with its opaque context and host-selected conversation identity", async () => {
    const owner = mode("example.contacts", async () => ({
      contextKey: "contact-b",
    }));
    expect(
      await resolveConversationRoute(
        conversation,
        [project(), owner],
        [],
        signal(),
      ),
    ).toEqual({ modeId: "example.contacts", contextKey: "contact-b" });
    expect(owner.mount.invoke).toHaveBeenCalledWith(owner.item, {
      command: "example.contacts.resolve",
      readOnly: true,
      input: { projectId: "actual-project", sessionId: "conversation" },
    });
  });

  it("uses actual project provenance after null claims and ignores mode defaults", async () => {
    const unrelated = {
      ...mode("example.other", async () => null),
      isDefault: true,
    };
    expect(
      await resolveConversationRoute(
        conversation,
        [unrelated, project()],
        [],
        signal(),
      ),
    ).toEqual({ modeId: "example.projects" });
  });

  it("rejects overlapping modes even from the same owner instead of guessing", async () => {
    await expect(
      resolveConversationRoute(
        conversation,
        [
          project(),
          mode("one", async () => ({})),
          mode("two", async () => ({})),
        ],
        [],
        signal(),
      ),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      resolveConversationRoute(
        conversation,
        [project(), project()],
        [],
        signal(),
      ),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("does not fall back to projects on resolver failure, invalid targets or deadlines", async () => {
    for (const resolver of [
      async () => {
        throw new Error("read failed");
      },
      async () => ({ modeId: "someone.else" }),
    ])
      await expect(
        resolveConversationRoute(
          conversation,
          [project(), mode("owner", resolver)],
          [],
          signal(),
        ),
      ).rejects.toMatchObject({ code: "unavailable" });
    const timeout = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
    const pending = resolveConversationRoute(
      conversation,
      [project(), mode("owner", () => new Promise(() => {}))],
      [],
      signal(),
    );
    timeout.abort(new Error("deadline"));
    await expect(pending).rejects.toMatchObject({ code: "unavailable" });
  });

  it("reuses the owner-bound workbench or explicit panel from scheduled provenance", async () => {
    const source = {
      owner: "workflow.owner",
      taskId: "task",
      workbenchId: "workflow.owner.board",
      projectId: conversation.projectId,
    };
    const workbench = {
      owner: source.owner,
      id: source.workbenchId,
      slot: "pal.ui.workbench",
    } as PluginUiDescriptor;
    expect(
      await resolveConversationRoute(
        { ...conversation, scheduledSource: source },
        [project()],
        [workbench],
        signal(),
      ),
    ).toEqual({
      modeId: "example.projects",
      surface: { descriptor: workbench, resource: "task" },
    });
    const panel = {
      owner: source.owner,
      id: "workflow.owner.panel",
      slot: "pal.ui.panel",
    } as PluginUiDescriptor;
    expect(
      await resolveConversationRoute(
        {
          ...conversation,
          scheduledSource: {
            ...source,
            presentation: {
              label: "Task",
              panel: { id: panel.id, resource: "record" },
            },
          },
        },
        [project()],
        [workbench, panel],
        signal(),
      ),
    ).toEqual({
      modeId: "example.projects",
      surface: { descriptor: panel, resource: "record" },
    });
    await expect(
      resolveConversationRoute(
        { ...conversation, scheduledSource: source },
        [project()],
        [{ ...workbench, owner: "other.owner" }],
        signal(),
      ),
    ).rejects.toMatchObject({ code: "unavailable" });
  });

  it("keeps explicitly native task history readable even when its source UI is unavailable", async () => {
    const resolver = vi.fn(async () => ({}));
    const native = {
      ...conversation,
      scheduledSource: {
        owner: "missing.owner",
        taskId: "task",
        workbenchId: "missing.board",
        projectId: conversation.projectId,
        conversationMode: "native" as const,
      },
    };
    expect(
      await resolveConversationRoute(
        native,
        [project(), mode("unrelated", resolver)],
        [],
        signal(),
      ),
    ).toEqual({ modeId: "example.projects" });
    expect(resolver).not.toHaveBeenCalled();
  });

  it("discards a superseded resolution even if its plugin finishes later", async () => {
    const navigation = new ConversationNavigation();
    const first = navigation.begin();
    let finish!: (value: unknown) => void;
    const pending = resolveConversationRoute(
      conversation,
      [
        project(),
        mode(
          "owner",
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        ),
      ],
      [],
      first.signal,
    );
    navigation.begin();
    finish({ contextKey: "late" });
    await expect(pending).rejects.toThrow("superseded");
  });
});

describe("conversation navigation project selection", () => {
  it("unblocks the native composer when a pending navigation is cancelled by a manual workspace switch", () => {
    const navigation = new ConversationNavigation();
    const pending = {
      ...navigation.begin(),
      key: 1,
      target: { type: "conversation" },
    };
    expect(isConversationNavigationPending(pending, undefined)).toBe(true);
    navigation.cancel();
    expect(isConversationNavigationPending(pending, undefined)).toBe(false);
  });

  it("settles an unfinished conversation open immediately when New cancels its navigation", async () => {
    const navigation = new ConversationNavigation();
    const request = navigation.begin();
    const applied = waitForConversationNavigation(
      new Promise<boolean>(() => {}),
      request.signal,
    );
    navigation.cancel();
    await expect(applied).rejects.toThrow("navigation cancelled");
    expect(
      isConversationNavigationPending(
        {
          key: request.id,
          target: { type: "conversation" },
          signal: request.signal,
        },
        undefined,
      ),
    ).toBe(false);
  });

  it("bounds a mode context handshake without treating a deadline as an ownership miss", async () => {
    const deadline = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    const pending = waitForConversationNavigation(
      new Promise(() => {}),
      signal(),
    );
    deadline.abort(new Error("context handshake deadline"));
    await expect(pending).rejects.toThrow("context handshake deadline");
  });
  it("serializes project changes so the newest request wins after an older slow change", async () => {
    const navigation = new ConversationNavigation();
    const first = navigation.begin();
    let release!: () => void;
    let selected = "initial";
    const old = navigation.selectProject(first.signal, async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      selected = "old";
    });
    await Promise.resolve();
    await Promise.resolve();
    const latest = navigation.begin();
    const fresh = navigation.selectProject(latest.signal, async () => {
      selected = "new";
    });
    release();
    await old;
    await fresh;
    expect(first.signal.aborted).toBe(true);
    expect(selected).toBe("new");
  });
});
