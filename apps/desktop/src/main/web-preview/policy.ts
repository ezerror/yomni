import { z } from "zod";
import { WEB_PREVIEW_CONTEXT_ACTIONS } from "@anypal/contracts";
export function webUrl(value: string): string {
  if (value.length > 4000) throw new Error("Invalid web URL");
  const url = new URL(value);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error("Only HTTP(S) URLs without credentials are allowed");
  return url.href;
}
export const commandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("annotation-dismiss") }).strict(),
  z
    .object({ type: z.literal("annotation-edit"), id: z.string().uuid() })
    .strict(),
  z
    .object({ type: z.literal("annotation-remove"), id: z.string().uuid() })
    .strict(),
  z
    .object({
      type: z.literal("extension-pin"),
      id: z.string().regex(/^[a-p]{32}$/),
      pinned: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal("annotation-start"),
      mode: z.enum(["element", "region"]),
    })
    .strict(),
  z.object({ type: z.literal("annotation-cancel") }).strict(),
  z
    .object({
      type: z.literal("annotation-forget"),
      ids: z.array(z.string().uuid()).max(20),
    })
    .strict(),
  z
    .object({
      type: z.literal("annotation-options"),
      markersVisible: z.boolean().optional(),
      previewOriginal: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("annotation-style"),
      token: z.string().uuid(),
      property: z.enum([
        "font-family",
        "font-size",
        "font-weight",
        "line-height",
        "color",
        "background-color",
        "opacity",
        "border-radius",
        "border-color",
        "border-width",
        "width",
        "height",
        "padding",
        "margin",
        "gap",
      ]),
      value: z.string().max(256),
    })
    .strict(),
  z
    .object({
      type: z.literal("annotation-submit"),
      token: z.string().uuid(),
      comment: z.string().trim().min(1).max(12000),
    })
    .strict(),
  z.object({ type: z.literal("extension-list") }).strict(),
  z
    .object({
      type: z.literal("extension-store-response"),
      token: z.string().uuid(),
      confirmed: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal("extension-install"),
      source: z.enum(["directory", "crx", "store"]),
      id: z.string().max(4000).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("extension-enable"),
      id: z.string().regex(/^[a-p]{32}$/),
      enabled: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal("extension-remove"),
      id: z.string().regex(/^[a-p]{32}$/),
    })
    .strict(),
  z
    .object({
      type: z.literal("extension-open"),
      id: z.string().regex(/^[a-p]{32}$/),
      options: z.boolean().optional(),
      anchor: z
        .object({
          x: z.number().min(0).max(16000),
          y: z.number().min(0).max(16000),
          width: z.number().min(0).max(1000),
          height: z.number().min(0).max(1000),
        })
        .strict()
        .optional(),
    })
    .strict(),
  z
    .object({ type: z.literal("context-present"), token: z.string().uuid() })
    .strict(),
  z
    .object({
      type: z.literal("context-action"),
      token: z.string().uuid(),
      action: z.enum(WEB_PREVIEW_CONTEXT_ACTIONS),
    })
    .strict(),
  z
    .object({ type: z.literal("context-dismiss"), token: z.string().uuid() })
    .strict(),
  z.object({ type: z.literal("open-request"), id: z.string().uuid() }).strict(),
  z.object({ type: z.literal("tab-create") }).strict(),
  z
    .object({ type: z.literal("tab-select"), id: z.string().min(1).max(200) })
    .strict(),
  z
    .object({ type: z.literal("tab-close"), id: z.string().min(1).max(200) })
    .strict(),
  z
    .object({
      type: z.literal("tabs-mode"),
      multiple: z.boolean(),
      resources: z.array(z.string().min(1).max(12000)).max(5).optional(),
    })
    .strict(),
  z
    .object({ type: z.literal("zoom"), factor: z.number().min(0.25).max(3) })
    .strict(),
  z
    .object({
      type: z.literal("find"),
      text: z.string().max(1000),
      forward: z.boolean().optional(),
      next: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("find-toolbar"),
      open: z.boolean(),
      dark: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("device"),
      enabled: z.boolean(),
      width: z.number().int().min(200).max(7680),
      height: z.number().int().min(200).max(4320),
      mobile: z.boolean(),
      scale: z.number().min(0.1).max(1),
    })
    .strict(),
  z
    .object({
      type: z.literal("clear-data"),
      cookies: z.boolean(),
      cache: z.boolean(),
      downloads: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.enum([
        "clear-cache",
        "clear-cookies",
        "hard-reload",
        "devtools",
        "screenshot",
      ]),
    })
    .strict(),
  z
    .object({ type: z.literal("navigate"), url: z.string().min(1).max(4000) })
    .strict(),
  z
    .object({
      type: z.enum(["back", "forward", "reload", "stop", "external", "state"]),
    })
    .strict(),
]);
export const rectangleSchema = z
  .object({
    x: z.number().int().min(0).max(8000),
    y: z.number().int().min(0).max(8000),
    width: z.number().int().min(0).max(8000),
    height: z.number().int().min(0).max(8000),
    visible: z.boolean(),
  })
  .strict();
export function contained(
  rect: { x: number; y: number; width: number; height: number },
  parent: { width: number; height: number },
): boolean {
  return (
    rect.x >= 0 &&
    rect.y >= 0 &&
    rect.width > 0 &&
    rect.height > 0 &&
    rect.x + rect.width <= parent.width &&
    rect.y + rect.height <= parent.height
  );
}
