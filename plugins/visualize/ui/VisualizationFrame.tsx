import React, { useEffect, useRef, useState } from "react";
import type { VisualizationReference } from "../src/reference";
import { VISUALIZATION_MAX_STATE } from "../src/reference";
import {
  annotationGlobals,
  emptyAnnotationState,
  reduceAnnotationRequest,
  type AnnotationState,
} from "../src/annotations";
import { AnnotationControls } from "./AnnotationControls";
import {
  visualizationDocument,
  visualizationTheme,
  type VisualizationTheme,
} from "../src/runtime";

export interface VisualizationApi {
  command: { execute<T = unknown>(id: string, input: unknown): Promise<T> };
  documents: import("@yomni/contracts").SandboxDocumentFrontendApi;
  followUp?: ((prompt: string) => Promise<void>) | undefined;
}
function readTheme(source: Element): VisualizationTheme {
  const style = getComputedStyle(source);
  const tokens: Record<string, string> = {};
  for (const name of [
    "ink",
    "page",
    "accent",
    "card",
    "control",
    "soft",
    "muted",
    "line",
    "danger",
    "success",
    "font",
  ]) {
    const value = style.getPropertyValue(`--yomni-${name}`).trim();
    if (value) tokens[`--yomni-${name}`] = value;
  }
  const appearance =
    style.colorScheme === "dark" ||
    (style.colorScheme !== "light" &&
      matchMedia("(prefers-color-scheme: dark)").matches)
      ? "dark"
      : "light";
  return visualizationTheme(appearance, tokens);
}

