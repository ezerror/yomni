import { useEffect, useState } from "react";
import type { ComposerContributionDescriptor } from "@modera/contracts";

export function useComposerCommands(projectId: string, input: string) {
  const [recent, setRecent] = useState<string[]>(() => {
    try { const value = JSON.parse(localStorage.getItem("modera.composer.recentCommands") ?? "[]"); return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, 20) : []; }
    catch { return []; }
  });
  const remember = (id: string) => {
    setRecent(current => {
      const next = [id, ...current.filter(item => item !== id)].slice(0, 20);
      try { localStorage.setItem("modera.composer.recentCommands", JSON.stringify(next)); } catch { /* Preserve the in-session history. */ }
      return next;
    });
  };
  const [plugins, setPlugins] = useState<readonly (ComposerContributionDescriptor & { owner: string })[]>([]);
  const [revision, setRevision] = useState(0);
  useEffect(() => { const changed = () => setRevision(value => value + 1); window.addEventListener("modera:composer-state", changed); return () => window.removeEventListener("modera:composer-state", changed); }, []);
  const [index, setIndex] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const open = input.startsWith("/") && dismissed !== input;
  useEffect(() => {
    if (!open) return;
    let active = true;
    void window.modera.composer.list(projectId).then(async items => {
      const configured = await Promise.all(items.map(async item => {
        if (!item.configurationUiId) return item;
        try { const view = await window.modera.plugins.uiRequest({ id: item.configurationUiId, projectId, sessionId: "", locale: document.documentElement.lang || "zh-CN" }); return view.badge ? { ...item, description: view.badge } : item; }
        catch { return item; }
      }));
      if (active) setPlugins(configured);
    }).catch(() => { if (active) setPlugins([]); });
    return () => { active = false; };
  }, [projectId, open, revision]);
  useEffect(() => { setIndex(0); setDismissed(null); }, [input]);
  return { plugins, index, setIndex, open, recent, remember, dismiss: () => setDismissed(input) };
}
