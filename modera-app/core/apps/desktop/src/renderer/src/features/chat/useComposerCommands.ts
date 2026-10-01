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
  const [index, setIndex] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const open = input.startsWith("/") && dismissed !== input;
  useEffect(() => {
    if (!open) return;
    let active = true;
    void window.modera.composer.list(projectId).then(items => { if (active) setPlugins(items); }).catch(() => { if (active) setPlugins([]); });
    return () => { active = false; };
  }, [projectId, open]);
  useEffect(() => { setIndex(0); setDismissed(null); }, [input]);
  return { plugins, index, setIndex, open, recent, remember, dismiss: () => setDismissed(input) };
}
