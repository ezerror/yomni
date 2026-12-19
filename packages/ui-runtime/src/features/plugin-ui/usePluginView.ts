import { domainUiRequest } from "../../scope";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { diagnosticError, type DiagnosticEvent, type PluginUiDescriptor, type PluginUiRequest, type PluginUiView } from "@yomni/contracts";
import { usePluginUi } from "./PluginUiProvider";
import { usePagePreparation, usePageVisibility } from "../../page-transition";

function cancelled(cause: unknown): boolean {
  return (
    cause !== null &&
    typeof cause === "object" &&
    (("code" in cause && cause.code === "CANCELLED") ||
      ("name" in cause && cause.name === "AbortError"))
  );
}

// A mounted control can outlive the conversation it was bound to. Keep a
// provider's own missing file or unavailable service visible to the user.
function missingConversation(cause: unknown) {
  return cause !== null && typeof cause === "object" &&
    "code" in cause && cause.code === "NOT_FOUND" &&
    "source" in cause && cause.source === "conversation-workspace" &&
    "retryable" in cause && cause.retryable === false;
}

function viewError(cause: unknown, fallback: string) {
  if (cause && typeof cause === "object" &&
      "name" in cause && cause.name === "RemoteHostError" &&
      "source" in cause && cause.source !== "plugin-service" &&
      "message" in cause && typeof cause.message === "string" &&
      cause.message.trim() && !/RemoteHostError|invoking remote method|\n\s+at\s/.test(cause.message))
    return cause.message;
  return fallback;
}

