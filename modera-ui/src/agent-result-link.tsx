"use client";
import { createContext, useContext, type ComponentType, type ComponentPropsWithoutRef, type ReactNode } from "react";

export type AgentResultLinkProps = ComponentPropsWithoutRef<"a">;
const LinkContext = createContext<ComponentType<AgentResultLinkProps> | undefined>(undefined);
/** The host retains file/web navigation; result components stay platform independent. */
export function AgentResultProvider({ link, children }: { link: ComponentType<AgentResultLinkProps>; children: ReactNode }) {
  return <LinkContext.Provider value={link}>{children}</LinkContext.Provider>;
}
export function AgentResultLink(props: AgentResultLinkProps) {
  const Link = useContext(LinkContext);
  if (Link) return <Link {...props} />;
  const safe = !props.href || /^(https?:\/\/|\.\/|\/|[A-Za-z]:[\\/])/.test(props.href);
  return safe ? <a target="_blank" rel="noreferrer" {...props} /> : <span>{props.children}</span>;
}
