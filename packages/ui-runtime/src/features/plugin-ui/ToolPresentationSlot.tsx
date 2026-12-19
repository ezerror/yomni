import { observePluginChanges } from "@yomni/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import * as React from "react";
import { createSlotsApi } from "@yomni/plugin-sdk/slots";
import type {
  PluginSlotMount,
  PluginSlotSnapshot,
  PluginSlotItem,
  PluginToolRendererProps,
  PluginUiDescriptor,
  PluginUiView,
} from "@yomni/contracts";
import { AgentResultProvider } from "@yomni/ui/agent-result-link";
import { ToolResultLink } from "../panels/PreviewLink";
import { slotRenderer, usePluginUi } from "./PluginUiProvider";
import { PluginView } from "./PluginView";
import { loadContributionComponent } from "../../contribution-platform";
import { useTranslation } from "react-i18next";
import { toolSlotAdmissionChanged } from "./tool-slot-admission";

class Boundary extends React.Component<
  { children: React.ReactNode; fallback: React.ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    // Never let a plugin renderer fail silently: the fallback card hides it.
    console.error("[plugin-ui] tool presentation renderer failed", error);
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
/** Ordinary host UI consuming registered UI contributions; no tool-name routing here. */
export function ToolPresentationSlot({
  phase,
  callId,
  preview,
  awaitingRecord = false,
  fallback,
  state = "running",
  open = true,
  onOpenChange = () => {},
}: {
  phase: "approval" | "result";
  callId: string;
  preview?: import("@yomni/contracts").ToolInputPreview | undefined;
  awaitingRecord?: boolean;
  fallback: React.ReactNode;
  state?: "running" | "done" | "failed" | "interrupted";
  open?: boolean;
  onOpenChange?: (value: boolean) => void;
}) {
  const platform = useApplicationPlatform();
  const { sessionId, actions } = usePluginUi({ select: "scope" });
  const { i18n } = useTranslation();
  const [entry, setEntry] = React.useState<{
    mount: PluginSlotMount;
    snapshot: PluginSlotSnapshot;
  }>();
  React.useEffect(() => {
    setEntry(undefined);
    if (awaitingRecord) return;
    let alive = true,
      token = "",
      mount: PluginSlotMount | undefined,
      stop: (() => void) | undefined;
    let closing: Promise<void> | undefined;
    const close = (): Promise<void> => {
      if (!token) return Promise.resolve();
      const selectedToken = token;
      return (closing ??= (async () => {
        stop?.();
        try {
          await mount?.dispose();
        } finally {
          await platform.ui
            .toolSlotCall(selectedToken, { operation: "close" })
            .catch(() => {});
        }
      })());
    };
    let opening = false,
      retryQueued = false;
    const start = async () => {
      if (!alive || mount || !sessionId || state === "failed") return;
      if (opening) {
        // A record may arrive while the initial hydrate/mount is still failing.
        // Retain one retry so admission does not depend on a later token delta.
        retryQueued = true;
        return;
      }
      opening = true;
      retryQueued = false;
      try {
        const opened = await platform.ui.toolSlotOpen({
          sessionId,
          phase,
          callId,
          locale: i18n.language,
        });
        const selectedToken = opened.token;
        token = selectedToken;
        if (!alive) {
          await close();
          return;
        }
        const api = createSlotsApi(
          (input) => platform.ui.toolSlotCall(selectedToken, input),
          (listener) => observePluginChanges(() => listener(), platform),
          (source, name, api) =>
            loadContributionComponent(source, name, platform, api),
        );
        mount = await api.mount({
          slot: `yomni.agent-tools.ui.tool.${phase}`,
          context: {},
        });
        if (!alive) {
          await close();
          return;
        }
        const current = mount;
        stop = current.subscribe(
          (snapshot) => {
            if (alive) setEntry({ mount: current, snapshot });
          },
          () => {
            if (alive) setEntry(undefined);
          },
        );
      } catch {
        if (alive) setEntry(undefined);
        await close().catch(() => {});
        mount = undefined;
        token = "";
        closing = undefined;
      } finally {
        opening = false;
        if (retryQueued && alive && !mount) void start();
      }
    };
    void start();
    // Tool-call events may precede authoritative execution/approval records.
    // Retry admission on real changes, without inventing a client-side binding.
    const retryUi = observePluginChanges(() => {
      void start();
    }, platform);
    const retryRun = actions.observeRunEvents((event) => {
      if (toolSlotAdmissionChanged(event, { sessionId, phase, callId }))
        void start();
    });
    return () => {
      alive = false;
      retryUi();
      retryRun();
      void close().catch(() => {});
    };
  }, [sessionId, phase, callId, i18n.language, state, awaitingRecord]);
  if (awaitingRecord || !entry?.snapshot.contributions.length)
    return <>{fallback}</>;
  return (
    <AgentResultProvider link={ToolResultLink}>
      {entry.snapshot.contributions.map((item) => {
        const descriptor = slotRenderer(item);
        const content = (
          <Boundary key={item.handle} fallback={fallback}>
            {descriptor ? (
              <PortableToolCard
                mount={entry.mount}
                item={item}
                descriptor={descriptor}
                context={entry.snapshot.context}
                presentation={{ state, open, onOpenChange, fallback }}
              />
            ) : (
              <Component
                mount={entry.mount}
                item={item}
                context={entry.snapshot.context}
                presentation={{ state, open, onOpenChange, fallback, preview }}
              />
            )}
          </Boundary>
        );
        return entry.snapshot.contributions.length === 1 ? (
          content
        ) : (
          <details key={item.handle} open>
            <summary>{item.id}</summary>
            {content}
          </details>
        );
      })}
    </AgentResultProvider>
  );
}
/** Portable callbacks run through the same authoritative tool binding as component cards. */
function PortableToolCard({
  mount,
  item,
  descriptor,
  context,
  presentation,
}: {
  mount: PluginSlotMount;
  item: PluginSlotItem;
  descriptor: PluginUiDescriptor;
  context: Readonly<Record<string, unknown>>;
  presentation: Pick<
    PluginToolRendererProps,
    "state" | "open" | "onOpenChange"
  > & {
    fallback: React.ReactNode;
  };
}) {
  const { i18n } = useTranslation();
  const { open } = usePluginUi({ select: "scope" });
  const [view, setView] = React.useState<PluginUiView>();
  const [busy, setBusy] = React.useState(false);
  const [Renderer, setRenderer] =
    React.useState<React.ComponentType<PluginToolRendererProps>>();
  const active = React.useRef(false);
  const acting = React.useRef(false);
  const revision = React.useRef(0);
  const tool = context.tool as {
    callId: string;
    name: string;
    input: unknown;
    result?: string;
  };
  const refresh = React.useCallback(async () => {
    if (acting.current) return;
    const request = ++revision.current;
    try {
      const next = await mount.renderView(item);
      if (active.current && request === revision.current) setView(next);
    } catch {
      if (active.current && request === revision.current) setView(undefined);
    }
  }, [mount, item.handle]);
  React.useEffect(() => {
    active.current = true;
    void refresh();
    const stop = mount.onDispose(() => {
      active.current = false;
      ++revision.current;
    });
    return () => {
      stop();
      active.current = false;
      ++revision.current;
    };
  }, [mount, refresh]);
  React.useEffect(() => {
    if (!view?.live && tool.result !== undefined) return;
    return observePluginChanges((event) => {
      if (!event.owner || event.owner === item.owner) void refresh();
    });
  }, [view?.live, tool.result, item.owner, refresh]);
  React.useEffect(() => {
    if (!view?.live) return;
    const timer = window.setTimeout(() => void refresh(), 750);
    return () => window.clearTimeout(timer);
  }, [view, refresh]);
  React.useEffect(() => {
    if (!descriptor.hostRenderer) return;
    let alive = true;
    void mount.loadComponent?.(item).then(
      (value) => {
        if (alive)
          setRenderer(
            () => value as React.ComponentType<PluginToolRendererProps>,
          );
      },
      () => {
        /* The declared view is available as the fallback. */
      },
    );
    return () => {
      alive = false;
    };
  }, [mount, item.handle, descriptor.hostRenderer]);
  async function act(id: string, value?: string) {
    if (!active.current || acting.current) return false;
    acting.current = true;
    setBusy(true);
    const request = ++revision.current;
    try {
      const next = await mount.renderView(item, {
        id,
        ...(value === undefined ? {} : { value }),
      });
      if (active.current && revision.current === request) setView(next);
      return true;
    } catch {
      return false;
    } finally {
      acting.current = false;
      if (active.current) setBusy(false);
    }
  }
  if (!view) return <>{presentation.fallback}</>;
  if (view.hidden) return null;
  return Renderer ? (
    <Renderer
      call={{ id: tool.callId, name: tool.name, input: tool.input }}
      {...(tool.result === undefined ? {} : { result: tool.result })}
      state={presentation.state}
      open={presentation.open}
      onOpenChange={presentation.onOpenChange}
      title={view.title}
      locale={i18n.language.startsWith("zh") ? "zh" : "en"}
      data={view.data}
      busy={busy}
      act={act}
      openSlot={open}
    />
  ) : (
    <PluginView nodes={view.children} busy={busy} act={act} />
  );
}
function Component({
  mount,
  item,
  context,
  presentation,
}: {
  mount: PluginSlotMount;
  item: PluginSlotItem;
  context: Readonly<Record<string, unknown>>;
  presentation: {
    state: string;
    open: boolean;
    onOpenChange(value: boolean): void;
    fallback: React.ReactNode;
    preview?: import("@yomni/contracts").ToolInputPreview | undefined;
  };
}) {
  const { openConversation } = usePluginUi({ select: "scope" });
  const [component, setComponent] =
    React.useState<React.ComponentType<Record<string, unknown>>>();
  const [error, setError] = React.useState<unknown>();
  const [controller, setController] = React.useState<AbortController>();
  React.useEffect(() => {
    let alive = true;
    // Each effect setup owns its cancellation. StrictMode replays setup after
    // cleanup, so a controller kept in useMemo would already be aborted.
    const controller = new AbortController();
    setController(controller);
    const stop = mount.onDispose(() => controller.abort());
    void mount.loadComponent!(item)
      .then((value) => {
        if (alive)
          setComponent(
            () => value as React.ComponentType<Record<string, unknown>>,
          );
      })
      .catch((error) => {
        if (alive) setError(error);
      });
    return () => {
      alive = false;
      stop();
      controller.abort();
    };
  }, [mount, item.handle]);
  const api = React.useMemo(() => {
    const command = {
      execute: (id: string, input: unknown) =>
        mount.invoke(item, { command: id, input }),
    };
    return {
      signal: controller?.signal,
      command,
      openConversation,
      onInvalidate: (listener: () => void) =>
        observePluginChanges((event) => {
          if (!event.owner || event.owner === item.owner) listener();
        }),
    };
  }, [mount, item.handle, controller, presentation.state, openConversation]);
  if (error) throw error;
  return component && controller && !controller.signal.aborted ? (
    React.createElement(component, {
      ...(item.content.props as object),
      context,
      presentation,
      api,
    })
  ) : (
    <>{presentation.fallback}</>
  );
}
