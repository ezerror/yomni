import { WORKSPACE_BINDING_CONTRACT } from "@yomni/contracts/workspace-bindings";
import { USER_ACCOUNTS_SESSION_CONTRACT } from "@yomni/contracts/user-accounts";
import { PROJECT_CATALOG_CONTRACT } from "@yomni/contracts/projects";
import { WORKSPACE_RESOURCES_CONTRACT, CONVERSATION_FOLDERS_CONTRACT, CONVERSATION_FOLDERS_READ } from "@yomni/contracts/workspace-resources";
import { WORKTREE_CATALOG_CONTRACT } from "@yomni/contracts/worktrees";
import type { PluginSource } from "@yomni/plugin-host";
import {
  CONVERSATION_WORKFLOW_QUERY,
  CONVERSATION_WORKFLOW_WRITE,
  CONVERSATION_WORKFLOW_RUNS,
  CONVERSATION_WORKFLOW_QUEUE,
} from "@yomni/contracts/conversation-workflow";
import {
  ATTACHMENT_CONTENT_CONTRACT,
  ATTACHMENT_CATALOG_CONTRACT,
  ATTACHMENT_UPLOADS_CONTRACT,
  ATTACHMENT_IMPORTS_CONTRACT,
  ATTACHMENT_MATERIALS_READ_CONTRACT,
  ATTACHMENT_MATERIALS_WRITE_CONTRACT,
} from "@yomni/contracts/attachments";
import {
  RUN_JOURNAL_QUERY,
  RUN_JOURNAL_WRITE,
} from "@yomni/contracts/run-state";
import {
  MODEL_PROFILES_CONTRACT,
  MODEL_OPERATIONS_CONTRACT,
  MODEL_CATALOG_CONTRACT,
  MODEL_SELECTION_CONTRACT,
} from "@yomni/contracts/model-profiles";
import {
  MODEL_ENDPOINT_SELECTION_CONTRACT,
  MODEL_ENDPOINT_CONTRACT,
} from "@yomni/contracts/model-endpoint";
import { MODEL_CLI_RUNTIME_CONTRACT } from "@yomni/contracts/model-cli";
import { MODEL_INFERENCE_CONTRACT } from "@yomni/contracts/model-inference";
import {
  MODEL_ACCOUNTS_CONTRACT,
  MODEL_ACCOUNT_OPERATIONS_CONTRACT,
  MODEL_ACCOUNT_LOGIN_CONTRACT,
} from "@yomni/contracts/model-accounts";
import {
  LOCAL_EMBEDDINGS_CATALOG_CONTRACT,
  LOCAL_EMBEDDINGS_OPERATIONS_CONTRACT,
} from "@yomni/contracts/local-embeddings";

export const DESKTOP_DATA_OWNER = "yomni.desktop-data-client";
export const DESKTOP_WORKSPACE_OWNER = "yomni.desktop-workspace-client";
export const DESKTOP_CONTENT_OWNER = "yomni.desktop-content-client";

/** Declared native presentation clients; persistence and application rules belong to their providers. */
export const desktopDataSource: PluginSource = {
  manifest: {
    id: DESKTOP_DATA_OWNER,
    name: "Desktop conversation clients",
    apiVersion: 1,
    version: "1.0.0",
    main: "embedded",
    permissions: [
      "yomni.conversation-workflow.read",
      "yomni.conversation-workflow.write",
      "yomni.run-state.read",
      "yomni.run-state.write",
    ],
    declarations: {},
    consumes: {
      workflowQuery: { ...CONVERSATION_WORKFLOW_QUERY, autoBind: true },
      workflowWrite: { ...CONVERSATION_WORKFLOW_WRITE, autoBind: true },
      workflowRuns: { ...CONVERSATION_WORKFLOW_RUNS, autoBind: true },
      workflowQueue: { ...CONVERSATION_WORKFLOW_QUEUE, autoBind: true },
      journalQuery: { ...RUN_JOURNAL_QUERY, autoBind: true },
      journalWrite: { ...RUN_JOURNAL_WRITE, autoBind: true },
    },
  },
  load: async () => ({ activate: async () => ({}) }),
};

