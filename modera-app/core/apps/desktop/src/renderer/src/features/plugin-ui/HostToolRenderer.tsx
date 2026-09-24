import * as React from "react";
import { useEffect, useState } from "react";
import "@modera/ui/styles.css";
import type {
  PluginToolRendererProps,
  PluginUiDescriptor,
} from "@modera/contracts";
import { usePluginUi } from "./PluginUiProvider";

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

function loadRenderer(id: string, projectId: string): Promise<Renderer> {
  const key = `${projectId}:${id}`;
  let pending = modules.get(key);
  if (!pending) {
    pending = (async () => {
      const [source, ui] = await Promise.all([
        window.modera.plugins.hostRenderer({ id, projectId }),
        import("@modera/ui"),
      ]);
      // Host and plugin share the same React dispatcher and UI component instances.
      Object.assign(globalThis, {
        __moderaTrustedRenderer: {
          react: React,
          ui,
        },
      });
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
}: {
  descriptor: PluginUiDescriptor;
  props: PluginToolRendererProps;
  fallback: React.ReactNode;
}) {
  const { projectId } = usePluginUi();
  const [renderer, setRenderer] = useState<Renderer | null>(null);
  useEffect(() => {
    let active = true;
    setRenderer(null);
    void loadRenderer(descriptor.id, projectId)
      .then((loaded) => {
        if (active) setRenderer(() => loaded);
      })
      .catch(() => {
        if (active) setRenderer(null);
      });
    return () => {
      active = false;
    };
  }, [descriptor.id, projectId]);
  return renderer ? (
    <RendererBoundary key={descriptor.id} fallback={fallback}>
      {React.createElement(renderer, props)}
    </RendererBoundary>
  ) : (
    <>{fallback}</>
  );
}
