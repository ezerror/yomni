import { useState } from "react";
import { Box, File, FileDiff, Folder, Globe, Terminal } from "@modera/ui/icons";
import { PierreFileIcon } from "@modera/ui/files";
import type { PanelTab } from "./PanelProvider";

const icons = {
  box: Box,
  file: File,
  folder: Folder,
  globe: Globe,
  terminal: Terminal,
};

const panelIcons: Record<string, typeof Folder | undefined> = {
  "pal.file-manager.panel": Folder,
  "pal.git.panel": FileDiff,
};

export function PanelTabIcon({
  tab,
  launcher,
}: {
  tab: PanelTab;
  launcher?: { icon?: string; image?: string } | undefined;
}) {
  const [failedImage, setFailedImage] = useState<string>();
  const fileName =
    tab.id === "pal.file-manager.panel" ? tab.contentTitle : undefined;
  const PanelIcon = panelIcons[tab.id];
  const image =
    tab.icon || (fileName || PanelIcon ? undefined : launcher?.image);
  if (image && image !== failedImage) {
    return (
      <img
        draggable={false}
        src={image}
        width={16}
        height={16}
        alt=""
        referrerPolicy="no-referrer"
        onError={() => setFailedImage(image)}
      />
    );
  }
  if (fileName) {
    return <PierreFileIcon path={fileName} />;
  }
  if (PanelIcon) return <PanelIcon size={16} />;
  const fallback = tab.id.includes("terminal") ? "terminal" : "box";
  const name = launcher?.icon ?? fallback;
  const Icon = icons[name as keyof typeof icons] ?? Box;
  return <Icon size={16} />;
}
