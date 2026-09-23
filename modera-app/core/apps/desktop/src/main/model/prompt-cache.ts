/** Mark only freshly converted user content; never mutate signed assistant blocks. */
export function withAnthropicCache(
  messages: Record<string, unknown>[],
): Record<string, unknown>[] {
  let index = messages.length - 1;
  while (index >= 0 && messages[index]?.role !== "user") index--;
  if (index < 0) return messages;
  return messages.map((message, i) => {
    if (
      i !== index ||
      !Array.isArray(message.content) ||
      !message.content.length
    )
      return message;
    const content = [...message.content];
    const last = content.at(-1);
    if (!last || typeof last !== "object") return message;
    content[content.length - 1] = {
      ...last,
      cache_control: { type: "ephemeral" },
    };
    return { ...message, content };
  });
}
