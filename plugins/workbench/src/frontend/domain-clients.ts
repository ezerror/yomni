import { BrowserAnnotationsClient } from "@anypal/plugin-sdk/browser-annotations";
import { SkillsClient } from "@anypal/plugin-sdk/skills";
import { applicationUpdatesClient } from "@anypal/plugin-sdk/updates";

import {
  PluginCatalogClient,
  PlatformPresentationClient,
} from "@anypal/plugin-sdk/plugin-catalog";
import { LocalEmbeddingsClient } from "@anypal/plugin-sdk/local-embeddings";

import { UserAccountsClient } from "@anypal/plugin-sdk/user-accounts";

import { ExecutorCatalogClient } from "@anypal/plugin-sdk/executors-client";
import { ComposerClient } from "@anypal/plugin-sdk/composer-drafts";
import { ComposerInputsClient } from "@anypal/plugin-sdk/composer";
import { NotificationsClient } from "@anypal/plugin-sdk/notifications";
import { ApplicationAppearanceClient } from "@anypal/plugin-sdk/application-appearance";
import { CommandsClient } from "@anypal/plugin-sdk/commands";
import { NetworkProxyClient } from "@anypal/plugin-sdk/network-proxy";
import { LinkPreviewClient } from "@anypal/plugin-sdk/link-preview";
import { StorageUsageClient } from "@anypal/plugin-sdk/storage-usage";
import { SshClient } from "@anypal/plugin-sdk/ssh";
import { FilesystemClient } from "@anypal/plugin-sdk/filesystem";
import type { ServiceCallScope } from "@anypal/contracts/plugin";

import type { FrontendServiceTransport } from "@anypal/contracts/frontend-services";
import { createFrontendServiceHandle } from "@anypal/plugin-sdk/frontend-services";
import { conversationWorkflowClient } from "@anypal/plugin-sdk/conversation-workflow";
import { runExecutionClient } from "@anypal/plugin-sdk/run-execution";
import { HistorySearchClient } from "@anypal/plugin-sdk/history-search";
import { ModelProfilesClient } from "@anypal/plugin-sdk/model-profiles";
import { ModelAccountsClient } from "@anypal/plugin-sdk/model-accounts";
import { ModelCliClient } from "@anypal/plugin-sdk/model-cli";
import { AttachmentClient } from "@anypal/plugin-sdk/attachments";
import { AgentToolsClient } from "@anypal/plugin-sdk/agent-tools";
import { ConnectorsClient, McpClient } from "@anypal/plugin-sdk/connectors";
import { WorkbenchProjects } from "./projects";

import { WORKBENCH_DOMAIN_CONSUMES } from "../domain-consumes";
export { WORKBENCH_DOMAIN_CONSUMES } from "../domain-consumes";

/** Application-local composition of public clients. No DesktopApi, backend instance or business IPC is accepted. */
export function createWorkbenchDomainClients(
  transport: FrontendServiceTransport,
) {
  const handle = (alias: keyof typeof WORKBENCH_DOMAIN_CONSUMES) =>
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
    storage: new StorageUsageClient(handle("storageUsage")),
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
      management: handle("userManagement"),
    }),
    projects: new WorkbenchProjects(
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
