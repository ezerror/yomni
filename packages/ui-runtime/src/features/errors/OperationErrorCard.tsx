import { operationErrorNotice } from "@yomni/contracts";
import { Button } from "@yomni/ui/primitives";
import { useTranslation } from "react-i18next";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";
import type { OperationFailure } from "./operation-error-events";
import "./operation-errors.css";

export interface RuntimeErrorProps extends OperationFailure {
  onRetry?: (() => void) | undefined;
}
export function OperationErrorCard(props: RuntimeErrorProps) {
  const { actions } = usePluginUi({ select: "scope" });
  const { i18n } = useTranslation();
  if (actions.renderError) return <>{actions.renderError(props)}</>;
  const notice = operationErrorNotice(props.cause, i18n.language);
  return (
    <section className="operation-error-card" role="alert">
      <strong>{notice.title}</strong>
      <p>{notice.description}</p>
      {props.onRetry && (
        <Button onClick={props.onRetry}>
          {i18n.language.startsWith("zh") ? "重试" : "Retry"}
        </Button>
      )}
    </section>
  );
}
