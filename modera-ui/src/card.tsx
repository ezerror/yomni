"use client";
import { forwardRef, type HTMLAttributes, type ReactNode } from "react";
import { cx } from "./provider.js";

export interface CardGridProps extends HTMLAttributes<HTMLDivElement> { columns?: 1 | 2 | 3; }
export function CardGrid({ columns = 2, className, ...props }: CardGridProps) {
  return <div {...props} className={cx("mu-card-grid", `mu-card-grid-${columns}`, className)} />;
}
export interface CardProps extends HTMLAttributes<HTMLElement> { variant?: "outlined" | "ghost" | "frame"; interactive?: boolean; }
export const Card = forwardRef<HTMLElement, CardProps>(function Card({ variant = "outlined", interactive = false, className, children, ...props }, ref) {
  return <article {...props} ref={ref} className={cx("mu-card", `mu-card-${variant}`, interactive && "mu-card-interactive", className)}>{children}</article>;
});
export function CardHeader({ className, ...props }: HTMLAttributes<HTMLElement>) { return <header {...props} className={cx("mu-card-header", className)} />; }
export function CardMedia({ children, className }: { children: ReactNode; className?: string }) { return <span className={cx("mu-card-media", className)} aria-hidden="true">{children}</span>; }
export function CardTitle({ className, ...props }: HTMLAttributes<HTMLHeadingElement>) { return <h3 {...props} className={cx("mu-card-title", className)} />; }
export function CardDescription({ className, ...props }: HTMLAttributes<HTMLParagraphElement>) { return <p {...props} className={cx("mu-card-description", className)} />; }
export function CardContent({ className, ...props }: HTMLAttributes<HTMLDivElement>) { return <div {...props} className={cx("mu-card-content", className)} />; }
export function CardFooter({ className, ...props }: HTMLAttributes<HTMLElement>) { return <footer {...props} className={cx("mu-card-footer", className)} />; }
