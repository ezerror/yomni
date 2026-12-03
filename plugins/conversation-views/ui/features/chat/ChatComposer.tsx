import { useApplicationContributions } from "@yomni/ui-runtime";
import { useTranslation } from "react-i18next";
import type { ChatComposerProps } from "@yomni/plugin-sdk/composer-ui";
import { domainProjectId } from "../../app/project-scope";
export function useChatComposer(
  project: ChatComposerProps["projectId"],
  sessionId: ChatComposerProps["sessionId"],
  accountKey: string,
) {
  const { i18n } = useTranslation();
  const projectId = domainProjectId(project);
  return useApplicationContributions({
    slot: "yomni.app-conversations.composer",
    context: {
      ...(projectId ? { projectId } : {}), ...(sessionId ? { sessionId } : {}),
      locale: i18n.language, accountKey,
    },
    preload: true,
  });
}

export function ChatComposer({ contribution, ...props }: ChatComposerProps & {
  contribution: ReturnType<typeof useChatComposer>;
}) {
  return contribution.render(contribution.items, props as Readonly<Record<string, unknown>>);
}
