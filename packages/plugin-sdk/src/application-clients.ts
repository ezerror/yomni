export { createScopedReadCache, type CacheScope } from "./scoped-read-cache";
import { applicationPlatform } from "./application.js";
import { isServiceCancellation } from "./abort";
import { useApplicationPlatform } from "./application-react-context.js";
import type { ApplicationPlatform } from "@yomni/contracts/platform-window";
import { BrowserAnnotationsClient } from "./browser-annotations";
import { SkillsClient } from "./skills";
import { applicationUpdatesClient } from "./updates";

import {
  PluginCatalogClient,
  PlatformPresentationClient,
} from "./plugin-catalog";
import { LocalEmbeddingsClient } from "./local-embeddings";

import { UserAccountsClient } from "./user-accounts";

import { ExecutorCatalogClient } from "./executors-client";
import { ComposerClient } from "./composer-drafts";
import { ComposerInputsClient } from "./composer";
import { NotificationsClient } from "./notifications";
import { ApplicationAppearanceClient } from "./application-appearance";
import { CommandsClient } from "./commands";
import { NetworkProxyClient } from "./network-proxy";
import { LinkPreviewClient } from "./link-preview";
import { DiagnosticsClient } from "./diagnostics";
import { StorageUsageClient } from "./storage-usage";
import { SshClient } from "./ssh";
import { FilesystemClient } from "./filesystem";
import type { ServiceCallScope } from "@yomni/contracts/plugin";

import type { FrontendServiceTransport } from "@yomni/contracts/frontend-services";
import { createFrontendServiceHandle } from "./frontend-services";
import { conversationWorkflowClient } from "./conversation-workflow";
import { runExecutionClient } from "./run-execution";
import { HistorySearchClient } from "./history-search";
import { ModelProfilesClient } from "./model-profiles";
import { ModelAccountsClient } from "./model-accounts";
import { ModelCliClient } from "./model-cli";
import { AttachmentClient } from "./attachments";
import { AgentToolsClient } from "./agent-tools";
import { ConnectorsClient, McpClient } from "./connectors";
import { ProjectsClient } from "./projects";

import { APPLICATION_DOMAIN_CONSUMES } from "./application-consumes";
export { APPLICATION_DOMAIN_CONSUMES } from "./application-consumes";

