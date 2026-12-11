import React from "react";
import { Tooltip } from "@yomni/ui";
import type { FileLocation } from "@yomni/ui/files";
import { terminalBrowserDestinations, type TerminalBrowserPreference, type terminalLinkClickBehavior } from "./terminal-link-actions";
import type { TerminalLinkTarget } from "./terminal-links";

export interface TerminalLinkHintData {
  target: TerminalLinkTarget;
  directory?: string;
  x: number;
  y: number;
  inAppBrowser: boolean;
  remote: boolean;
}

function displayPath(location: FileLocation, directory?: string) {
  const path = location.path.replaceAll("\\", "/").replace(/^\.\/(?=~\/)/, "");
  let display = path;
  if (directory && !/^(?:[a-z]:\/|\/|~\/)/i.test(path)) {
    let base = directory.replaceAll("\\", "/");
    if (base.startsWith("ssh://")) {
      try { base = decodeURIComponent(new URL(base).pathname); }
      catch { base = ""; }
    }
    if (base) display = `${base.replace(/\/$/, "")}/${path.replace(/^\.\//, "")}`;
  }
  if (location.line) display += `:${location.line}`;
  if (location.column) display += `:${location.column}`;
  return display;
}

export function TerminalLinkHint({
  data,
  locale,
  clickBehavior,
  browserPreference,
  hold,
  leave,
  close,
}: {
  data: TerminalLinkHintData;
  locale: string;
  clickBehavior: ReturnType<typeof terminalLinkClickBehavior>;
  browserPreference: TerminalBrowserPreference;
  hold(): void;
  leave(): void;
  close(): void;
}) {
  const zh = locale.startsWith("zh");
  const mac = navigator.platform.startsWith("Mac");
  const direct = mac ? "⌘" : "Ctrl";
  const alternate = mac ? "⇧⌘" : "Shift+Ctrl";
  const instructions: string[] = [];
  if (clickBehavior === "actions") instructions.push(zh ? "点击查看操作" : "Click for actions");
  let label: string;

  if (data.target.kind === "web") {
    label = data.target.url;
    const { primary, alternate: other } = terminalBrowserDestinations(data.inAppBrowser, browserPreference);
    const primaryName = primary === "browser" ? "Yomni" : zh ? "系统浏览器" : "the system browser";
    const primaryClick = clickBehavior === "open" ? (zh ? "点击" : "Click") : `${direct}+${zh ? "点击" : "click"}`;
    instructions.push(zh ? `${primaryClick}在 ${primaryName} 中打开` : `${primaryClick} to open in ${primaryName}`);
    if (other !== primary) {
      const otherName = other === "browser" ? "Yomni" : zh ? "系统浏览器" : "the system browser";
      instructions.push(zh ? `${alternate}+点击在 ${otherName} 中打开` : `${alternate}+click to open in ${otherName}`);
    }
  } else if (data.target.kind === "terminal") {
    label = zh ? "终端引用" : "Terminal reference";
    instructions.push(clickBehavior === "open" ? (zh ? "点击切换到终端" : "Click to focus terminal")
      : (zh ? `${direct}+点击切换到终端` : `${direct}+click to focus terminal`));
  } else {
    label = displayPath(data.target.location, data.directory);
    instructions.push(clickBehavior === "open" ? (zh ? "点击打开" : "Click to open")
      : (zh ? `${direct}+点击打开` : `${direct}+click to open`));
    if (/\.html?$/i.test(data.target.location.path)) {
      instructions.push(zh ? `${alternate}+点击预览` : `${alternate}+click to preview`);
    } else if (!data.remote) {
      instructions.push(zh ? `${alternate}+点击使用默认应用打开` : `${alternate}+click to open with the default app`);
    }
  }

  return (
    <Tooltip
      open
      align="start"
      onOpenChange={(open) => { if (!open) close(); }}
      content={(
        <div className="terminal-link-hint" onMouseEnter={hold} onMouseLeave={leave}>
          <div className="terminal-link-hint-target">{label}</div>
          <div>{instructions.join(" · ")}</div>
        </div>
      )}
    >
      <span aria-hidden="true" className="terminal-link-hint-anchor" style={{ left: data.x, top: data.y }} />
    </Tooltip>
  );
}
