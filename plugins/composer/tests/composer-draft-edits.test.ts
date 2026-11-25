import { expect, it, vi } from "vitest";
import type {
  ApplicationPlatform,
  PlatformWindowDelivery,
} from "@yomni/contracts/platform-window";
import {
  COMPOSER_DRAFT_EDIT_TOPIC,
  type ScopedComposerDraftEdit,
} from "@yomni/contracts/composer-drafts";
import { composerDraftKey, reopened } from "./draft-fixture";
import { mountComposerDraftEdits } from "../ui/app/composer-draft-edits";

it("appends in the source conversation and auto-submits only an initially empty draft", async () => {
  const controller = reopened();
  const projectId = "draft-edits-project";
  const sessionId = "draft-edits-session";
  const key = composerDraftKey(projectId, sessionId);
  const unrelated = composerDraftKey(projectId, "other-session");
  controller.updateComposerDraft(unrelated, { input: "Unrelated draft" });
  const send = vi.fn(async () => {
    expect(controller.readComposerDraft(key).input).toBe(
      "New design\n\nSuggested style",
    );
  });
  const stopSubmit = controller.registerComposerSubmit(
    projectId,
    sessionId,
    send,
  );
  let listener: (delivery: PlatformWindowDelivery) => void = () => {};
  const respondDelivery = vi.fn(async () => {});
  const platform = {
    window: {
      onDelivery(callback: typeof listener) {
        listener = callback;
        return () => {};
      },
      respondDelivery,
    },
  } as unknown as ApplicationPlatform;
  const stop = mountComposerDraftEdits(controller, platform);
  const deliver = (id: string, payload: ScopedComposerDraftEdit) =>
    listener({
      id,
      topic: COMPOSER_DRAFT_EDIT_TOPIC,
      source: "yomni.composer",
      payload,
    });

  try {
    deliver("first", {
      projectId,
      sessionId,
      text: "New design",
      textWhenEmpty: "New design\n\nSuggested style",
      submitIfEmpty: true,
    });
    await vi.waitFor(() =>
      expect(respondDelivery).toHaveBeenCalledWith("first", {
        status: "submitted",
      }),
    );
    expect(send).toHaveBeenCalledTimes(1);

    deliver("second", {
      projectId,
      sessionId,
      text: "More details",
      textWhenEmpty: "Other style",
      submitIfEmpty: true,
    });
    await vi.waitFor(() =>
      expect(respondDelivery).toHaveBeenCalledWith("second", {
        status: "staged",
      }),
    );
    expect(send).toHaveBeenCalledTimes(1);
    expect(controller.readComposerDraft(key).input).toBe(
      "New design\n\nSuggested style\n\nMore details",
    );
    expect(controller.readComposerDraft(unrelated).input).toBe(
      "Unrelated draft",
    );

    const reference = {
      providerId: "fixture.provider",
      resourceId: "selection",
      title: "Selected area",
    };
    deliver("ref", { projectId, sessionId, reference });
    await vi.waitFor(() =>
      expect(respondDelivery).toHaveBeenCalledWith("ref", { status: "staged" }),
    );
    deliver("retry", { projectId, sessionId, reference });
    await vi.waitFor(() =>
      expect(respondDelivery).toHaveBeenCalledWith("retry", {
        status: "staged",
      }),
    );
    expect(controller.readComposerDraft(key).references).toEqual([reference]);
  } finally {
    stop();
    stopSubmit();
  }
});
