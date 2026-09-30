import type { ReactElement, ReactNode } from "react";
import { Tooltip as Primitive } from "radix-ui";
import { useUi } from "./provider.js";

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
  return (
    <Primitive.Provider delayDuration={delay} skipDelayDuration={300}>
      <Primitive.Root>
        <Primitive.Trigger asChild>{children}</Primitive.Trigger>
        <Primitive.Portal>
          <Primitive.Content
            className="mu-tooltip"
            data-theme={theme ?? context.theme}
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
