import type { NotificationInput } from "@anypal/plugin-sdk/notifications";
export function conversationNotification(
  input: { title: string; body: string },
  sessionId?: string,
): NotificationInput {
  return {
    title: input.title,
    body: input.body,
    ...(sessionId
      ? { target: { type: "conversation" as const, sessionId } }
      : {}),
  };
}