/** Public frontend client composition. The supplied transport owns identity and lifetime. */
export function createApplicationClients(transport: FrontendServiceTransport) {
  const handle = (alias: keyof typeof APPLICATION_DOMAIN_CONSUMES) =>
    createFrontendServiceHandle(transport, alias);
  return {
    browserAnnotations: new BrowserAnnotationsClient(
      handle("browserAnnotations"),
    ),
    application: { quit: () => handle("application").call("quit", {}) },
    network: new NetworkProxyClient({
      query: handle("networkQuery"),
      management: handle("networkManagement"),
    }),
    linkPreview: new LinkPreviewClient(handle("linkPreview")),
    diagnostics: new DiagnosticsClient(handle("diagnostics")),
    storage: new StorageUsageClient(
      handle("storageUsage"),
      undefined,
      handle("storageManagement"),
    ),
    filesystem: new FilesystemClient(handle("filesystemBytes")),
    ssh: new SshClient({
      catalog: handle("sshCatalog"),
      management: handle("sshManagement"),
      operations: handle("sshOperations"),
    }),
    commands: (scope?: ServiceCallScope) =>
      new CommandsClient(
        {
          query: handle("commandsQuery"),
          invocations: handle("commandsInvocations"),
        },
        scope,
      ),
    appearance: new ApplicationAppearanceClient(handle("appearance")),
    composerDrafts: new ComposerClient(handle("composerDrafts")),
    composer: new ComposerInputsClient({
      query: handle("composerQuery"),
      operations: handle("composerOperations"),
    }),
    notifications: new NotificationsClient({
      query: handle("notificationsQuery"),
      management: handle("notificationsManagement"),
    }),
    executors: new ExecutorCatalogClient(handle("executors")),
    skills: new SkillsClient({
      catalog: handle("skills"),
      management: handle("skillManagement"),
    }),
    updates: applicationUpdatesClient({
      query: handle("updateQuery"),
      operations: handle("updateOperations"),
    }),
    plugins: new PluginCatalogClient({
      catalog: handle("pluginCatalog"),
      configuration: handle("pluginConfiguration"),
      management: handle("pluginManagement"),
      assets: handle("pluginAssets"),
    }),
    presentation: new PlatformPresentationClient({
      interactions: handle("platformInteractions"),
      tasks: handle("platformTasks"),
    }),
    userAccounts: new UserAccountsClient({
      session: handle("userSession"),
      authentication: handle("userAuthentication"),
    }),
    projects: new ProjectsClient(
      handle("projects"),
      handle("projectOperations"),
    ),
    conversations: conversationWorkflowClient({
      query: handle("workflowQuery"),
      write: handle("workflowWrite"),
      queue: handle("workflowQueue"),
    }),
    runs: runExecutionClient({
      query: handle("runsQuery"),
      commands: handle("runsCommands"),
      control: handle("runsControl"),
      management: handle("runsManagement"),
    }),
    history: new HistorySearchClient(handle("history")),
    localEmbeddings: new LocalEmbeddingsClient({
      catalog: handle("localCatalog"),
      operations: handle("localOperations"),
    }),
    models: new ModelProfilesClient({
      profiles: handle("profiles"),
      operations: handle("modelOperations"),
      catalog: handle("modelCatalog"),
      selection: handle("modelSelection"),
      endpoints: handle("modelEndpoints"),
      endpointAlias: "modelEndpointProvider",
      selectService: async (alias, binding) =>
        createFrontendServiceHandle(transport, alias, 1, binding),
    }),
    accounts: new ModelAccountsClient({
      catalog: handle("accounts"),
      operations: handle("accountOperations"),
      login: handle("accountLogin"),
    }),
    connections: new ModelCliClient({
      catalog: handle("connections"),
      operations: handle("connectionOperations"),
    }),
    attachments: new AttachmentClient({
      content: handle("attachments"),
      catalog: handle("attachmentCatalog"),
      uploads: handle("attachmentUploads"),
      imports: handle("attachmentImports"),
      materialsRead: handle("materialsRead"),
      materialsWrite: handle("materialsWrite"),
    }),
    tools: new AgentToolsClient({
      catalog: handle("toolsCatalog"),
      management: handle("toolsManagement"),
    }),
    mcp: new McpClient({
      catalog: handle("connectors"),
      operations: handle("connectorOperations"),
      oauth: handle("connectorOauth"),
      configurationRead: handle("connectorConfigurationRead"),
    }),
    connectors: new ConnectorsClient({
      catalog: handle("connectors"),
      operations: handle("connectorOperations"),
      oauth: handle("connectorOauth"),
      configurationRead: handle("connectorConfigurationRead"),
    }),
  };
}

const applicationClients = new WeakMap<
  FrontendServiceTransport,
  ReturnType<typeof createApplicationClients>
>();
/** Stable clients belong to this frontend module's captured platform. */
export function applicationServices(
  platform: ApplicationPlatform = applicationPlatform(),
) {
  let clients = applicationClients.get(platform.services);
  if (!clients) {
    clients = createApplicationClients(platform.services);
    applicationClients.set(platform.services, clients);
  }
  return clients;
}
export function useApplicationServices() {
  return applicationServices(useApplicationPlatform());
}
export function observeServiceEvents<T>(
  open: (signal: AbortSignal) => AsyncIterableIterator<T>,
  listener: (event: T) => void,
): () => void {
  return consumeEvents(open, listener);
}

function consumeEvents<T>(
  open: (signal: AbortSignal) => AsyncIterableIterator<T>,
  listener: (event: T) => void,
  ended?: () => void,
) {
  const controller = new AbortController();
  const events = open(controller.signal);
  void (async () => {
    let listenerFailed = false;
    try {
      for await (const event of events)
        if (!controller.signal.aborted) {
          try {
            listener(event);
          } catch (error) {
            listenerFailed = true;
            throw error;
          }
        }
    } catch (error) {
      if (
        listenerFailed ||
        (!controller.signal.aborted && !isServiceCancellation(error))
      )
        console.warn("Service subscription ended", error);
    } finally {
      ended?.();
    }
  })();
  return () => {
    controller.abort();
    void events.return?.().catch(() => {});
  };
}
/** Unknown or unclassified notifications conservatively invalidate declarations. */
export function affectsPluginDeclarations(
  event: import("@yomni/contracts/plugin-catalog").PluginCatalogChange,
): boolean {
  return (
    !!event.codeChanged ||
    (event.kind !== "content" && event.kind !== "connections")
  );
}
type CatalogChange = import("@yomni/contracts/plugin-catalog").PluginCatalogChange;
// A transport captures one contribution's binding and authority. Share only
// its invalidation feed, never the data read by an individual presenter.
function sharedEvents<T>(
  open: (platform: ApplicationPlatform, signal: AbortSignal) => AsyncIterableIterator<T>,
) {
  type Listener = (event: T) => void;
  const streams = new WeakMap<FrontendServiceTransport, {
    listeners: Set<Listener>;
    stop: () => void;
  }>();
  return (listener: Listener, platform: ApplicationPlatform) => {
    const key = platform.services;
    let stream = streams.get(key);
    if (!stream) {
      const listeners = new Set<Listener>();
      const stop = consumeEvents(
        (signal) => open(platform, signal),
        (event) => {
          for (const notify of [...listeners]) {
            if (!listeners.has(notify)) continue;
            try {
              notify(event);
            } catch (error) {
              console.warn("Service observer failed", error);
            }
          }
        },
        () => {
          if (streams.get(key)?.listeners === listeners) streams.delete(key);
        },
      );
      stream = { listeners, stop };
      streams.set(key, stream);
    }
    const notify: Listener = (event) => listener(event);
    stream.listeners.add(notify);
    return () => {
      if (!stream.listeners.delete(notify) || stream.listeners.size) return;
      if (streams.get(key) === stream) streams.delete(key);
      stream.stop();
    };
  };
}

