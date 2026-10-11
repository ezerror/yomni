"use client";
import { createContext, useContext, useState, type ComponentType, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { Globe2 } from "lucide-react";

const unavailableFavicons = new Set<string>();

export function WebsiteFavicon({ href }: { href?: string | undefined }) {
  let source = "";
  try { const url = new URL(href ?? ""); if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) source = `${url.origin}/favicon.ico?modera-icon=1`; } catch { /* Local links have no website icon. */ }
  const [failed, setFailed] = useState("");
  const [loaded, setLoaded] = useState("");
  if (!source) return null;
  const unavailable = failed === source || unavailableFavicons.has(source);
  return <span className="mu-website-favicon" aria-hidden="true">
    {loaded !== source && <Globe2 size={14} />}
    {!unavailable && <img src={source} alt="" width={14} height={14} loading="lazy" referrerPolicy="no-referrer" style={{ position: "absolute", opacity: loaded === source ? 1 : 0 }} onLoad={() => setLoaded(source)} onError={() => { if (unavailableFavicons.size >= 256) unavailableFavicons.clear(); unavailableFavicons.add(source); setLoaded(""); setFailed(source); }} />}
  </span>;
}

export type AgentResultLinkProps = ComponentPropsWithoutRef<"a">;
const LinkContext = createContext<ComponentType<AgentResultLinkProps> | undefined>(undefined);
/** The host retains file/web navigation; result components stay platform independent. */
export function AgentResultProvider({ link, children }: { link: ComponentType<AgentResultLinkProps>; children: ReactNode }) {
  return <LinkContext.Provider value={link}>{children}</LinkContext.Provider>;
}
export function AgentResultLink(props: AgentResultLinkProps) {
  const Link = useContext(LinkContext);
  const iconOnly = props["aria-label"] && !Array.isArray(props.children) && typeof props.children === "object";
  if (Link) return <Link {...props} />;
  const safe = !props.href || /^(https?:\/\/|\.\/|\/|[A-Za-z]:[\\/])/.test(props.href);
  return safe ? <a target="_blank" rel="noreferrer" {...props}>{!iconOnly && <WebsiteFavicon href={props.href} />}{props.children}</a> : <span>{props.children}</span>;
}
