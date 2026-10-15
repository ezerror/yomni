import * as React from "react";
import { AgentResultProvider } from "@modera/ui";
import { PreviewLink } from "../panels/PreviewLink";
import "@modera/ui/styles.css";
import type {
  PluginToolRendererProps,
  PluginUiDescriptor,
} from "@modera/contracts";
import { usePluginUi } from "./PluginUiProvider";
import { usePluginView } from "./usePluginView";

type Renderer = React.ComponentType<PluginToolRendererProps>;
const modules = new Map<string, Promise<Renderer>>();
class RendererBoundary extends React.Component<
  { fallback: React.ReactNode; children: React.ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export function loadRenderer(
  id: string,
  projectId: string,
  revision = 0,
): Promise<Renderer> {
  const key = `${projectId}:${id}:${revision}`;
  let pending = modules.get(key);
  if (!pending) {
    pending = (async () => {
      const started = performance.now();
      const source = await window.modera.plugins.hostRenderer({
        id,
        projectId,
      });
      const fetched = performance.now();
      // The plugin bundle names the UI entry it imports. Keep the full public
      // package available for other renderers without loading it for this one.
      const fullUi = source.includes("__moderaTrustedRenderer.uiFull")
        ? await import("@modera/ui")
        : undefined;
      const toolUi = source.includes("__moderaTrustedRenderer.uiToolExecution")
        ? await import("@modera/ui/tool-execution")
        : undefined;
      // Host and plugin share the same React dispatcher and UI component instances.
      const bridge = globalThis as typeof globalThis & {
        __moderaTrustedRenderer?: {
          react: typeof React;
          uiFull?: typeof import("@modera/ui");
          uiToolExecution?: typeof import("@modera/ui/tool-execution");
        };
      };
      bridge.__moderaTrustedRenderer ??= { react: React };
      if (fullUi) bridge.__moderaTrustedRenderer.uiFull = fullUi;
      if (toolUi) bridge.__moderaTrustedRenderer.uiToolExecution = toolUi;
      const uiReady = performance.now();
      const url = URL.createObjectURL(
        new Blob([source], { type: "text/javascript" }),
      );
      try {
        const loaded: unknown = await import(/* @vite-ignore */ url);
        if (
          !loaded ||
          typeof loaded !== "object" ||
          !("default" in loaded) ||
          typeof loaded.default !== "function"
        )
          throw new Error("Invalid plugin tool renderer");
        const loadedAt = performance.now();
        performance.measure("modera:trusted-renderer:fetch", {
          start: started,
          end: fetched,
        });
        performance.measure("modera:trusted-renderer:ui", {
          start: fetched,
          end: uiReady,
        });
        performance.measure("modera:trusted-renderer:module", {
          start: uiReady,
          end: loadedAt,
        });
        return loaded.default as Renderer;
      } finally {
        URL.revokeObjectURL(url);
      }
    })();
    modules.set(key, pending);
    void pending.catch(() => modules.delete(key));
  }
  return pending;
}

export function HostToolRenderer({
  descriptor,
  props,
  fallback,
  snapshot,
}: {
  descriptor: PluginUiDescriptor;
  props: PluginToolRendererProps;
  fallback: React.ReactNode;
  snapshot?: unknown;
}) {
  const { projectId, codeRevisions } = usePluginUi();
  const revision = codeRevisions[descriptor.owner] ?? 0;
  return (
    <AgentResultProvider link={PreviewLink}>
      <RendererBoundary
        key={`${projectId}:${descriptor.id}:${revision}`}
        fallback={fallback}
      >
        <React.Suspense fallback={fallback}>
          {descriptor.slot === "tool.approval" ||
          descriptor.slot === "conversation.before-composer" ? (
            <StaticRenderer
              id={descriptor.id}
              projectId={projectId}
              revision={revision}
              props={{
                ...props,
                data: snapshot,
                ...(descriptor.slot === "tool.approval" ? { busy: true } : {}),
              }}
            />
          ) : (
            <LoadedRenderer
              id={descriptor.id}
              projectId={projectId}
              revision={revision}
              props={props}
            />
          )}
        </React.Suspense>
      </RendererBoundary>
    </AgentResultProvider>
  );
}

function StaticRenderer({
  id,
  projectId,
  revision,
  props,
}: {
  id: string;
  projectId: string;
  revision: number;
  props: PluginToolRendererProps;
}) {
  const renderer = React.use(loadRenderer(id, projectId, revision));
  return React.createElement(renderer, props);
}

function LoadedRenderer({
  id,
  projectId,
  revision,
  props,
}: {
  id: string;
  projectId: string;
  revision: number;
  props: PluginToolRendererProps;
}) {
  const { open } = usePluginUi();
  const { view, busy, error, act } = usePluginView(
    id,
    {
      name: props.call.name,
      input: props.call.input,
      ...(props.result === undefined ? {} : { result: props.result }),
    },
    props.call.id,
  );
  const renderer = React.use(loadRenderer(id, projectId, revision));
  return React.createElement(renderer, {
    ...props,
    data: view?.data,
    busy,
    error,
    act,
    openSlot: open,
  });
}
