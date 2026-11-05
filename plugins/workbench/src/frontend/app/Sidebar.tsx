import type { ReactNode } from "react";
import { ChatSidebar } from "@anypal/ui/chat";

/** Sidebar frame only. Navigation and domain sections are supplied by contributors. */
export function Sidebar({ children }: { readonly children: ReactNode }) {
  return <ChatSidebar className="app-sidebar">{children}</ChatSidebar>;
}
