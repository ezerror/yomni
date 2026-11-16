import type {
  PluginUiRequest,
  PluginUiView,
  PluginUiDescriptor,
} from "./plugin-ui";
import type { PluginSettingsRequest } from "./plugin-settings";

export const UI_FRAMES_CONTRACT = {
  contract: "yomni.platform.ui-frames",
  apiVersion: 1,
} as const;
export const UI_FRAMES_READ_PERMISSION = "yomni.ui-frames.read";
export const UI_FRAMES_WRITE_PERMISSION = "yomni.ui-frames.write";

/** A snapshot of a real window-bound UI mount; application owners interpret its data. */
export interface PluginUiFrameSnapshot {
  readonly owner: string;
  readonly scope: { readonly projectId?: string; readonly sessionId?: string };
  readonly request: PluginUiRequest | PluginSettingsRequest;
  readonly visible: boolean;
  readonly bindings: Readonly<Record<string, unknown>>;
  readonly descriptor?: PluginUiDescriptor;
  readonly view: PluginUiView;
}

/** Actual native resource bindings; consumers decide their own domain policy. */
export interface NativeUiBinding {
  readonly owner: string;
  readonly capability: string;
  readonly sessionId?: string;
  readonly projectId?: string;
}

export const UI_NATIVE_BINDINGS_CONTRACT = {
  contract: "yomni.platform.ui-native-bindings",
  apiVersion: 1,
  transport: "clone",
} as const;
