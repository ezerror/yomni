import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import type { PluginUiDescriptor, PluginUiView } from "@yomni/contracts";
import { PluginAudioInput } from "../ui/features/plugin-ui/PluginAudioInput";

const audio = vi.hoisted(() => ({
  locale: "en", view: null as PluginUiView | null, error: "", click: () => {},
  capture: vi.fn(), prepare: vi.fn(), retry: vi.fn(),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({
  i18n: { language: audio.locale },
  t: (_key: string, fallback: string) => audio.locale === "zh-CN" ? "重新加载语音输入" : fallback,
}) }));
vi.mock("@yomni/ui-runtime", () => ({
  usePluginUi: () => ({ projectId: "p", sessionId: "s" }),
  usePluginView: () => ({ view: audio.view, error: audio.error, retry: audio.retry, executeCommand: audio.prepare }),
}));
vi.mock("../ui/services", () => ({ useComposerServices: () => ({}) }));
vi.mock("@yomni/plugin-sdk/composer-ui", () => ({ useComposerDrafts: () => ({}), composerDraftKey: () => "draft" }));
vi.mock("../ui/features/plugin-ui/audio-recording", () => ({ captureAudio: audio.capture }));
vi.mock("@yomni/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactElement<{ onClick: () => void }> }) => {
    audio.click = children.props.onClick;
    return children;
  },
}));
vi.mock("../ui/features/plugin-ui/PluginAudioFeedback", () => ({
  PluginAudioFeedback: ({ label, error }: { label: string; error: string }) => label + " " + error,
}));
const render = () => renderToStaticMarkup(createElement(PluginAudioInput, {
  descriptor: { id: "fixture.audio", audioInput: { contributionId: "test", prepareCommand: "prepare" } } as PluginUiDescriptor,
  disabled: false,
}));
beforeEach(() => {
  vi.clearAllMocks();
  audio.locale = "en";
  audio.view = null;
  audio.error = "";
});

it.each([["en", "Reload voice input"], ["zh-CN", "重新加载语音输入"]])(
  "retries the background view without opening the microphone or preparing a provider (%s)", (locale, label) => {
    audio.locale = locale!;
    audio.error = "Error invoking remote method 'plugins:ui-request': private path";
    const html = render();
    expect(html).not.toMatch(/Voice input failed|语音输入失败|private path|plugins:ui-request|disabled=""/);
    expect(html).toContain(label);
    audio.click();
    expect(audio.retry).toHaveBeenCalledOnce();
    expect(audio.prepare).not.toHaveBeenCalled();
    expect(audio.capture).not.toHaveBeenCalled();
  },
);

it("keeps actual provider failures actionable without using a microphone", () => {
  audio.view = { children: [], audioInput: { ready: false, error: "Voice model could not be downloaded" } };
  const html = render();
  expect(html).toContain("Voice model could not be downloaded");
  expect(html).toContain("Retry voice preparation");
  audio.click();
  expect(audio.prepare).toHaveBeenCalledWith("prepare", {});
  expect(audio.capture).not.toHaveBeenCalled();
});
