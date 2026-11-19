// Adapted from shadcn/ui new-york/button (MIT; see LICENSE.txt).
// Utility classes are mapped to scoped theme tokens; compact sizing follows Yomni.
import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cx } from "../provider.js";
import { Tooltip } from "../tooltip.js";
import { LoaderCircle } from "../icons.js";

const buttonVariants = cva("yomni-button yomni-model-button", {
  variants: {
    variant: {
      primary: "yomni-model-button-primary",
      outline: "yomni-model-button-outline",
      secondary: "yomni-model-button-secondary",
      quiet: "yomni-model-button-quiet",
    },
    size: {
      small: "yomni-model-button-small",
      icon: "yomni-model-button-icon",
    },
  },
  defaultVariants: { variant: "outline", size: "small" },
});
export interface ModelButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  loading?: boolean | undefined;
}
export const ModelButton = React.forwardRef<
  HTMLButtonElement,
  ModelButtonProps
>(
  (
    {
      className,
      variant,
      size,
      asChild = false,
      loading,
      children,
      title,
      ...props
    },
    ref,
  ) => {
    const Comp = asChild ? Slot : "button";
    const control = (
      <Comp
        type="button"
        className={cx(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
        disabled={props.disabled || loading}
        aria-busy={loading || undefined}
      >
        {loading ? (
          <LoaderCircle size={14} className="yomni-model-button-loading" />
        ) : null}
        {children}
      </Comp>
    );
    const hint = title ?? (size === "icon" ? props["aria-label"] : undefined);
    return hint ? <Tooltip content={hint}>{control}</Tooltip> : control;
  },
);
ModelButton.displayName = "ModelButton";
