import { domainUiRequest } from "../../scope";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PluginUiRequest, PluginUiView } from "@yomni/contracts";
import { usePluginUi } from "./PluginUiProvider";
import { usePagePreparation } from "../../page-transition";

function cancelled(cause: unknown): boolean {
  return (
    cause !== null &&
    typeof cause === "object" &&
    (("code" in cause && cause.code === "CANCELLED") ||
      ("name" in cause && cause.name === "AbortError"))
  );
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
) {
  const {
    projectId: currentProjectId,
    resolveProjectId,
    sessionId: currentSessionId,
    revisions,
    descriptors,
  } = usePluginUi();
  const projectId = projectOverride ?? currentProjectId;
  const sessionId = sessionOverride ?? currentSessionId;
  const owner = descriptors.find((item) => item.id === id)?.owner ?? "";
  const projectComposer =
    projectScopeOverride ||
    (!sessionId && !!descriptors.find((item) => item.id === id)?.audioInput) ||
    descriptors.find((item) => item.id === id)?.scope === "project";
  const platform = useApplicationPlatform();
  const { i18n } = useTranslation();
  const [view, setView] = useState<PluginUiView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [liveTick, setLiveTick] = useState(0);
  const [retryVersion, setRetryVersion] = useState(0);
  const retry = () => setRetryVersion((value) => value + 1);
  const generation = useRef(0);
  const busyRef = useRef(false);
  const toolKey = JSON.stringify(tool);
  const mountRef = useRef<string | undefined>(undefined);
  const available =
    sessionOverride !== undefined || descriptors.some((item) => item.id === id);
  usePagePreparation(enabled && available && (!!sessionId || projectComposer) && !view && !error);
  useEffect(() => {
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
      if (mountRef.current === mountId) mountRef.current = undefined;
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
    if (!view?.live) return;
    const timer = window.setTimeout(
      () => setLiveTick((value) => value + 1),
      750,
    );
    return () => window.clearTimeout(timer);
  }, [toolCallId, view?.live, liveTick]);
  useEffect(() => {
    const current = ++generation.current;
    setError("");
    if (
      !enabled ||
      (!sessionOverride && !descriptors.some((item) => item.id === id)) ||
      (!sessionId && !projectComposer)
    ) {
      setView(null);
      return;
    }
    void platform.ui
      .uiRequest(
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
      )
      .then((value) => {
        if (generation.current === current) setView(value);
      })
      .catch((cause) => {
        if (generation.current === current && !cancelled(cause)) {
          setError(String(cause));
          console.warn("Plugin panel request failed", cause);
          setView(null);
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
    descriptors,
    enabled,
  ]);
  async function act(action: string, value?: string): Promise<boolean> {
    if (busyRef.current) return false;
    const current = generation.current;
    busyRef.current = true;
    setBusy(true);
    setError("");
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
        setError(String(cause));
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  async function executeCommand(
    command: string,
    input: unknown,
  ): Promise<boolean> {
    if (busyRef.current) return false;
    const current = generation.current;
    busyRef.current = true;
    setBusy(true);
    setError("");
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
        setError(String(cause));
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  return { view, error, busy, act, retry, executeCommand };
}
