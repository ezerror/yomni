import { useComposerServices } from "../../services";
import { domainUiRequest } from "../../app/project-scope";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { useEffect, useState } from "react";
import type { ComposerContributionDescriptor } from "@yomni/contracts";

export function useComposerCommands(
  projectId: string,
  input: string,
  slashQuery: string | null,
) {
  const platform = useApplicationPlatform();
  const { services, scopedComposer, scopedPlugins, observePluginChanges } = useComposerServices();
  const [recent, setRecent] = useState<string[]>(() => {
    try {
      const value = JSON.parse(
        localStorage.getItem("yomni.composer.recentCommands") ?? "[]",
      );
      return Array.isArray(value)
        ? value
            .filter((item): item is string => typeof item === "string")
            .slice(0, 20)
        : [];
    } catch {
      return [];
    }
  });
  const remember = (id: string) => {
    setRecent((current) => {
      const next = [id, ...current.filter((item) => item !== id)].slice(0, 20);
      try {
        localStorage.setItem(
          "yomni.composer.recentCommands",
          JSON.stringify(next),
        );
      } catch {
        /* Preserve the in-session history. */
      }
      return next;
    });
  };
  const [plugins, setPlugins] = useState<
    readonly (ComposerContributionDescriptor & { owner: string })[]
  >([]);
  const [skills, setSkills] = useState<
    readonly {
      id: string;
      name: string;
      description: string;
      origin: "bundled" | "installed";
    }[]
  >([]);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const changed = () => setRevision((value) => value + 1);
    window.addEventListener("yomni.composer-state", changed);
    const unsubscribe = observePluginChanges(changed);
    return () => {
      window.removeEventListener("yomni.composer-state", changed);
      unsubscribe();
    };
  }, []);
  const [index, setIndex] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const open = slashQuery !== null && dismissed !== input;
  const hasArguments = /^\/\S+\s/.test(input);
  useEffect(() => {
    if (!open && !hasArguments) return;
    let active = true;
    void scopedComposer(projectId)
      .list()
      .then(async (items) => {
        const configured = await Promise.all(
          items.map(async (item) => {
            if (!item.configurationUiId) return item;
            try {
              const view = await platform.ui.uiRequest(
                domainUiRequest({
                  id: item.configurationUiId,
                  projectId,
                  sessionId: "",
                  locale: document.documentElement.lang || "zh-CN",
                }),
              );
              return view.badge ? { ...item, description: view.badge } : item;
            } catch {
              return item;
            }
          }),
        );
        if (active) setPlugins(configured);
      })
      .catch(() => {
        if (active) setPlugins([]);
      });
    void scopedPlugins(projectId, undefined)
      .list()
      .then((snapshot) => {
        if (active)
          setSkills(
            snapshot.plugins
              .filter(
                (plugin) =>
                  plugin.effectiveEnabled && plugin.state === "active",
              )
              .flatMap((plugin) =>
                plugin.skills.map((skill) => ({
                  id: skill.invocationId ?? skill.id,
                  name: skill.name,
                  description: skill.description,
                  origin: plugin.origin,
                })),
              ),
          );
      })
      .catch(() => {
        if (active) setSkills([]);
      });
    return () => {
      active = false;
    };
  }, [projectId, open, revision, hasArguments]);
  useEffect(() => {
    setIndex(0);
    setDismissed(null);
  }, [input]);
  return {
    plugins,
    skills,
    index,
    setIndex,
    open,
    recent,
    remember,
    dismiss: () => setDismissed(input),
  };
}
