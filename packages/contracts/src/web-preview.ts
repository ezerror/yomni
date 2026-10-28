/** Context actions are authorized against a host-captured, single-use page/menu token. */
export const WEB_PREVIEW_CONTEXT_ACTIONS = [
  "back",
  "forward",
  "reload",
  "cut",
  "copy",
  "paste",
  "select-all",
  "open-link",
  "open-link-background",
  "external-link",
  "copy-link",
  "open-image",
  "copy-image",
  "copy-image-address",
  "inspect",
] as const;
export type WebPreviewContextAction =
  (typeof WEB_PREVIEW_CONTEXT_ACTIONS)[number];
export interface WebPreviewContextMenu {
  token: string;
  x: number;
  y: number;
  actions: { id: WebPreviewContextAction; enabled: boolean }[];
}
export interface WebPreviewOpenRequest {
  id: string;
  url: string;
  background: boolean;
}
export interface WebPreviewTab {
  id: string;
  url: string;
  title: string;
  loading: boolean;
  favicon?: string;
}
export interface WebPreviewState {
  annotations?:
    | {
        selecting?: "element" | "region";
        selection?: WebPreviewAnnotation;
        comments?: WebPreviewAnnotationComment[];
        focus?: boolean;
        markersVisible?: boolean | undefined;
        previewOriginal?: boolean | undefined;
      }
    | undefined;
  extensions?: WebPreviewExtension[] | undefined;
  extensionsAvailable?: boolean;
  extensionStorePrompt?:
    | {
        token: string;
        operation: "install" | "uninstall" | "enable";
        name: string;
        permissions: string[];
      }
    | undefined;
  contextMenu?: WebPreviewContextMenu;
  openRequests?: WebPreviewOpenRequest[];
  /** Present only in the response that consumes a queued new-tab request. */
  openRequest?: WebPreviewOpenRequest;
  zoomFactor?: number;
  activeTab?: string;
  tabs?: WebPreviewTab[];
  multipleTabs?: boolean;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  error: string;
}
export interface AnnotationStyleChange {
  property: string;
  previousValue: string;
  value: string;
}
export interface WebPreviewAnnotation {
  token: string;
  mode: "element" | "region";
  url: string;
  title: string;
  text: string;
  selector?: string;
  bounds: { x: number; y: number; width: number; height: number };
  screenshot: string;
  viewport?: { width: number; height: number };
  scroll?: { x: number; y: number };
  commentId?: string;
  comment?: string;
  styles?: Record<string, string>;
  styleChanges?: AnnotationStyleChange[];
}
export interface WebPreviewAnnotationComment extends WebPreviewAnnotation {
  id: string;
  number: number;
  comment: string;
}
export interface BrowserAnnotationMetadata {
  id: string;
  number: number;
  pageId: string;
  url: string;
  title: string;
  comment: string;
  mode: "element" | "region";
  selector?: string;
  text: string;
  context: string;
  bounds: { x: number; y: number; width: number; height: number };
}
export interface BrowserAnnotationAction {
  projectId: string;
  sessionId?: string | undefined;
  pageId: string;
  commentId: string;
  action: "edit" | "remove";
}
export interface WebPreviewExtension {
  id: string;
  name: string;
  version: string;
  enabled: boolean;
  loaded?: boolean;
  description?: string;
  permissions: string[];
  warning?: string;
  pinned?: boolean;
  icon?: string;
  hasPopup?: boolean;
  hasOptions?: boolean;
}
/** Host-captured browser context staged into the source conversation's draft. */
export interface BrowserAnnotationDraft {
  requestId: string;
  projectId: string;
  sessionId?: string;
  text?: string;
  attachment?: import("./session").Attachment;
  removeId?: string;
}
export type WebPreviewCommand =
  | { type: "annotation-start"; mode: "element" | "region" }
  | { type: "annotation-cancel" }
  | { type: "annotation-forget"; ids: string[] }
  | {
      type: "annotation-options";
      markersVisible?: boolean | undefined;
      previewOriginal?: boolean | undefined;
    }
  | { type: "annotation-style"; token: string; property: string; value: string }
  | { type: "annotation-submit"; token: string; comment: string }
  | { type: "annotation-dismiss" }
  | { type: "annotation-edit" | "annotation-remove"; id: string }
  | { type: "extension-list" }
  | { type: "extension-store-response"; token: string; confirmed: boolean }
  | {
      type: "extension-install";
      source: "directory" | "crx" | "store";
      id?: string | undefined;
    }
  | { type: "extension-enable"; id: string; enabled: boolean }
  | { type: "extension-pin"; id: string; pinned: boolean }
  | { type: "extension-remove"; id: string }
  | {
      type: "extension-open";
      id: string;
      options?: boolean | undefined;
      anchor?:
        | { x: number; y: number; width: number; height: number }
        | undefined;
    }
  | { type: "context-present"; token: string }
  | { type: "context-action"; token: string; action: WebPreviewContextAction }
  | { type: "context-dismiss"; token: string }
  | { type: "open-request"; id: string }
  | { type: "tab-create" }
  | { type: "tab-select" | "tab-close"; id: string }
  | { type: "tabs-mode"; multiple: boolean; resources?: string[] | undefined }
  | { type: "zoom"; factor: number }
  | {
      type: "find";
      text: string;
      forward?: boolean | undefined;
      next?: boolean | undefined;
    }
  | { type: "find-toolbar"; open: boolean; dark?: boolean | undefined }
  | {
      type: "device";
      enabled: boolean;
      width: number;
      height: number;
      mobile: boolean;
      scale: number;
    }
  | { type: "clear-data"; cookies: boolean; cache: boolean; downloads: boolean }
  | {
      type:
        | "clear-cache"
        | "clear-cookies"
        | "hard-reload"
        | "devtools"
        | "screenshot";
    }
  | { type: "navigate"; url: string }
  | { type: "back" | "forward" | "reload" | "stop" | "external" | "state" };
export interface WebPreviewApi {
  capture(): Promise<string>;
  command(command: WebPreviewCommand): Promise<WebPreviewState>;
  /** Rectangle relative to the plugin frontend, never the application window. */
  layout(bounds: {
    x: number;
    y: number;
    width: number;
    height: number;
    visible: boolean;
  }): Promise<void>;
  onChanged(listener: (state: WebPreviewState) => void): () => void;
}

/** Internal trusted-host presentation snapshot; never passed into remote pages. */
export interface BrowserGuestSnapshot {
  revision: number;
  pages: {
    id: string;
    src: string;
    partition: string;
    visible: boolean;
    fullscreen: boolean;
    backgroundColor?: string;
    bounds: { x: number; y: number; width: number; height: number };
  }[];
}
