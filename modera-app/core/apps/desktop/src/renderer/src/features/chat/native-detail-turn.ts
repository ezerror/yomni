export function nativeDetailTurn<
  T extends { readonly id: string; readonly role: string },
>(messages: readonly T[], messageId: string) {
  const anchor = messages.findIndex((message) => message.id === messageId);
  if (anchor < 0)
    return { messages: [] as readonly T[], latest: false, found: false };
  let start = anchor;
  while (start >= 0 && messages[start]?.role !== "user") start--;
  if (start < 0)
    return { messages: [] as readonly T[], latest: false, found: false };
  const next = messages.findIndex(
    (message, index) => index > start && message.role === "user",
  );
  return {
    messages: messages.slice(start, next < 0 ? undefined : next),
    latest: next < 0,
    found: true,
  };
}
