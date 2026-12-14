import {
  Children,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { Tooltip as Primitive } from "radix-ui";
import { useUi } from "./provider.js";

export function hasTextLabel(content: ReactNode): boolean {
  return Children.toArray(content).some((node) =>
    typeof node === "string"
      ? !!node.trim()
      : typeof node === "number"
        ? true
        : isValidElement<{ children?: ReactNode }>(node) &&
          hasTextLabel(node.props.children),
  );
}

/** Shared hover/focus label. Portalled, collision-aware, and dismissed on Escape. */
export function Tooltip({
  content,
  children,
  side = "top",
  delay = 120,
  theme,
  align = "center",
  variant,
  open,
  onOpenChange,
  disabled,
}: {
  content: ReactNode;
  children: ReactElement;
  side?: "top" | "bottom" | "left" | "right";
  delay?: number;
  theme?: "light" | "dark";
  align?: "center" | "start" | "end";
  variant?: "preview" | "studio";
  /** Keep the trigger mounted while a popup takes keyboard ownership. */
  disabled?: boolean;
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
}) {
  const context = useUi();
  if (!hasTextLabel(content)) return children;
  return (
    <Primitive.Provider delayDuration={delay} skipDelayDuration={300}>
      <Primitive.Root open={open} onOpenChange={onOpenChange}>
        <Primitive.Trigger asChild>{children}</Primitive.Trigger>
        {!disabled && (
          <Primitive.Portal
            container={
              context.externalPortal || variant === "studio"
                ? context.portal
                : undefined
            }
          >
            <Primitive.Content
              className="yomni-tooltip"
              data-theme={theme ?? context.theme}
              data-density={context.density}
              data-align={align}
              data-variant={variant}
              side={side}
              align={variant ? align : undefined}
              sideOffset={
                variant === "studio" ? 5 : variant === "preview" ? 6 : 8
              }
              collisionPadding={8}
            >
              {content}
            </Primitive.Content>
          </Primitive.Portal>
        )}
      </Primitive.Root>
    </Primitive.Provider>
  );
}
