import { useApplicationPlatform } from "@anypal/plugin-sdk/application-react-context";
import { domainProjectId } from "../../scope";
import type { ApplicationPlatform } from "@anypal/contracts/platform-window";
import { loadPluginComponent } from "@anypal/ui/plugin-module";
import * as React from "react";
import { AgentResultProvider } from "@anypal/ui/agent-result-link";
import { ToolResultLink } from "../panels/PreviewLink";
import "@anypal/ui/styles.css";
import type {
  PluginToolRendererProps,
  PluginUiDescriptor,
} from "@anypal/contracts";
import { usePluginUi } from "./PluginUiProvider";

type Renderer = React.ComponentType<PluginToolRendererProps>;
const caches = new WeakMap<object, Map<string, Promise<Renderer>>>();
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
  projectId: string | undefined,
  revision: number,
  platform: ApplicationPlatform,
): Promise<Renderer> {
  let modules = caches.get(platform.services);
  if (!modules) {
    modules = new Map();
    caches.set(platform.services, modules);
  }
  const key = `${projectId}:${id}:${revision}`;
  let pending = modules.get(key);
  if (!pending) {
    pending = (async () => {
      const started = performance.now();
      const source = await platform.ui.hostRenderer({
        id,
        ...(domainProjectId(projectId)
          ? { projectId: domainProjectId(projectId)! }
          : {}),
      });
      performance.measure("pal:trusted-renderer:fetch", {
        start: started,
        end: performance.now(),
      });
      return (await loadPluginComponent(
        source,
        undefined,
        platform,
      )) as Renderer;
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
  const { projectId, codeRevisions, resolveProjectId } = usePluginUi();
  const revision = codeRevisions[descriptor.owner] ?? 0;
  return (
    <AgentResultProvider link={ToolResultLink}>
      <RendererBoundary
        key={`${projectId}:${descriptor.id}:${revision}`}
        fallback={fallback}
      >
        <React.Suspense fallback={fallback}>
          <StaticRenderer
            id={descriptor.id}
            projectId={resolveProjectId(projectId)}
            revision={revision}
            props={{ ...props, data: snapshot }}
          />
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
  projectId: string | undefined;
  revision: number;
  props: PluginToolRendererProps;
}) {
  const platform = useApplicationPlatform();
  const renderer = React.use(loadRenderer(id, projectId, revision, platform));
  return React.createElement(renderer, props);
}
