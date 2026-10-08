import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, PopoverMorph } from "@modera/ui";
import { Settings } from "lucide-react";
import type { ComposerContributionDescriptor, PluginUiView } from "@modera/contracts";
import { usePluginUi } from "./PluginUiProvider";
import { PluginView } from "./PluginView";

/** Generic project environment controls. Repository policy lives in plugins. */
export function ComposerEnvironment({ projectId, sessionId = "", disabled }: { projectId: string; sessionId?: string; disabled: boolean }) {
  const { i18n } = useTranslation();
  const { revisions } = usePluginUi();
  const [items, setItems] = useState<readonly ComposerContributionDescriptor[]>([]);
  const [open, setOpen] = useState(false);
  const [views, setViews] = useState<Record<string, PluginUiView>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const anchor = useRef<HTMLButtonElement>(null);
  const generation = useRef(0);
  useEffect(() => {
    const version = ++generation.current;
    const load = async () => {
      try {
        const contributions = (await window.modera.composer.list(projectId)).filter(item => item.configurationUiId);
        const pairs = await Promise.all(contributions.map(async item => [item.id, await window.modera.plugins.uiRequest({ id: item.configurationUiId!, projectId, sessionId, locale: i18n.language })] as const));
        if (version === generation.current) { setItems(contributions); setViews(Object.fromEntries(pairs)); }
      } catch (cause) { if (version === generation.current) setError(String(cause)); }
    };
    void load();
    const configure = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (items.some(item => item.configurationUiId === id)) setOpen(true);
      void load();
    };
    window.addEventListener("modera:composer-configure", configure);
    return () => { ++generation.current; window.removeEventListener("modera:composer-configure", configure); };
  }, [projectId, sessionId, i18n.language, revisions, items.map(item => item.id).join(",")]);
  if (!items.length) return null;
  return <>
    <Button size="icon" variant="quiet" ref={anchor} title={i18n.language.startsWith("zh") ? "配置本地环境" : "Configure local environment"} aria-expanded={open} disabled={disabled} onClick={() => setOpen(value => !value)}><Settings size={15} /></Button>
    <PopoverMorph open={open} onOpenChange={setOpen} anchor={anchor.current} className="composer-environment-popover">
      <div className="composer-environment" style={{ boxSizing: "border-box", width: "100%", maxHeight: "65vh", overflowY: "auto", padding: 12 }}>
        <strong>{i18n.language.startsWith("zh") ? "配置本地环境" : "Configure local environment"}</strong>
        {error && <p role="alert">{error}</p>}
        {items.map(item => <section key={item.id} aria-label={item.title}>
          {views[item.id] && <PluginView nodes={views[item.id]!.children} busy={busy || disabled} act={async (id, value) => {
            if (busy || disabled) return false;
            setBusy(true); setError("");
            try {
              const view = await window.modera.plugins.uiRequest({ id: item.configurationUiId!, projectId, sessionId, locale: i18n.language, action: { id, ...(value !== undefined ? { value } : {}) } });
              setViews(current => ({ ...current, [item.id]: view }));
              window.dispatchEvent(new Event("modera:composer-state"));
              return true;
            } catch (cause) { setError(String(cause)); return false; }
            finally { setBusy(false); }
          }} />}
        </section>)}
      </div>
    </PopoverMorph>
  </>;
}
