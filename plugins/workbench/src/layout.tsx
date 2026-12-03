import { useEffect, type ReactNode } from "react";
import type { ApplicationLayoutRegions } from "@yomni/contracts/application-ui";
import { ChatApp } from "@yomni/ui/chat";
import { Sidebar } from "./frontend/app/Sidebar";

export type ApplicationLayoutProps = ApplicationLayoutRegions<ReactNode> & {
  onMounted?: (() => void) | undefined;
  renderStatusBar: (
    scope: NonNullable<ApplicationLayoutRegions["statusBar"]>,
  ) => ReactNode;
};

/** Window geometry and regions only; each contribution owns the content it supplies. */
export function Layout({
  onMounted,
  sidebar,
  main,
  navigation,
  header,
  right,
  bottom,
  overlay,
  statusBar,
  renderStatusBar,
  sidebarWidth,
  className,
  navigationMerged,
  navigationDocked,
}: ApplicationLayoutProps) {
  useEffect(() => {
    onMounted?.();
  }, [onMounted]);
  return (
    <div className="application-frame">
      <div
        className={`application-layout${navigationMerged ? " navigation-merged" : ""}${navigationDocked ? " navigation-docked" : ""}`}
      >
        {navigation}
        <ChatApp
          variant="workspace"
          sidebar={<Sidebar>{sidebar}</Sidebar>}
          {...(sidebarWidth === undefined ? {} : { sidebarWidth })}
          sidePanel={right}
          className={className}
        >
          {header}
          {main}
          {bottom}
          {overlay}
        </ChatApp>
      </div>
      {statusBar && renderStatusBar(statusBar)}
    </div>
  );
}

export default Layout;