export function usePluginView(
  id: string,
  tool?: PluginUiRequest["tool"],
  toolCallId?: string,
  resource?: string,
  sessionOverride?: string,
  projectScopeOverride = false,
  enabled = true,
  projectOverride?: string,
  mounted?: PluginUiDescriptor,
  onRead?: (id: string, result: Promise<PluginUiView>) => void,
) {
  const {
    projectId: currentProjectId,
    resolveProjectId,
    sessionId: currentSessionId,
    revisions,
    descriptors,
  } = usePluginUi({ select: "view", mounted: mounted?.id === id });
  const projectId = projectOverride ?? currentProjectId;
  const sessionId = sessionOverride ?? currentSessionId;
  // An outlet already has its scoped binding. Start the read while the
  // broader catalog is loading. The host still authorizes each request.
  const descriptor = mounted?.id === id ? mounted : descriptors.find((item) => item.id === id);
  const owner = descriptor?.owner ?? "";
  const projectComposer =
    projectScopeOverride ||
    (!sessionId && !!descriptor?.audioInput) ||
    descriptor?.scope === "project";
  const { diagnostics } = useApplicationServices();
  const platform = useApplicationPlatform();
  const { i18n, t } = useTranslation("core");
  // Scope data on render as well as on completion. Cleanup runs after the
  // first draw of a new conversation, when old controls must already be gone.
  const target = JSON.stringify([id, owner, projectId, sessionId, projectComposer, resource, toolCallId]);
  const [loaded, setLoaded] = useState<{ target: string; view: PluginUiView } | null>(null);
  const [failure, setFailure] = useState<{ target: string; error: string } | null>(null);
  const [acting, setActing] = useState<string | undefined>(undefined);
  const view = loaded?.target === target ? loaded.view : null;
  const error = failure?.target === target ? failure.error : "";
  const busy = acting === target;
  const setView = (value: PluginUiView | null) => setLoaded(value ? { target, view: value } : null);
  const lastReadFailure = useRef<string | undefined>(undefined);
  function fail(phase: "read" | "act" | "command", cause: unknown) {
    setFailure({
      target,
      error: viewError(cause, t("plugins.viewFailed", "Could not load this control. Reopen the view and try again.")),
    });
    const ipc = cause && typeof cause === "object" && "message" in cause &&
      typeof cause.message === "string" && /Error invoking remote method/i.test(cause.message);
    const event: DiagnosticEvent = {
      operation: `plugin.view.${descriptor?.audioInput ? "audio." : ""}${phase}${ipc ? ".ipc" : ""}`,
      level: phase === "read" ? "warn" : "error",
      ...diagnosticError(cause),
    };
    if (phase === "read") {
      // Revisions may repeatedly reload the same failed control. A new failure,
      // an explicit retry or an intervening success starts another incident.
      const signature = JSON.stringify([target, retryVersion, event]);
      if (lastReadFailure.current === signature) return;
      lastReadFailure.current = signature;
      console.warn("Plugin panel request failed", event);
    }
    void diagnostics?.record(event, sessionId).catch(() => {});
  }
  const presented = usePageVisibility();
  const [liveTick, setLiveTick] = useState(0);
  const lastLiveRead = useRef(0);
  const [retryVersion, setRetryVersion] = useState(0);
  const retry = () => setRetryVersion((value) => value + 1);
  const generation = useRef(0);
  const busyRef = useRef<{ target: string } | null>(null);
  function beginAction() {
    if (busyRef.current?.target === target) return;
    const action = { target };
    busyRef.current = action;
    setActing(target);
    setFailure(null);
    return () => {
      if (busyRef.current !== action) return;
      busyRef.current = null;
      setActing(undefined);
    };
  }
  const toolKey = JSON.stringify(tool);
  const mountRef = useRef<string | undefined>(undefined);
  const available =
    sessionOverride !== undefined || !!descriptor;
  usePagePreparation(enabled && available && (!!sessionId || projectComposer) && !view && failure?.target !== target);
  useLayoutEffect(() => {
    if (!enabled || !available || (!sessionId && !projectComposer)) return;
    const mountId = crypto.randomUUID();
    mountRef.current = mountId;
    const request: PluginUiRequest = {
      id,
      mountId,
      sessionId,
      ...(projectComposer ? { projectId } : {}),
      locale: i18n.language,
      ...(resource ? { resource } : {}),
      ...(toolCallId ? { toolCallId } : {}),
      ...(toolKey ? { tool: JSON.parse(toolKey) } : {}),
    };
    return () => {
      if (mountRef.current === mountId) {
        mountRef.current = undefined;
        busyRef.current = null;
        setActing(undefined);
      }
      void platform.ui
        .uiUnmount(domainUiRequest(request, resolveProjectId))
        .catch(() => {});
    };
  }, [
    id,
    projectId,
    resolveProjectId,
    projectComposer,
    sessionId,
    resource,
    toolCallId,
    toolKey,
    enabled,
    available,
  ]);
  const refreshVersion =
    tool?.result !== undefined && !view?.live
      ? 0
      : (revisions[owner] ?? 0) + (revisions["*"] ?? 0);
  useEffect(() => {
    // Keep the first read and explicit invalidations live during preparation.
    // Periodic refreshes belong to the presented surface only. Resume an
    // overdue read immediately, without resetting the interval on fast switches.
    if (!view?.live || !presented || !enabled) return;
    const timer = window.setTimeout(() => {
      lastLiveRead.current = Date.now();
      setLiveTick((value) => value + 1);
    }, Math.max(0, 750 - (Date.now() - lastLiveRead.current)));
    return () => window.clearTimeout(timer);
  }, [toolCallId, view?.live, liveTick, presented, enabled]);
  // A new directory array can describe an unrelated plugin's content update.
  // Only changes to this binding or its owner's revision require another read.
  const readable = !!sessionOverride || !!descriptor;
  useLayoutEffect(() => {
    const current = ++generation.current;
    setFailure(null);
    if (
      !enabled ||
      !readable ||
      (!sessionId && !projectComposer)
    ) {
      setView(null);
      return;
    }
    const read = platform.ui.uiRequest(
      domainUiRequest(
        {
          id,
          ...(mountRef.current ? { mountId: mountRef.current } : {}),
          sessionId,
          ...(projectComposer ? { projectId } : {}),
          locale: i18n.language,
          ...(resource ? { resource } : {}),
          ...(toolCallId ? { toolCallId } : {}),
          ...(toolKey ? { tool: JSON.parse(toolKey) } : {}),
        },
        resolveProjectId,
      ),
    );
    onRead?.(id, read);
    void read
      .then((value) => {
        if (generation.current !== current) return;
        lastReadFailure.current = undefined;
        if (value.live) lastLiveRead.current = Date.now();
        setView(value);
      })
      .catch((cause) => {
        if (generation.current === current && !cancelled(cause)) {
          setView(null);
          if (sessionId && missingConversation(cause)) {
            setFailure({ target, error: "" });
            return;
          }
          fail("read", cause);
        }
      });
    return () => {
      generation.current++;
    };
  }, [
    id,
    projectId,
    resolveProjectId,
    projectComposer,
    sessionId,
    i18n.language,
    refreshVersion,
    toolKey,
    toolCallId,
    resource,
    liveTick,
    retryVersion,
    readable,
    owner,
    enabled,
  ]);
  async function act(action: string, value?: string): Promise<boolean> {
    const finish = beginAction();
    if (!finish) return false;
    const current = generation.current;
    try {
      const nextView = await platform.ui.uiRequest(
        domainUiRequest(
          {
            id,
            ...(mountRef.current ? { mountId: mountRef.current } : {}),
            sessionId,
            ...(projectComposer ? { projectId } : {}),
            locale: i18n.language,
            ...(resource ? { resource } : {}),
            ...(toolCallId ? { toolCallId } : {}),
            ...(tool ? { tool } : {}),
            action: { id: action, ...(value === undefined ? {} : { value }) },
          },
          resolveProjectId,
        ),
      );
      if (generation.current === current) setView(nextView);
      return true;
    } catch (cause) {
      if (generation.current === current && !cancelled(cause))
        fail("act", cause);
      return false;
    } finally {
      finish();
    }
  }
  async function executeCommand(
    command: string,
    input: unknown,
  ): Promise<boolean> {
    const finish = beginAction();
    if (!finish) return false;
    const current = generation.current;
    try {
      await platform.ui.uiCommand(
        domainUiRequest(
          {
            id,
            ...(mountRef.current ? { mountId: mountRef.current } : {}),
            sessionId,
            ...(projectComposer ? { projectId } : {}),
            locale: i18n.language,
            ...(resource ? { resource } : {}),
          },
          resolveProjectId,
        ),
        command,
        input,
      );
      if (generation.current === current) retry();
      return true;
    } catch (cause) {
      if (generation.current === current && !cancelled(cause))
        fail("command", cause);
      return false;
    } finally {
      finish();
    }
  }
  return { view, error, busy, act, retry, executeCommand };
}
