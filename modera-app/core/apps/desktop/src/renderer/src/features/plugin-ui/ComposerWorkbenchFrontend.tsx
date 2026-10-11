import { useEffect, useRef, useState } from "react";
import type {
  NativeComposerDraftSlot,
  PluginUiRequest,
  ConversationViewState,
  ComposerWorkbenchCall,
} from "@modera/contracts";
import {
  THEME_CHANGE_EVENT,
  THEME_PACK_CHANGE_EVENT,
  pluginThemeSnapshot,
} from "../../app/theme";
import { frontendBounds } from "./frontend-layout";
import { composerSlot } from "./composer-slot";
import "./frontend.css";

/** The opaque frame owns the graph; the host owns the native input occupying its declared slot. */
export function ComposerWorkbenchFrontend({
  request,
  conversation,
  onSlot,
}: {
  request: PluginUiRequest;
  conversation: ConversationViewState;
  onSlot: (
    surfaceId: string,
    slot: NativeComposerDraftSlot | null,
    element: HTMLElement | null,
  ) => void;
}) {
  const container = useRef<HTMLDivElement>(null),
    frame = useRef<HTMLIFrameElement>(null);
  const [url, setUrl] = useState(""),
    [error, setError] = useState("");
  const [slot, setSlot] = useState<NativeComposerDraftSlot | null>(null);
  const inputHost = useRef<HTMLDivElement>(null);
  const surface = useRef(""),
    token = useRef("");
  const latest = useRef({ request, conversation, onSlot });
  latest.current = { request, conversation, onSlot };
  const key = JSON.stringify({ ...request, sessionId: "" });
  useEffect(() => {
    latest.current.onSlot(surface.current, slot, inputHost.current);
    return () => latest.current.onSlot(surface.current, null, null);
  }, [slot]);
  useEffect(() => {
    let alive = true,
      id = "",
      documentUrl = "",
      session = latest.current.request.sessionId;
    let updating = false,
      queued = false,
      previous = "";
    const generation = crypto.randomUUID();
    token.current = generation;
    setUrl("");
    setSlot(null);
    setError("");
    const currentBounds = () => {
      const ownedInput = container
        .current!.closest(
          ".workspace.native-composer-workbench.native-conversation-empty",
        )
        ?.querySelector<HTMLElement>(":scope > .composer-with-accessory");
      const bounds = frontendBounds(
        container.current!,
        pluginThemeSnapshot(),
        ownedInput ?? undefined,
      );
      return { ...bounds, visible: bounds.visible && !document.hidden };
    };
    const post = (value: object) => {
      if (alive)
        frame.current?.contentWindow?.postMessage(
          { ...value, token: generation },
          "*",
        );
    };
    const update = async () => {
      if (!id || !alive) return;
      if (updating) {
        queued = true;
        return;
      }
      updating = true;
      try {
        await window.modera.surfaces.layout(id, currentBounds());
        const state = latest.current.conversation;
        if (state.sessionId !== session) {
          await window.modera.surfaces.rebindConversation(id, state.sessionId);
          session = state.sessionId;
        }
        const signature = JSON.stringify(state);
        if (signature !== previous) {
          await window.modera.surfaces.updateConversation(id, state);
          previous = signature;
        }
        post({ type: "modera:workbench-changed" });
      } catch (cause) {
        if (alive) setError(String(cause));
      } finally {
        updating = false;
        if (queued && alive) {
          queued = false;
          void update();
        }
      }
    };
    let pending = 0,
      windowStart = 0,
      calls = 0,
      lastId = 0;
    const receive = (event: MessageEvent) => {
      if (!alive || event.source !== frame.current?.contentWindow || !id)
        return;
      const data = event.data;
      if (data?.type === "modera:workbench-ready") {
        post({ type: "modera:workbench-init" });
        return;
      }
      if (data?.token !== generation) return;
      if (data.type === "modera:composer-slot") {
        const rect = container.current!.getBoundingClientRect();
        const next = composerSlot(data.slot, rect.width, rect.height);
        setSlot((current) =>
          current &&
          next &&
          current.draftId === next.draftId &&
          current.revision === next.revision &&
          current.x === next.x &&
          current.y === next.y &&
          current.width === next.width &&
          current.height === next.height &&
          current.scale === next.scale
            ? current
            : next,
        );
        return;
      }
      if (
        data.type !== "modera:workbench-call" ||
        !Number.isSafeInteger(data.id) ||
        data.id <= lastId
      )
        return;
      lastId = data.id;
      if (Date.now() - windowStart > 1000) {
        windowStart = Date.now();
        calls = 0;
      }
      if (pending >= 16 || ++calls > 30) {
        post({
          type: "modera:workbench-reply",
          id: data.id,
          error: "Workbench request budget exceeded",
        });
        return;
      }
      pending++;
      void window.modera.surfaces
        .layout(id, currentBounds())
        .then(() =>
          alive
            ? window.modera.surfaces.composerWorkbenchCall(
                id,
                data.call as ComposerWorkbenchCall,
              )
            : undefined,
        )
        .then((value) =>
          post({ type: "modera:workbench-reply", id: data.id, value }),
        )
        .catch((cause) =>
          post({
            type: "modera:workbench-reply",
            id: data.id,
            error: String(cause).slice(0, 2000),
          }),
        )
        .finally(() => {
          pending--;
        });
    };
    window.addEventListener("message", receive);
    const changed = window.modera.surfaces.onFrontendChanged((value) => {
      if (value === id) post({ type: "modera:workbench-changed" });
    });
    const closed = window.modera.surfaces.onClosed((value) => {
      if (alive && value === id) {
        setSlot(null);
        setUrl("");
        setError("Workbench closed or permission revoked");
      }
    });
    const theme = () => {
      void update();
    };
    window.addEventListener(THEME_CHANGE_EVENT, theme);
    window.addEventListener(THEME_PACK_CHANGE_EVENT, theme);
    const resize = new ResizeObserver(() => {
      setSlot(null);
      void update();
    });
    resize.observe(container.current!);
    const interval = setInterval(() => void update(), 1000);
    void (async () => {
      try {
        id = await window.modera.surfaces.mount(latest.current.request);
        if (!alive) {
          await window.modera.surfaces.close(id);
          return;
        }
        surface.current = id;
        await update();
        documentUrl =
          await window.modera.surfaces.composerWorkbenchDocument(id);
        if (alive) setUrl(documentUrl);
        else {
          await window.modera.surfaces.releaseDocument(documentUrl);
          await window.modera.surfaces.close(id);
        }
      } catch (cause) {
        if (alive) setError(String(cause));
      }
    })();
    return () => {
      alive = false;
      surface.current = "";
      token.current = "";
      latest.current.onSlot(id, null, null);
      resize.disconnect();
      clearInterval(interval);
      changed();
      closed();
      window.removeEventListener("message", receive);
      window.removeEventListener(THEME_CHANGE_EVENT, theme);
      window.removeEventListener(THEME_PACK_CHANGE_EVENT, theme);
      if (documentUrl) void window.modera.surfaces.releaseDocument(documentUrl);
      if (id) void window.modera.surfaces.close(id).catch(() => {});
    };
  }, [key]);
  return (
    <div ref={container} className="composer-workbench-frame">
      {error && (
        <p role="alert" className="plugin-frontend-error">
          {error}
        </p>
      )}
      {url && (
        <iframe
          ref={frame}
          src={url}
          title={request.id}
          sandbox="allow-scripts"
          onLoad={() =>
            frame.current?.contentWindow?.postMessage(
              { type: "modera:workbench-init", token: token.current },
              "*",
            )
          }
        />
      )}
      {slot && (
        <div
          ref={inputHost}
          className="composer-workbench-slot"
          data-draft-id={slot.draftId}
          data-draft-revision={slot.revision}
          style={{
            left: slot.x,
            top: slot.y,
            width: slot.width / (slot.scale ?? 1),
            height: slot.height / (slot.scale ?? 1),
            transform: `scale(${slot.scale ?? 1})`,
            transformOrigin: "top left",
          }}
        />
      )}
    </div>
  );
}
