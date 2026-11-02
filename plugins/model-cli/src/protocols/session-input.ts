import type { ModelRequest } from "@anypal/contracts";
import type { ThreadBinding } from "../adapter";

export function sessionInput(request: ModelRequest, binding?: ThreadBinding) {
  request.signal.throwIfAborted();
  if (binding?.pending)
    throw new Error(
      "Previous CLI result is unconfirmed; inspect the CLI session and start a new conversation to avoid replaying actions",
    );
  const index = binding
    ? request.messages.findIndex((m) => m.id === binding.lastMessageId)
    : -1;
  if (binding && index < 0)
    throw new Error("CLI conversation diverged; start a new conversation");
  const last = request.messages.at(-1);
  if (!last) throw new Error("CLI prompt is empty");
  const text = request.messages
    .slice(index + 1)
    .filter((m) => !binding || m.role === "user")
    .map((m) => (binding ? m.content : `${m.role}: ${m.content}`))
    .join("\n\n");
  return { text, lastMessageId: last.id };
}
