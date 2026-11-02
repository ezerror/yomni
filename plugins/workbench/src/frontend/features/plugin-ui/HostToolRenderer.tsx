import { applicationPlatform } from "@anypal/plugin-sdk/application";
import { domainProjectId } from "../../app/project-scope";
import { loadTrustedComponent } from "./trusted-renderer-module";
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
  projectId?: string,
  revision = 0,
): Promise<Renderer> {
  const key = `${projectId}:${id}:${revision}`;
  let pending = modules.get(key);
  if (!pending) {
    pending = (async () => {
      const started = performance.now();
      const source = await applicationPlatform().ui.hostRenderer({
        id,
        ...(domainProjectId(projectId)
          ? { projectId: domainProjectId(projectId)! }
          : {}),
      });
      performance.measure("pal:trusted-renderer:fetch", {
        start: started,
        end: performance.now(),
      });
      return (await loadTrustedComponent(source)) as Renderer;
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
    <AgentResultProvider link={ToolResultLink}>
      <RendererBoundary
        key={`${projectId}:${descriptor.id}:${revision}`}
        fallback={fallback}
      >
        <React.Suspense fallback={fallback}>
          <StaticRenderer
            id={descriptor.id}
            projectId={projectId}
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
  projectId: string;
  revision: number;
  props: PluginToolRendererProps;
}) {
  const renderer = React.use(loadRenderer(id, projectId, revision));
  return React.createElement(renderer, props);
}
