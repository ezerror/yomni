import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ChatMessage } from "@yomni/contracts";
import { usePluginUi } from "@yomni/ui-runtime";

/** Worker evidence stays in model context; its full transcript is available in the dock. */
export function SubagentReport({ message }: { message: ChatMessage }) {
  const { t } = useTranslation("core");
  const { openConversation } = usePluginUi({ select: "scope" });
  const [error, setError] = useState("");
  const source = message.delegationReport!;
  return (
    <div className="subagent-record" data-message-id={message.id}>
      <button
        type="button"
        onClick={() =>
          void openConversation(source.sessionId)
            .then((opened) => {
              if (!opened) setError(t("conversation.childUnavailable"));
            })
            .catch((cause) => setError(String(cause)))
        }
      >
        {source.name} · {t(`conversation.delegateStatus.${source.status}`)}
      </button>
      {!!source.backgroundTasks?.length && (
        <span>
          {t("conversation.delegateBackground")} ·{" "}
          {source.backgroundTasks.map(({ status }) =>
            t(`conversation.delegateTask.${status}`)).join(" · ")}
        </span>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
