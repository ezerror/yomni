import { FileDiff, Folder } from "@modera/ui/icons";

/** Shared identity icons for panel launchers and tabs. */
export const panelIcons: Record<string, typeof Folder | undefined> = {
  "pal.file-manager.panel": Folder,
  "pal.git.panel": FileDiff,
};
