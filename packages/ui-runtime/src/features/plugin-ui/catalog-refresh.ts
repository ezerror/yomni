import { domainProjectId } from "../../scope";
import { createLatestRefresh } from "../../latest-refresh";
/** A conversation from the previous project must never accompany the next project. */
export function scopedUiSession(
  projectId: string,
  conversation?: { id: string; projectId?: string } | null,
): string {
  return conversation && conversation.projectId === domainProjectId(projectId)
    ? conversation.id
    : "";
}

/** Independent catalog requests: an unrelated tool-list error cannot erase UI entries. */
export function createCatalogRefresh<T, U>(options: {
  loadUi(): Promise<T>;
  loadTools(): Promise<U>;
  ui(value: T): void;
  tools(value: U): void;
  toolsError?(): void;
  error(message: string): void;
}) {
  let active = true;
  let toolsLoaded = false;
  let attempts = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const uiRefresh = createLatestRefresh(async (isCurrent) => {
    try {
      const value = await options.loadUi();
      if (!active || !isCurrent()) return;
      attempts = 0;
      options.ui(value);
      options.error("");
    } catch {
      if (!active || !isCurrent()) return;
      options.error(
        "插件入口加载失败，请重试 / Unable to load plugin entries. Retry.",
      );
      if (attempts < 3)
        timer = setTimeout(
          () => void uiRefresh.refresh(),
          250 * 2 ** attempts++,
        );
    }
  });
  const toolsRefresh = createLatestRefresh(async (isCurrent) => {
    try {
      const value = await options.loadTools();
      if (!active || !isCurrent()) return;
      toolsLoaded = true;
      options.tools(value);
    } catch {
      if (active && isCurrent()) options.toolsError?.();
    }
  });
  const runTools = () => {
    toolsLoaded = false;
    void toolsRefresh.refresh();
  };
  const refreshUi = () => {
    if (!active) return;
    attempts = 0;
    clearTimeout(timer);
    timer = undefined;
    void uiRefresh.refresh();
  };
  return {
    refresh() {
      if (active) {
        refreshUi();
        runTools();
      }
    },
    refreshUi,
    refreshTools() {
      if (active) runTools();
    },
    ensureTools() {
      if (active && !toolsRefresh.pending && !toolsLoaded) runTools();
    },
    dispose() {
      active = false;
      uiRefresh.dispose();
      toolsRefresh.dispose();
      clearTimeout(timer);
    },
  };
}