type Opened = {
  path: string;
  sourcePath: string;
  state: unknown;
  channel: string;
  url: string;
};
export function VisualizationFrame({
  reference,
  api,
  locale,
  theme,
}: {
  reference: VisualizationReference;
  api: VisualizationApi;
  locale: string;
  theme?: VisualizationTheme;
}) {
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const followUp = api.followUp;
  const followUpRef = useRef(followUp);
  followUpRef.current = followUp;
  const zh = locale.startsWith("zh");
  const frame = useRef<HTMLIFrameElement>(null),
    shell = useRef<HTMLDialogElement>(null);
  const openedRef = useRef<Opened | undefined>(undefined);
  const pendingFollowUp = useRef<{ id: string; url: string } | undefined>(
    undefined,
  );
  const lastGlobals = useRef("");
  const globalsFrame = useRef(0);
  const sendGlobals = useRef<() => void>(() => {});
  const annotationRef = useRef(emptyAnnotationState());
  const originalPreview = useRef(false);
  const [annotations, setAnnotations] = useState(annotationRef.current);
  const [opened, setOpened] = useState<Opened>();
  const [error, setError] = useState<"" | "load" | "runtime" | "state">("");
  const fail = (kind: "load" | "runtime" | "state", cause: unknown) => {
    console.warn(`Visualization ${kind} failed`, cause);
    setError(kind);
  };
  const [height, setHeight] = useState(320);
  const [expanded, setExpanded] = useState(false);
  const [revision, setRevision] = useState(0);
  const [question, setQuestion] = useState<{
    id: string;
    prompt: string;
    title: string;
  }>();
  const [sending, setSending] = useState(false);
  const title =
    reference.title || (zh ? "交互可视化" : "Interactive visualization");
  const post = (value: Record<string, unknown>) => {
    const current = openedRef.current;
    if (current)
      frame.current?.contentWindow?.postMessage(
        { channel: current.channel, ...value },
        "*",
      );
  };
  sendGlobals.current = () => {
    if (!openedRef.current || !frame.current?.contentWindow) return;
    const element = shell.current;
    if (element) {
      const value = {
        theme: themeRef.current ?? readTheme(element),
        locale: locale,
        displayMode: element.matches(":modal") ? "fullscreen" : "inline",
        visualizationAnnotation: annotationGlobals(
          annotationRef.current,
          originalPreview.current,
        ),
        hostContext: {
          locale: locale,
          width: frame.current?.clientWidth ?? 728,
          height: frame.current?.clientHeight ?? 320,
          reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
        },
      };
      const serialized = JSON.stringify(value);
      if (serialized === lastGlobals.current) return;
      lastGlobals.current = serialized;
      post({
        type: "globals",
        value,
      });
    }
  };
  const globals = () => {
    if (globalsFrame.current) return;
    globalsFrame.current = requestAnimationFrame(() => {
      globalsFrame.current = 0;
      sendGlobals.current();
    });
  };
  useEffect(
    () => () => {
      cancelAnimationFrame(globalsFrame.current);
      globalsFrame.current = 0;
    },
    [],
  );
  const updateAnnotations = (value: AnnotationState) => {
    annotationRef.current = value;
    setAnnotations(value);
    globals();
  };
  useEffect(() => {
    let active = true,
      resource: Opened | undefined;
    setOpened(undefined);
    openedRef.current = undefined;
    lastGlobals.current = "";
    annotationRef.current = emptyAnnotationState();
    originalPreview.current = false;
    setAnnotations(annotationRef.current);
    setError("");
    setQuestion(undefined);
    pendingFollowUp.current = undefined;
    setHeight(320);
    void api.command
      .execute<{
        path: string;
        sourcePath: string;
        html: string;
        state: unknown;
      }>("yomni.visualize.open", { path: reference.path })
      .then(async (snapshot) => {
        const channel = crypto.randomUUID();
        const document = visualizationDocument(
          snapshot.html,
          channel,
          snapshot.state,
          themeRef.current ??
            (shell.current ? readTheme(shell.current) : undefined),
        );
        const opened = await api.documents.open(document);
        return { ...snapshot, channel, ...opened };
      })
      .then((value) => {
        resource = value;
        if (active) {
          openedRef.current = value;
          setOpened(value);
        } else void api.documents.release(value.url).catch(() => {});
      })
      .catch((cause) => {
        if (active) fail("load", cause);
      });
    return () => {
      active = false;
      openedRef.current = undefined;
      if (resource) void api.documents.release(resource.url).catch(() => {});
    };
  }, [api, reference.path, revision]);
  useEffect(() => {
    if (!opened) return;
    let active = true;
    let saves = Promise.resolve();
    let count = 0,
      last = Date.now();
    const receive = (event: MessageEvent) => {
      if (
        event.source !== frame.current?.contentWindow ||
        event.data?.channel !== opened.channel
      )
        return;
      if (Date.now() - last > 1000) {
        count = 0;
        last = Date.now();
      }
      if (++count > 120) return;
      const { type, value, id } = event.data;
      const respond = (error?: string, result: unknown = null) => {
        if (active && openedRef.current?.url === opened.url)
          post({
            type: "result",
            id,
            ...(error ? { error } : { value: result }),
          });
      };
      if (type === "ready") {
        lastGlobals.current = "";
        globals();
      }
      if (type === "annotation" && typeof id === "string") {
        try {
          const next = reduceAnnotationRequest(annotationRef.current, value);
          updateAnnotations(next.state);
          respond(undefined, next.result);
        } catch (cause) {
          respond(String(cause));
        }
      }
      if (
        type === "height" &&
        typeof value === "number" &&
        Number.isFinite(value)
      )
        setHeight(Math.min(20000, Math.max(80, Math.ceil(value))));
      if (type === "error" && typeof value === "string")
        fail("runtime", value.slice(0, 2000));
      if (type === "layout-notification")
        console.debug("Visualization layout notification", value);
      if (type === "state" && typeof id === "string") {
        try {
          const serialized = JSON.stringify(value);
          if (
            serialized === undefined ||
            new TextEncoder().encode(serialized).byteLength >
              VISUALIZATION_MAX_STATE
          )
            throw new Error("Widget state exceeds 16 KiB");
          saves = saves
            .catch(() => {})
            .then(() =>
              api.command.execute("yomni.visualize.state", {
                path: opened.path,
                state: value,
              }),
            );
          void saves.then(
            () => respond(),
            (cause) => {
              if (active) fail("state", cause);
              respond(String(cause));
            },
          );
        } catch (cause) {
          respond(String(cause));
        }
      }
      if (type === "display" && typeof id === "string") {
        if (value?.mode === "fullscreen" || value?.mode === "inline") {
          setExpanded(value.mode === "fullscreen");
          respond();
        } else respond("Unsupported display mode");
      }
      if (type === "followup" && typeof id === "string") {
        if (
          !followUpRef.current ||
          typeof value?.prompt !== "string" ||
          !value.prompt.trim() ||
          value.prompt.length > 12000
        )
          respond("Follow-up unavailable or invalid");
        else if (pendingFollowUp.current)
          respond("A follow-up is already pending");
        else {
          const pending = { id, url: opened.url };
          pendingFollowUp.current = pending;
          void (async () => {
            try {
              const direct =
                typeof api.documents.consumeUserGesture === "function" &&
                (await api.documents.consumeUserGesture({
                  url: opened.url,
                  bounds: (() => {
                    const { x, y, width, height } =
                      frame.current!.getBoundingClientRect();
                    return { x, y, width, height };
                  })(),
                }));
              if (!active || openedRef.current?.url !== opened.url) return;
              if (!direct) {
                setQuestion({
                  id,
                  prompt: value.prompt,
                  title:
                    typeof value.title === "string"
                      ? value.title.slice(0, 250)
                      : title,
                });
                return;
              }
              await followUpRef.current!(value.prompt);
              respond();
            } catch (cause) {
              respond(String(cause));
            }
            if (pendingFollowUp.current === pending)
              pendingFollowUp.current = undefined;
          })();
        }
      }
    };
    window.addEventListener("message", receive);
    const observer = new MutationObserver(globals);
    for (
      let node: Element | null = shell.current;
      node;
      node = node.parentElement
    )
      observer.observe(node, {
        attributes: true,
        attributeFilter: ["class", "data-theme", "style"],
      });
    const size = new ResizeObserver(globals);
    if (frame.current) size.observe(frame.current);
    const dark = matchMedia("(prefers-color-scheme: dark)");
    dark.addEventListener("change", globals);
    return () => {
      active = false;
      window.removeEventListener("message", receive);
      observer.disconnect();
      size.disconnect();
      dark.removeEventListener("change", globals);
    };
  }, [opened, api, locale]);
  useEffect(() => {
    const element = shell.current;
    if (!element) return;
    if (expanded && !element.matches(":modal")) {
      element.close();
      element.showModal();
    }
    if (!expanded && element.matches(":modal")) {
      element.close();
      element.show();
    }
    if (!element.open) element.show();
    globals();
  }, [expanded]);
  const themeKey = JSON.stringify(theme);
  useEffect(() => {
    globals();
  }, [themeKey, locale]);
  const reply = (error?: string) => {
    if (question)
      post({
        type: "result",
        id: question.id,
        ...(error ? { error } : { value: null }),
      });
    setQuestion(undefined);
    pendingFollowUp.current = undefined;
  };
  return (
    <dialog
      ref={shell}
      open
      className={`visualization-shell${reference.mode === "wide" ? " visualization-wide" : ""}`}
      role={expanded ? "dialog" : "group"}
      aria-label={title}
      onClose={(event) => {
        // Ignore the queued close event from a synchronous inline/modal switch.
        if (!event.currentTarget.open) {
          event.currentTarget.show();
          setExpanded(false);
        }
      }}
      onCancel={(event) => {
        event.preventDefault();
        setExpanded(false);
      }}
    >
      <div className="visualization-toolbar">
        <span>{title}</span>
        <button type="button" onClick={() => setExpanded((value) => !value)}>
          {expanded ? (zh ? "收起" : "Collapse") : zh ? "展开" : "Expand"}
        </button>
      </div>
      {opened ? (
        <iframe
          ref={frame}
          src={opened.url}
          title={title}
          sandbox="allow-scripts allow-forms"
          scrolling={expanded || height >= 20000 ? "auto" : "no"}
          onLoad={globals}
          style={{ height: expanded ? "calc(90vh - 100px)" : `${height}px` }}
        />
      ) : (
        <div className="visualization-status" role="status">
          {error
            ? zh
              ? "可视化暂时不可用"
              : "Visualization unavailable"
            : zh
              ? "正在加载可视化…"
              : "Loading visualization…"}
        </div>
      )}
      {error && (
        <div className="visualization-error" role="status">
          <span>
            {error === "load"
              ? zh
                ? "可视化加载失败，请重试。"
                : "Could not load the visualization. Try again."
              : error === "state"
                ? zh
                  ? "交互状态保存失败，请重新加载后再试。"
                  : "Could not save the interaction. Reload and try again."
                : zh
                  ? "可视化运行遇到问题，请重新加载后再试。"
                  : "The visualization encountered a problem. Reload and try again."}
          </span>
          <button
            type="button"
            onClick={() => {
              setError("");
              setRevision((value) => value + 1);
            }}
          >
            {zh ? "重试" : "Retry"}
          </button>
        </div>
      )}
      <AnnotationControls
        state={annotations}
        locale={locale}
        onStateChange={updateAnnotations}
        onPreviewOriginal={(preview) => {
          originalPreview.current = preview;
          globals();
        }}
        {...(followUp
          ? {
              onSubmit: async (prompt: string) => {
                await followUpRef.current!(prompt);
                updateAnnotations({ ...annotationRef.current, active: false });
              },
            }
          : {})}
        onError={(cause) => fail("runtime", cause)}
      />
      {question && (
        <div className="visualization-question">
          <strong>{question.title}</strong>
          <p>{question.prompt}</p>
          <button
            type="button"
            disabled={sending}
            onClick={() => {
              if (!followUp || sending) return;
              setSending(true);
              void followUp(question.prompt)
                .then(
                  () => reply(),
                  (cause) => reply(String(cause)),
                )
                .finally(() => setSending(false));
            }}
          >
            {zh ? "发送追问" : "Send follow-up"}
          </button>
          <button
            type="button"
            disabled={sending}
            onClick={() => reply("Cancelled")}
          >
            {zh ? "取消" : "Cancel"}
          </button>
        </div>
      )}
    </dialog>
  );
}
