import { BROWSER_ANNOTATIONS_CONTRACT } from "@yomni/contracts/browser-annotations";
import {
  SKILL_CATALOG_CONTRACT,
  SKILL_MANAGEMENT_CONTRACT,
} from "@yomni/contracts/skills";
import {
  APP_UPDATE_QUERY_CONTRACT,
  APP_UPDATE_OPERATIONS_CONTRACT,
} from "@yomni/contracts/updates";
import {
  PLUGIN_CATALOG_CONTRACT,
  PLUGIN_CONFIGURATION_CONTRACT,
  PLUGIN_MANAGEMENT_CONTRACT,
  PLUGIN_ASSETS_CONTRACT,
  PLATFORM_INTERACTIONS_CONTRACT,
  PLATFORM_TASKS_CONTRACT,
} from "@yomni/contracts/plugin-catalog";
import {
  LOCAL_EMBEDDINGS_CATALOG_CONTRACT,
  LOCAL_EMBEDDINGS_OPERATIONS_CONTRACT,
} from "@yomni/contracts/local-embeddings";
import {
  USER_ACCOUNTS_SESSION_CONTRACT,
  USER_ACCOUNTS_AUTHENTICATION_CONTRACT,
} from "@yomni/contracts/user-accounts";
import { PLATFORM_APPLICATION_CONTRACT } from "@yomni/contracts/platform-window";
import { COMPOSER_DRAFTS_CONTRACT } from "@yomni/contracts/composer-drafts";
import {
  COMPOSER_QUERY_CONTRACT,
  COMPOSER_OPERATIONS_CONTRACT,
} from "@yomni/contracts/composer";
import { APPLICATION_APPEARANCE_CONTRACT } from "@yomni/contracts/application-appearance";
import {
  COMMANDS_QUERY_CONTRACT,
  COMMANDS_INVOCATIONS_CONTRACT,
} from "@yomni/contracts/commands";
import {
  NETWORK_PROXY_QUERY_CONTRACT,
  NETWORK_PROXY_MANAGEMENT_CONTRACT,
} from "@yomni/contracts/network-proxy";
import { LINK_PREVIEW_CONTRACT } from "@yomni/contracts/link-preview";
import {
  STORAGE_USAGE_CONTRACT,
  STORAGE_MANAGEMENT_CONTRACT,
} from "@yomni/contracts/storage-usage";
import { FILESYSTEM_BYTES_CONTRACT } from "@yomni/contracts/filesystem";
import {
  SSH_CATALOG,
  SSH_MANAGEMENT,
  SSH_OPERATIONS,
} from "@yomni/contracts/ssh";
import {
  NOTIFICATIONS_QUERY,
  NOTIFICATIONS_MANAGEMENT,
} from "@yomni/contracts/notifications-entry";
import {
  EXECUTOR_CATALOG_CONTRACT,
  PROJECT_CATALOG_CONTRACT,
  PROJECT_OPERATIONS_CONTRACT,
} from "@yomni/contracts";
import * as workflow from "@yomni/contracts/conversation-workflow";
import * as runs from "@yomni/contracts/run-execution";
import * as models from "@yomni/contracts/model-profiles";
import * as accounts from "@yomni/contracts/model-accounts";
import * as cli from "@yomni/contracts/model-cli";
import * as attachments from "@yomni/contracts/attachments";
import * as tools from "@yomni/contracts/agent-tools";
import * as connectors from "@yomni/contracts/connectors-entry";
import { HISTORY_SEARCH_CONTRACT } from "@yomni/contracts/history-search";
import {
  MODEL_ENDPOINT_SELECTION_CONTRACT,
  MODEL_ENDPOINT_CONTRACT,
} from "@yomni/contracts/model-endpoint";

const consume = (offer: {
  readonly contract: string;
  readonly apiVersion: number;
}) => ({
  ...offer,
  transport: "clone" as const,
  autoBind: true,
  optional: true,
  bindingMode: "dynamic" as const,
});

