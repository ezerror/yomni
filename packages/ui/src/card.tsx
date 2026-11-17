"use client";
import { forwardRef, type HTMLAttributes, type ReactNode } from "react";
import { cx } from "./provider.js";

export interface CardGridProps extends HTMLAttributes<HTMLDivElement> {
  columns?: 1 | 2 | 3;
  density?: "default" | "compact";
}
export function CardGrid({
  columns = 2,
  density = "default",
  className,
  ...props
}: CardGridProps) {
  return (
    <div
      {...props}
      className={cx(
        "yomni-card-grid",
        `yomni-card-grid-${columns}`,
        density === "compact" && "yomni-card-grid-compact",
        className,
      )}
    />
  );
}
export interface CardProps extends HTMLAttributes<HTMLElement> {
  variant?: "outlined" | "ghost" | "frame";
  interactive?: boolean;
}
export const Card = forwardRef<HTMLElement, CardProps>(function Card(
  { variant = "outlined", interactive = false, className, children, ...props },
  ref,
) {
  return (
    <article
      {...props}
      ref={ref}
      className={cx(
        "yomni-card",
        `yomni-card-${variant}`,
        interactive && "yomni-card-interactive",
        className,
      )}
    >
      {children}
    </article>
  );
});
export function CardHeader({
  className,
  ...props
}: HTMLAttributes<HTMLElement>) {
  return <header {...props} className={cx("yomni-card-header", className)} />;
}
export function CardMedia({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span className={cx("yomni-card-media", className)} aria-hidden="true">
      {children}
    </span>
  );
}
export function CardTitle({
  className,
  ...props
}: HTMLAttributes<HTMLHeadingElement>) {
  return <h3 {...props} className={cx("yomni-card-title", className)} />;
}
export function CardDescription({
  className,
  ...props
}: HTMLAttributes<HTMLParagraphElement>) {
  return <p {...props} className={cx("yomni-card-description", className)} />;
}
export function CardContent({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={cx("yomni-card-content", className)} />;
}
export function CardFooter({
  className,
  ...props
}: HTMLAttributes<HTMLElement>) {
  return <footer {...props} className={cx("yomni-card-footer", className)} />;
}