/** A missing attachment provider must not revoke workspace or conversation clients. */
export const desktopWorkspaceSource: PluginSource = {
  manifest: {
    id: DESKTOP_WORKSPACE_OWNER,
    name: "Desktop workspace client",
    apiVersion: 1,
    version: "1.0.0",
    main: "embedded",
    permissions: [
      "yomni.app-workspaces.read",
      "yomni.app-workspaces.write",
      "yomni.user-accounts.read",
      CONVERSATION_FOLDERS_READ,
      "yomni.app-projects.read",
      "yomni.workspace-resources.manage",
      "yomni.worktrees.read",
      "yomni.fs.read",
      "yomni.process.spawn",
      "yomni.storage.read",
    ],
    optionalPermissions: [
      "yomni.user-accounts.read",
      "yomni.app-projects.read",
      CONVERSATION_FOLDERS_READ,
      "yomni.workspace-resources.manage",
      "yomni.worktrees.read",
      "yomni.fs.read",
      "yomni.process.spawn",
      "yomni.storage.read",
    ],
    declarations: {},
    consumes: {
      workspaceBindings: { ...WORKSPACE_BINDING_CONTRACT, autoBind: true },
      accountSession: {
        ...USER_ACCOUNTS_SESSION_CONTRACT,
        autoBind: true,
        optional: true,
        bindingMode: "dynamic",
      },
      conversationFolders: {...CONVERSATION_FOLDERS_CONTRACT, autoBind:true, optional:true, bindingMode:"dynamic"},
      projects: {
        ...PROJECT_CATALOG_CONTRACT,
        autoBind: true,
        optional: true,
        bindingMode: "dynamic",
      },
      workspaceResources: {
        ...WORKSPACE_RESOURCES_CONTRACT,
        autoBind: true,
        optional: true,
        bindingMode: "dynamic",
      },
      worktreeCatalog: {
        ...WORKTREE_CATALOG_CONTRACT,
        autoBind: true,
        optional: true,
        bindingMode: "dynamic",
      },
    },
  },
  load: async () => ({ activate: async () => ({}) }),
};
export const desktopContentSource: PluginSource = {
  manifest: {
    id: DESKTOP_CONTENT_OWNER,
    name: "Desktop attachment client",
    apiVersion: 1,
    version: "1.0.0",
    main: "embedded",
    permissions: ["yomni.fs.read", "yomni.fs.write"],
    declarations: {},
    consumes: {
      attachmentContent: { ...ATTACHMENT_CONTENT_CONTRACT, autoBind: true },
      attachmentCatalog: { ...ATTACHMENT_CATALOG_CONTRACT, autoBind: true },
      attachmentUploads: { ...ATTACHMENT_UPLOADS_CONTRACT, autoBind: true },
      attachmentImports: { ...ATTACHMENT_IMPORTS_CONTRACT, autoBind: true },
      attachmentMaterialsRead: {
        ...ATTACHMENT_MATERIALS_READ_CONTRACT,
        autoBind: true,
      },
      attachmentMaterialsWrite: {
        ...ATTACHMENT_MATERIALS_WRITE_CONTRACT,
        autoBind: true,
      },
    },
  },
  load: async () => ({ activate: async () => ({}) }),
};
export const desktopDataSources = [
  desktopDataSource,
  desktopWorkspaceSource,
  desktopContentSource,
];

export const DESKTOP_MODELS_OWNER = "yomni.desktop-models-client";
export const desktopModelsSource: PluginSource = {
  manifest: {
    id: DESKTOP_MODELS_OWNER,
    name: "Desktop model client",
    apiVersion: 1,
    version: "1.0.0",
    main: "embedded",
    declarations: {},
    permissions: [
      "yomni.models.read",
      "yomni.models.write",
      "yomni.models.use",
      "yomni.models.generate",
      "yomni.process.spawn",
    ],
    consumes: {
      profiles: { ...MODEL_PROFILES_CONTRACT, autoBind: true },
      operations: { ...MODEL_OPERATIONS_CONTRACT, autoBind: true },
      catalog: { ...MODEL_CATALOG_CONTRACT, autoBind: true },
      selection: { ...MODEL_SELECTION_CONTRACT, autoBind: true },
      endpoints: { ...MODEL_ENDPOINT_SELECTION_CONTRACT, autoBind: true },
      modelEndpoints: {
        ...MODEL_ENDPOINT_CONTRACT,
        autoBind: true,
        optional: true,
        bindingMode: "dynamic",
      },
      modelCli: {
        ...MODEL_CLI_RUNTIME_CONTRACT,
        autoBind: true,
        optional: true,
        bindingMode: "dynamic",
      },
      modelInference: {
        ...MODEL_INFERENCE_CONTRACT,
        autoBind: true,
        optional: true,
        bindingMode: "dynamic",
      },
      localCatalog: {
        ...LOCAL_EMBEDDINGS_CATALOG_CONTRACT,
        autoBind: true,
        optional: true,
        bindingMode: "dynamic",
      },
      localOperations: {
        ...LOCAL_EMBEDDINGS_OPERATIONS_CONTRACT,
        autoBind: true,
        optional: true,
        bindingMode: "dynamic",
      },
    },
  },
  load: async () => ({ activate: async () => ({}) }),
};
export const DESKTOP_ACCOUNTS_OWNER = "yomni.desktop-model-accounts-client";
export const desktopAccountsSource: PluginSource = {
  manifest: {
    id: DESKTOP_ACCOUNTS_OWNER,
    name: "Desktop model accounts client",
    apiVersion: 1,
    version: "1.0.0",
    main: "embedded",
    declarations: {},
    permissions: ["yomni.model-accounts.read", "yomni.model-accounts.write"],
    consumes: {
      catalog: { ...MODEL_ACCOUNTS_CONTRACT, autoBind: true },
      operations: { ...MODEL_ACCOUNT_OPERATIONS_CONTRACT, autoBind: true },
      login: { ...MODEL_ACCOUNT_LOGIN_CONTRACT, autoBind: true },
    },
  },
  load: async () => ({ activate: async () => ({}) }),
};
