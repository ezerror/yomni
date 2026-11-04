import { domainProjectId } from "../../scope";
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
  let uiGeneration = 0;
  let toolsGeneration = 0;
  let toolsPending = false;
  let toolsLoaded = false;
  let attempts = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const runUi = () => {
    const version = ++uiGeneration;
    clearTimeout(timer);
    timer = undefined;
    void options
      .loadUi()
      .then((value) => {
        if (!active || version !== uiGeneration) return;
        attempts = 0;
        options.ui(value);
        options.error("");
      })
      .catch(() => {
        if (!active || version !== uiGeneration) return;
        options.error(
          "插件入口加载失败，请重试 / Unable to load plugin entries. Retry.",
        );
        if (attempts < 3) timer = setTimeout(runUi, 250 * 2 ** attempts++);
      });
  };
  const runTools = () => {
    const version = ++toolsGeneration;
    toolsPending = true;
    toolsLoaded = false;
    void options
      .loadTools()
      .then((value) => {
        if (!active || version !== toolsGeneration) return;
        toolsLoaded = true;
        options.tools(value);
      })
      .catch(() => {
        if (active && version === toolsGeneration) options.toolsError?.();
      })
      .finally(() => {
        if (version === toolsGeneration) toolsPending = false;
      });
  };
  const refreshUi = () => {
    if (!active) return;
    attempts = 0;
    runUi();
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
      if (active && !toolsPending && !toolsLoaded) runTools();
    },
    dispose() {
      active = false;
      uiGeneration++;
      toolsGeneration++;
      clearTimeout(timer);
    },
  };
}
