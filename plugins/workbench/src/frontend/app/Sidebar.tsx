import type { ReactNode } from "react";
import {
  AnimatedSidebar,
  AnimatedSidebarContent,
} from "@anypal/ui/animated-sidebar";

/** Sidebar frame only. Navigation and domain sections are supplied by contributors. */
export function Sidebar({ children }: { readonly children: ReactNode }) {
  return (
    <AnimatedSidebar className="app-sidebar">
      <AnimatedSidebarContent>{children}</AnimatedSidebarContent>
    </AnimatedSidebar>
  );
}
