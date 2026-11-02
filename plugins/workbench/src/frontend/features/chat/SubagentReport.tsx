import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ChatMessage } from "@anypal/contracts";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";

/** Worker evidence stays in model context; its full transcript is available in the dock. */
export function SubagentReport({ message }: { message: ChatMessage }) {
  const { t } = useTranslation("core");
  const { openConversation } = usePluginUi();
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
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
