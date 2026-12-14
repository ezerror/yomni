import type { ModelSelection } from "@yomni/contracts";

export interface ModelSettingsNavigation {
  currentModel?: ModelSelection | undefined;
  onCurrentModelChange?: ((selection: ModelSelection) => void) | undefined;
  initialPage?: string | undefined;
  onNavigateSettings?: ((section: string, page?: string) => void) | undefined;
}

interface ModelTarget {
  connectionId?: string;
  query?: string;
  filter?: string;
}

// Only the two settings sections interpret this opaque, in-memory page value.
function connectionPage(connectionId: string, query?: string, filter?: string) {
  const params = new URLSearchParams({ connectionId });
  if (query) params.set("query", query);
  if (filter && filter !== "all") params.set("filter", filter);
  return `connection?${params}`;
}

export { connectionPage as modelsPage, connectionPage as engineTarget };

export function modelTarget(page?: string): ModelTarget {
  if (!page?.startsWith("connection?")) return {};
  const params = new URLSearchParams(page.slice("connection".length));
  const connectionId = params.get("connectionId");
  if (!connectionId) return {};
  const query = params.get("query");
  const filter = params.get("filter");
  return {
    connectionId,
    ...(query && { query }),
    ...(filter && { filter }),
  };
}
