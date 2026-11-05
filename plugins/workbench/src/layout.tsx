import type { ReactNode } from "react";
import type { ApplicationLayoutRegions } from "@anypal/contracts/application-ui";
import { ChatApp } from "@anypal/ui/chat";
import { Sidebar } from "./frontend/app/Sidebar";

export type ApplicationLayoutProps = ApplicationLayoutRegions<ReactNode>;

/** Window geometry and regions only; each contribution owns the content it supplies. */
export function Layout({
  sidebar,
  main,
  navigation,
  header,
  right,
  bottom,
  overlay,
  sidebarWidth,
  className,
  navigationMerged,
  navigationDocked,
}: ApplicationLayoutProps) {
  return (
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
  );
}

export default Layout;
