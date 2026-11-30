import { useCallback, useState, type ReactNode } from "react";
import type { PluginUiDescriptor } from "@yomni/contracts";
import { PageTransition } from "@yomni/ui-runtime";

export const AUTOMATION_OVERVIEW_PAGE = "automation-overview";

interface WorkbenchPageRoute {
  workbench: string;
  resource?: string;
  descriptor?: PluginUiDescriptor;
  sessionId?: string;
  settings: string | null;
  settingsPage: string;
  settingsPresentation: "page" | "modal";
}

export function workbenchPageTarget(route: WorkbenchPageRoute): {
  kind:
    | "home"
    | "plugins"
    | "connectors"
    | "settings"
    | "workbench"
    | typeof AUTOMATION_OVERVIEW_PAGE;
  key: string;
} {
  if (route.settings !== null && route.settingsPresentation === "page")
    return {
      kind: "settings",
      key: JSON.stringify([
        "settings",
        route.settingsPage,
        route.sessionId ?? null,
      ]),
    };
  if (route.workbench === "plugins")
    return {
      kind: "plugins",
      key: JSON.stringify([
        "plugins",
        route.resource ?? null,
        route.sessionId ?? null,
      ]),
    };
  if (route.workbench === "connectors")
    return {
      kind: "connectors",
      key: JSON.stringify(["connectors", route.sessionId ?? null]),
    };
  if (route.workbench === AUTOMATION_OVERVIEW_PAGE)
    return { kind: AUTOMATION_OVERVIEW_PAGE, key: AUTOMATION_OVERVIEW_PAGE };
  if (
    route.descriptor &&
    route.descriptor.conversationView?.placement !== "workbench"
  )
    return {
      kind: "workbench",
      key: JSON.stringify([
        "workbench",
        route.descriptor.owner,
        route.descriptor.id,
        route.resource ?? null,
      ]),
    };
  return { kind: "home", key: "home" };
}

/** The native chat and panel dock keep one lifetime outside page preparation. */
export function WorkbenchPages({
  scopeKey,
  pageKey,
  page,
  modal,
  hidden,
  children,
}: {
  scopeKey: string;
  pageKey: string;
  page: ReactNode;
  modal?: ReactNode;
  hidden?: boolean;
  children: ReactNode;
}) {
  const [visible, setVisible] = useState({ scopeKey, pageKey: "home" });
  const visiblePage = visible.scopeKey === scopeKey ? visible.pageKey : pageKey;
  const reveal = useCallback(
    (key: string) =>
      setVisible((current) =>
        current.scopeKey === scopeKey && current.pageKey === key
          ? current
          : { scopeKey, pageKey: key },
      ),
    [scopeKey],
  );
  return (
    <>
      <div
        className="workbench-home"
        style={{ gridArea: "1 / 1" }}
        hidden={visiblePage !== "home" || hidden}
      >
        {children}
      </div>
      <PageTransition
        pageKey={pageKey}
        scopeKey={scopeKey}
        style={{ gridArea: "1 / 1", minWidth: 0 }}
        onVisibleChange={reveal}
      >
        {page}
      </PageTransition>
      {modal}
    </>
  );
}
