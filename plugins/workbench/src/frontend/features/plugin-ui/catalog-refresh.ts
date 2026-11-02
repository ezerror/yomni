import { domainProjectId } from "../../app/project-scope";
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
  let generation = 0;
  let attempts = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    const version = ++generation;
    clearTimeout(timer);
    timer = undefined;
    void options
      .loadUi()
      .then((value) => {
        if (!active || version !== generation) return;
        attempts = 0;
        options.ui(value);
        options.error("");
      })
      .catch(() => {
        if (!active || version !== generation) return;
        options.error(
          "插件入口加载失败，请重试 / Unable to load plugin entries. Retry.",
        );
        if (attempts < 3) timer = setTimeout(run, 250 * 2 ** attempts++);
      });
    void options
      .loadTools()
      .then((value) => {
        if (active && version === generation) options.tools(value);
      })
      .catch(() => {
        if (active && version === generation) options.toolsError?.();
      });
  };
  return {
    refresh() {
      if (active) {
        attempts = 0;
        run();
      }
    },
    dispose() {
      active = false;
      generation++;
      clearTimeout(timer);
    },
  };
}
