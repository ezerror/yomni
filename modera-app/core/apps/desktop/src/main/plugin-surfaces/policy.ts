import { z } from "zod";
import {
  PLUGIN_UI_MAX_EXPLICIT_CHARS,
  PLUGIN_UI_MAX_TRANSPORT_CHARS,
} from "@modera/contracts";

export function assertUiRequestTransport(input: unknown): void {
  if ((JSON.stringify(input)?.length ?? 0) > PLUGIN_UI_MAX_TRANSPORT_CHARS)
    throw new Error("UI request too large");
}
export const conversationViewStateSchema = z
  .object({
    actor: z
      .object({
        name: z.string().min(1).max(200),
        kind: z.enum(["role", "delegate"]),
      })
      .strict()
      .optional(),
    run: z
      .object({
        startMessageId: z.string().min(1).max(200).optional(),
        model: z.string().min(1).max(400).optional(),
        status: z.enum([
          "starting",
          "running",
          "pause-requested",
          "paused",
          "completed",
          "cancelled",
          "failed",
          "interrupted",
        ]),
      })
      .strict()
      .optional(),
    sessionId: z.string().max(200),
    messages: z
      .array(
        z
          .object({
            id: z.string().min(1).max(200),
            role: z.enum(["user", "assistant", "tool"]),
            text: z.string().max(100000),
            model: z.string().min(1).max(400).optional(),
            outcome: z.enum(["completed", "cancelled", "failed"]).optional(),
            truncated: z.boolean().optional(),
          })
          .strict(),
      )
      .max(1000),
    live: z
      .object({
        text: z.string().max(100000),
        thinking: z.string().max(100000),
        runId: z.string().min(1).max(200),
      })
      .strict()
      .optional(),
    omittedMessages: z.number().int().nonnegative(),
  })
  .strict()
  .refine(
    (state) =>
      state.messages.reduce((sum, message) => sum + message.text.length, 0) <=
      2000000,
    "Transcript presentation exceeds budget",
  );
export const stageStateSchema = z
  .object({
    phase: z.enum([
      "idle",
      "thinking",
      "responding",
      "tools",
      "waiting",
      "completed",
      "cancelled",
      "failed",
    ]),
    runId: z.string().max(200).nullable(),
    tools: z
      .array(
        z
          .object({
            id: z.string().max(200),
            name: z.string().max(200),
            title: z.string().max(200),
          })
          .strict(),
      )
      .max(32),
    theme: z.enum(["light", "dark"]),
  })
  .strict();
export const boundsSchema = z
  .object({
    themePluginId: z
      .string()
      .regex(/^[a-z][a-z0-9.-]{0,119}$/)
      .optional(),
    components: z
      .object({
        radius: z.number().min(0).max(24),
        borderWidth: z.number().min(0).max(3),
        surface: z.enum(["flat", "raised", "glass"]),
      })
      .strict()
      .optional(),
    mode: z.enum(["light", "dark"]).optional(),
    accent: z
      .string()
      .regex(/^#[0-9a-fA-F]{3,8}$/)
      .optional(),
    colors: z
      .object({
        page: z.string().max(64).optional(),
        card: z.string().max(64).optional(),
        control: z.string().max(64).optional(),
        ink: z.string().max(64).optional(),
        muted: z.string().max(64).optional(),
        line: z.string().max(64).optional(),
        soft: z.string().max(64).optional(),
        sidebar: z.string().max(64).optional(),
        sidebarActive: z.string().max(64).optional(),
        project: z.string().max(64).optional(),
        chatTint: z.string().max(64).optional(),
        thinking: z.string().max(64).optional(),
        tool: z.string().max(64).optional(),
        settings: z.string().max(64).optional(),
      })
      .strict()
      .optional(),
    x: z.number().int().min(0),
    y: z.number().int().min(0),
    width: z.number().int().min(0).max(8000),
    height: z.number().int().min(0).max(8000),
    visible: z.boolean(),
  })
  .strict();
export const resizeGuideSchema = z
  .object({
    accent: z
      .string()
      .regex(/^#[0-9a-fA-F]{3,8}$/)
      .optional(),
    x: z.number().int().min(0).max(8000),
    y: z.number().int().min(0).max(8000),
    height: z.number().int().min(1).max(8000),
  })
  .strict();
export const actionSchema = z
  .object({
    id: z.string().min(1).max(120),
    value: z.string().max(PLUGIN_UI_MAX_EXPLICIT_CHARS).optional(),
  })
  .strict();
export const surfaceRequestSchema = z
  .object({
    id: z.string().min(1).max(200),
    sessionId: z.union([z.string().uuid(), z.literal("")]),
    projectId: z.string().min(1).max(200).optional(),
    locale: z.string().max(30),
    toolCallId: z.string().max(200).optional(),
    approvalId: z.string().uuid().optional(),
    resource: z.string().max(4000).optional(),
  })
  .strict();
export const settingsRequestSchema = z
  .object({
    kind: z.literal("settings"),
    sessionId: z.string().uuid().optional(),
    page: z
      .string()
      .regex(/^[a-z-]{0,40}$/)
      .optional(),
    id: z.string().min(1).max(120),
    projectId: z.string().min(1).max(200).nullable(),
    locale: z.string().max(30),
  })
  .strict();
export const surfaceCsp =
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; font-src 'self'; connect-src 'self'; frame-src 'none'; object-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'";
export function assetPath(url: string, origin: string): string {
  const parsed = new URL(url);
  if (
    `${parsed.protocol}//${parsed.host}` !== origin ||
    parsed.username ||
    parsed.password
  )
    throw new Error("Foreign frontend origin");
  const path = decodeURIComponent(parsed.pathname.slice(1));
  if (!path || path.includes("..") || path.includes("\\") || path.includes(":"))
    throw new Error("Invalid asset path");
  return path;
}
