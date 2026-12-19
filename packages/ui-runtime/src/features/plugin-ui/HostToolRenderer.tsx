import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { rendererSource, type RendererScope } from "./renderer-source";
import type { ApplicationPlatform } from "@yomni/contracts/platform-window";
import { loadPluginComponent } from "@yomni/ui/plugin-module";
import * as React from "react";
import { AgentResultProvider } from "@yomni/ui/agent-result-link";
import { ToolResultLink } from "../panels/PreviewLink";
import "@yomni/ui/styles.css";
import type {
  PluginToolRendererProps,
  PluginUiDescriptor,
} from "@yomni/contracts";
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
  sourceScope?: RendererScope,
): Promise<Renderer> {
  let modules = caches.get(platform.services);
  if (!modules) {
    modules = new Map();
    caches.set(platform.services, modules);
  }
  const key = JSON.stringify([sourceScope?.account, sourceScope?.owner, projectId, id, revision, sourceScope?.presentation]);
  let pending = modules.get(key);
  if (!pending) {
    pending = (async () => {
      const source = await rendererSource(platform, id, projectId, revision,
        sourceScope ?? { revisions: platform.services, account: "", owner: "" });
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

/** Fetch only source text alongside the view. Each outlet still binds its own services. */
export function usePrepareToolSource(descriptor: PluginUiDescriptor) {
  const platform = useApplicationPlatform();
  const { projectId, codeRevisions, accountKey, resolveProjectId } = usePluginUi({ select: "scope" });
  const project = resolveProjectId(projectId);
  const { hostRenderer, owner, id } = descriptor;
  React.useLayoutEffect(() => {
    if (!hostRenderer) return;
    void rendererSource(platform, id, project, codeRevisions[owner] ?? 0, {
      revisions: codeRevisions, account: accountKey, owner,
    }).catch(() => {});
  }, [platform, project, hostRenderer, id, owner, accountKey, codeRevisions]);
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
  const { projectId, codeRevisions, resolveProjectId } = usePluginUi({ select: "scope" });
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
            owner={descriptor.owner}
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
  owner,
  projectId,
  revision,
  props,
}: {
  id: string;
  owner: string;
  projectId: string | undefined;
  revision: number;
  props: PluginToolRendererProps;
}) {
  const platform = useApplicationPlatform();
  const { codeRevisions, accountKey } = usePluginUi({ select: "scope" });
  const renderer = React.use(loadRenderer(id, projectId, revision, platform, {
    revisions: codeRevisions, account: accountKey, owner,
  }));
  return React.createElement(renderer, props);
}
