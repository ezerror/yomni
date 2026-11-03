import { ApplicationContribution } from "@anypal/ui-runtime";
import { useTranslation } from "react-i18next";
import type { ChatComposerProps } from "@anypal/plugin-sdk/composer-ui";
import { domainProjectId } from "../../app/project-scope";
export function ChatComposer(props: ChatComposerProps) {
  const { i18n } = useTranslation();
  const projectId = domainProjectId(props.projectId);
  return <ApplicationContribution slot="pal.app-conversations.composer" context={{
    ...(projectId ? { projectId } : {}), ...(props.sessionId ? { sessionId: props.sessionId } : {}),
    locale: i18n.language, accountKey: props.accountKey ?? "",
  }} ownerProps={props as unknown as Readonly<Record<string, unknown>>} />;
}
