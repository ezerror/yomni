import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { Tooltip as Primitive } from "radix-ui";
import { useUi } from "./provider.js";

export function hasTextLabel(content: ReactNode): boolean {
  return Children.toArray(content).some(node =>
    typeof node === "string" ? !!node.trim() : typeof node === "number" ? true :
      isValidElement<{children?: ReactNode}>(node) && hasTextLabel(node.props.children));
}

/** Shared hover/focus label. Portalled, collision-aware, and dismissed on Escape. */
export function Tooltip({
  content,
  children,
  side = "top",
  delay = 120,
  theme,
}: {
  content: ReactNode;
  children: ReactElement;
  side?: "top" | "bottom" | "left" | "right";
  delay?: number;
  theme?: "light" | "dark";
}) {
  const context = useUi();
  if (!hasTextLabel(content)) return children;
  return (
    <Primitive.Provider delayDuration={delay} skipDelayDuration={300}>
      <Primitive.Root>
        <Primitive.Trigger asChild>{children}</Primitive.Trigger>
        <Primitive.Portal container={context.externalPortal ? context.portal : undefined}>
          <Primitive.Content
            className="mu-tooltip"
            data-theme={theme ?? context.theme}
            style={{zIndex:9999,maxWidth:"min(320px, calc(100vw - 16px))",padding:context.density === "compact" ? "4px 8px" : "8px 12px",borderRadius:context.density === "compact" ? 6 : 12,background:(theme ?? context.theme)==="dark" ? "#f4f4f4" : (theme ?? context.theme)==="light" ? "#181818" : "light-dark(#181818, #f4f4f4)",color:(theme ?? context.theme)==="dark" ? "#181818" : (theme ?? context.theme)==="light" ? "#fff" : "light-dark(#fff, #181818)",boxShadow:"0 6px 18px #0003",font:"500 12px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",pointerEvents:"none",overflowWrap:"anywhere"}}
            side={side}
            sideOffset={8}
            collisionPadding={8}
          >
            {content}
          </Primitive.Content>
        </Primitive.Portal>
      </Primitive.Root>
    </Primitive.Provider>
  );
}
