import {
  parseConversationLink,
  type ApplicationLaunchInput,
} from "@yomni/contracts/application-ui";

export function applicationLaunchInput(
  args: readonly string[],
  cwd: string,
  sequence: number,
): ApplicationLaunchInput {
  const url = [...args]
    .reverse()
    .find((argument) => parseConversationLink(argument) !== undefined);
  return {
    arguments: [...args],
    cwd,
    ...(url ? { conversationLink: { url, sequence } } : {}),
  };
}
