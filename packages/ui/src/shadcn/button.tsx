// Adapted from shadcn/ui new-york/button (MIT; see LICENSE.txt).
// All buttons share the public primitive's sizing, loading and press behavior.
import * as React from "react";
import { Button, type ButtonProps } from "../primitives.js";
import { cx } from "../provider.js";

export interface ModelButtonProps
  extends Omit<ButtonProps, "variant" | "size"> {
  variant?: "primary" | "outline" | "secondary" | "quiet" | null;
  size?: "small" | "icon" | null;
}
export const ModelButton = React.forwardRef<
  HTMLButtonElement,
  ModelButtonProps
>(
  (
    { variant = "outline", size = "small", className, title, ...props },
    ref,
  ) => (
    <Button
      {...props}
      ref={ref}
      variant={variant ?? "outline"}
      size={size ?? "small"}
      title={title ?? (size === "icon" ? props["aria-label"] : undefined)}
      className={cx("yomni-model-button", className)}
    />
  ),
);
ModelButton.displayName = "ModelButton";
