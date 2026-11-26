import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { CommandMenuDialog } from "@yomni/ui/command-menu";
import { parseFileReference } from "@yomni/ui/files";
import { FileText } from "@yomni/ui/icons";
import {
  panelFileKey,
  panelFileTarget,
  usePanels,
  usePluginUi,
} from "@yomni/ui-runtime";

type Match = { path: string; tabKey?: string };
const fileSearchCommand = "yomni.file-manager.search";

export function QuickOpenFiles({
  projectId,
  sessionId,
  onClose,
}: {
  projectId: string;
  sessionId: string;
  onClose: () => void;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const platform = useApplicationPlatform();
  const panels = usePanels();
  const { descriptors, actions, resolveProjectId } = usePluginUi();
  const searchPanel = descriptors.find((item) =>
    item.accepts === "file" && item.commands?.includes(fileSearchCommand)
  )?.id;
  const domainProject = resolveProjectId(projectId);
  const [root, setRoot] = useState<string>();
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ needle: string; paths: string[] }>();
  const [failed, setFailed] = useState(false);
  const parsed = parseFileReference(query.trim());
  const location = parsed?.line ? parsed : undefined;
  const needle = (location?.path ?? query.trim()).replace(/^\.\//, "");
  const normalized = needle.replace(/\\/g, "/").toLocaleLowerCase();

  useEffect(() => {
    let active = true;
    void actions.resolveWorkspace(projectId, sessionId)
      .then(({ path }) => {
        if (active) {
          setRoot(path);
          setFailed(!path);
        }
      })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [actions, projectId, sessionId]);

  useEffect(() => {
    if (!root || !searchPanel || !needle || needle.length > 200) return;
    let active = true;
    setFailed(false);
    const timer = window.setTimeout(() => {
      void platform.ui.uiCommand(
        { id: searchPanel, ...(domainProject ? { projectId: domainProject } : {}), sessionId, locale: i18n.language },
        fileSearchCommand,
        { query: needle },
      ).then((value) => {
        if (!active) return;
        const entries = (value as { result?: { entries?: { path: string }[] } })?.result?.entries;
        setResult({ needle, paths: (entries ?? []).slice(0, 40).map((entry) => entry.path) });
      }).catch(() => {
        if (active) setFailed(true);
      });
    }, 180);
    return () => { active = false; window.clearTimeout(timer); };
  }, [root, searchPanel, needle, domainProject, sessionId, platform, i18n.language]);

  const matches = new Map<string, Match>();
  const filePanels = new Set(descriptors.filter((item) => item.accepts === "file").map((item) => item.id));
  for (const tab of panels.tabs) {
    if (tab.sessionId !== sessionId || !filePanels.has(tab.id)) continue;
    const target = panelFileTarget(tab.resource);
    if (!target || !target.path.replace(/\\/g, "/").toLocaleLowerCase().includes(normalized))
      continue;
    // A file panel can navigate internally. Only focus it as an exact open
    // match when the visible editor still corresponds to the resource.
    if (tab.contentTitle && tab.contentTitle !== target.path.split(/[\\/]/).at(-1))
      continue;
    const key = panelFileKey(target.path, root);
    if (!matches.has(key) || tab.key === panels.active)
      matches.set(key, { path: target.path, tabKey: tab.key });
  }
  if (result?.needle === needle) {
    for (const path of result.paths) {
      const key = panelFileKey(path, root);
      if (!matches.has(key)) matches.set(key, { path });
    }
  }
  const items = [...matches].map(([id, match]) => {
    const parts = match.path.replace(/\\/g, "/").split("/");
    const label = parts.pop() ?? match.path;
    return {
      id,
      label,
      description: parts.join("/"),
      group: match.tabKey
        ? zh ? "已打开" : "Open files"
        : zh ? "工作区文件" : "Workspace files",
      icon: <FileText size={16} />,
    };
  });
  const emptyLabel = needle.length > 200
    ? zh ? "请输入较短的文件名或路径" : "Enter a shorter file name or path"
    : failed || (root && !searchPanel)
      ? zh ? "当前工作区的文件搜索不可用" : "File search is unavailable in this workspace"
    : needle && result?.needle !== needle
      ? zh ? "正在搜索文件…" : "Searching files…"
      : needle
        ? zh ? "没有匹配的文件" : "No matching files"
        : zh ? "输入文件名或路径" : "Type a file name or path";
  return (
    <CommandMenuDialog
      open
      title={zh ? "快速打开文件" : "Quick open file"}
      onOpenChange={(open) => { if (!open) onClose(); }}
      items={items}
      filterItems={false}
      onQueryChange={setQuery}
      placeholder={zh ? "搜索文件，可附加 :行号" : "Search files, optionally with :line"}
      emptyLabel={emptyLabel}
      selectLabel={zh ? "选择" : "Select"}
      closeLabel={zh ? "关闭" : "Close"}
      onSelect={({ id, label }) => {
        const match = matches.get(id);
        if (!match) return;
        const tab = panels.tabs.find((item) => item.key === match.tabKey);
        if (tab) {
          if (location) {
            panels.open(tab.id, tab.title, JSON.stringify({
              ...location,
              path: match.path,
              navigationId: crypto.randomUUID(),
            }));
          } else {
            panels.select(tab.key);
          }
          return;
        }
        panels.openFile(match.path, label, location);
      }}
    />
  );
}