const catalogEvents = sharedEvents<CatalogChange>((platform, signal) =>
  applicationServices(platform).plugins.withScope({ signal }).changes(),
);
const runEvents = sharedEvents<import("@yomni/contracts/run-execution").RunEvent>((platform, signal) =>
  applicationServices(platform).runs.events({ signal }),
);
export function observeRunEvents(
  listener: (event: import("@yomni/contracts/run-execution").RunEvent) => void,
  platform: ApplicationPlatform = applicationPlatform(),
) {
  return runEvents(listener, platform);
}

const interactionEvents = sharedEvents((platform, signal) =>
  applicationServices(platform).presentation.withScope({ signal }).changes(),
);

export function observePluginChanges(
  listener: (event: CatalogChange) => void,
  platform: ApplicationPlatform = applicationPlatform(),
) {
  return catalogEvents(listener, platform);
}
export function observePublicTasks(
  listener: () => void,
  platform?: ApplicationPlatform,
) {
  return observeServiceEvents(
    (signal) =>
      applicationServices(platform)
        .presentation.withScope({ signal })
        .taskChanges(),
    listener,
  );
}
export function observePublicInteractions(
  listener: () => void,
  platform: ApplicationPlatform = applicationPlatform(),
) {
  return interactionEvents(listener, platform);
}
export function observeAccountSession(
  listener: (
    session: import("@yomni/contracts/user-accounts").AccountSession,
  ) => void,
  platform?: ApplicationPlatform,
) {
  return observeServiceEvents(
    (signal) => applicationServices(platform).userAccounts.changes({ signal }),
    (event) => listener(event.session),
  );
}
export function observeVendorLogin(
  listener: (
    event: import("@yomni/contracts/model-accounts").VendorLoginEvent,
  ) => void,
  platform?: ApplicationPlatform,
) {
  return observeServiceEvents(
    (signal) => applicationServices(platform).accounts.loginEvents({ signal }),
    listener,
  );
}
function dataScope(projectId?: string | null, sessionId?: string) {
  const project =
    projectId && projectId !== "recent" && projectId !== "independent"
      ? projectId
      : undefined;
  return {
    ...(project ? { projectId: project } : {}),
    ...(sessionId ? { sessionId } : {}),
  };
}
export function scopedPlugins(
  projectId?: string | null,
  sessionId?: string,
  platform?: ApplicationPlatform,
) {
  return applicationServices(platform).plugins.withScope(
    dataScope(projectId, sessionId),
  );
}
export function scopedCommands(
  projectId?: string | null,
  sessionId?: string,
  platform?: ApplicationPlatform,
) {
  return applicationServices(platform).commands(
    dataScope(projectId, sessionId),
  );
}

export function scopedComposer(
  projectId?: string | null,
  sessionId?: string,
  platform?: ApplicationPlatform,
) {
  return applicationServices(platform).composer.withScope(
    dataScope(projectId, sessionId),
  );
}

/** View-only scopes are normalized before a domain service request. */
export function domainProjectId(scope?: string | null): string | undefined {
  return scope && scope !== "recent" && scope !== "independent"
    ? scope
    : undefined;
}
export function domainUiRequest<T extends { readonly projectId?: string }>(
  request: T,
): Omit<T, "projectId"> & { readonly projectId?: string } {
  const { projectId: view, ...value } = request;
  const projectId = domainProjectId(view);
  return { ...value, ...(projectId ? { projectId } : {}) };
}
