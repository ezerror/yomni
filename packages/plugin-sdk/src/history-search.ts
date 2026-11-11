import type { ServiceCallScope, ServiceHandle } from "@yomni/contracts/plugin";
import type { HistorySearchPage } from "@yomni/contracts/history-search";
export * from "@yomni/contracts/history-search";

export class HistorySearchClient {
  constructor(private readonly handle: ServiceHandle) {}
  search(
    projectId: string | undefined,
    query: string,
    offset = 0,
    scope?: ServiceCallScope,
  ): Promise<HistorySearchPage | null> {
    return this.handle.call(
      "search",
      { ...(projectId === undefined ? {} : { projectId }), query, offset },
      scope,
    ) as Promise<HistorySearchPage | null>;
  }
}