/** Public frontend client aliases; none is loaded by constructing a client. */
export const APPLICATION_DOMAIN_CONSUMES = {
  browserAnnotations: consume(BROWSER_ANNOTATIONS_CONTRACT),
  application: consume(PLATFORM_APPLICATION_CONTRACT),
  networkQuery: consume(NETWORK_PROXY_QUERY_CONTRACT),
  networkManagement: consume(NETWORK_PROXY_MANAGEMENT_CONTRACT),
  linkPreview: consume(LINK_PREVIEW_CONTRACT),
  diagnostics: consume({ contract: "yomni.platform.diagnostics", apiVersion: 1 }),
  storageUsage: consume(STORAGE_USAGE_CONTRACT),
  storageManagement: consume(STORAGE_MANAGEMENT_CONTRACT),
  filesystemBytes: consume(FILESYSTEM_BYTES_CONTRACT),
  sshCatalog: consume(SSH_CATALOG),
  sshManagement: consume(SSH_MANAGEMENT),
  sshOperations: consume(SSH_OPERATIONS),
  commandsQuery: consume(COMMANDS_QUERY_CONTRACT),
  commandsInvocations: consume(COMMANDS_INVOCATIONS_CONTRACT),
  appearance: consume(APPLICATION_APPEARANCE_CONTRACT),
  composerDrafts: consume(COMPOSER_DRAFTS_CONTRACT),
  composerQuery: consume(COMPOSER_QUERY_CONTRACT),
  composerOperations: consume(COMPOSER_OPERATIONS_CONTRACT),
  notificationsQuery: consume(NOTIFICATIONS_QUERY),
  notificationsManagement: consume(NOTIFICATIONS_MANAGEMENT),
  skills: consume(SKILL_CATALOG_CONTRACT),
  skillManagement: consume(SKILL_MANAGEMENT_CONTRACT),
  updateQuery: consume(APP_UPDATE_QUERY_CONTRACT),
  updateOperations: consume(APP_UPDATE_OPERATIONS_CONTRACT),
  pluginCatalog: consume(PLUGIN_CATALOG_CONTRACT),
  pluginConfiguration: consume(PLUGIN_CONFIGURATION_CONTRACT),
  pluginManagement: consume(PLUGIN_MANAGEMENT_CONTRACT),
  pluginAssets: consume(PLUGIN_ASSETS_CONTRACT),
  platformInteractions: consume(PLATFORM_INTERACTIONS_CONTRACT),
  platformTasks: consume(PLATFORM_TASKS_CONTRACT),
  userSession: consume(USER_ACCOUNTS_SESSION_CONTRACT),
  userAuthentication: consume(USER_ACCOUNTS_AUTHENTICATION_CONTRACT),
  executors: consume(EXECUTOR_CATALOG_CONTRACT),
  projects: consume(PROJECT_CATALOG_CONTRACT),
  projectOperations: consume(PROJECT_OPERATIONS_CONTRACT),
  workflowQuery: consume(workflow.CONVERSATION_WORKFLOW_QUERY),
  workflowWrite: consume(workflow.CONVERSATION_WORKFLOW_WRITE),
  workflowQueue: consume(workflow.CONVERSATION_WORKFLOW_QUEUE),
  runsQuery: consume(runs.RUN_EXECUTION_QUERY),
  runsCommands: consume(runs.RUN_EXECUTION_COMMANDS),
  runsControl: consume(runs.RUN_EXECUTION_CONTROL),
  runsManagement: consume(runs.RUN_EXECUTION_MANAGEMENT),
  history: consume(HISTORY_SEARCH_CONTRACT),
  localCatalog: consume(LOCAL_EMBEDDINGS_CATALOG_CONTRACT),
  localOperations: consume(LOCAL_EMBEDDINGS_OPERATIONS_CONTRACT),
  profiles: consume(models.MODEL_PROFILES_CONTRACT),
  modelOperations: consume(models.MODEL_OPERATIONS_CONTRACT),
  modelCatalog: consume(models.MODEL_CATALOG_CONTRACT),
  modelSelection: consume(models.MODEL_SELECTION_CONTRACT),
  modelEndpoints: consume(MODEL_ENDPOINT_SELECTION_CONTRACT),
  modelEndpointProvider: consume(MODEL_ENDPOINT_CONTRACT),
  accounts: consume(accounts.MODEL_ACCOUNTS_CONTRACT),
  accountOperations: consume(accounts.MODEL_ACCOUNT_OPERATIONS_CONTRACT),
  accountLogin: consume(accounts.MODEL_ACCOUNT_LOGIN_CONTRACT),
  connections: consume(cli.MODEL_CLI_CATALOG_CONTRACT),
  connectionOperations: consume(cli.MODEL_CLI_OPERATIONS_CONTRACT),
  attachments: consume(attachments.ATTACHMENT_CONTENT_CONTRACT),
  attachmentCatalog: consume(attachments.ATTACHMENT_CATALOG_CONTRACT),
  attachmentUploads: consume(attachments.ATTACHMENT_UPLOADS_CONTRACT),
  attachmentImports: consume(attachments.ATTACHMENT_IMPORTS_CONTRACT),
  materialsRead: consume(attachments.ATTACHMENT_MATERIALS_READ_CONTRACT),
  materialsWrite: consume(attachments.ATTACHMENT_MATERIALS_WRITE_CONTRACT),
  toolsCatalog: consume(tools.AGENT_TOOLS_CATALOG_CONTRACT),
  toolsManagement: consume(tools.AGENT_TOOLS_MANAGEMENT_CONTRACT),
  connectors: consume(connectors.CONNECTOR_CATALOG_CONTRACT),
  connectorOperations: consume(connectors.CONNECTOR_OPERATIONS_CONTRACT),
  connectorOauth: consume(connectors.CONNECTOR_OAUTH_CONTRACT),
  connectorConfigurationRead: consume(
    connectors.CONNECTOR_CONFIGURATION_READ_CONTRACT,
  ),
} as const;
