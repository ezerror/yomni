import type { ReactNode } from "react";
import type { ConnectorInstance, McpServerStatus } from "@yomni/contracts";
import { useTranslation } from "react-i18next";
import { ConnectorIcon } from "./ConnectorIcon";
import { ConnectorStatus } from "./ConnectorStatus";

export function ConnectionHeader({
  title,
  description,
  source,
  instance,
  icon,
  definitionId,
  children,
}: {
  title: string | undefined;
  description?: string | undefined;
  source?: string | undefined;
  icon?: string | undefined;
  definitionId?: string | undefined;
  instance?: ConnectorInstance | McpServerStatus | undefined;
  children?: ReactNode;
}) {
  const { i18n } = useTranslation("core");
  return (
    <header className="connector-detail-hero">
      <svg
        className="connector-traces"
        viewBox="0 0 400 120"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
      >
        <path d="M0 88h82c38 0 38-48 76-48h42c38 0 38 48 76 48h124M0 56h144c34 0 34 48 68 48h188M46 120h66c38 0 38-50 76-50h56c38 0 38-48 76-48h80" />
        <g fill="currentColor">
          <circle cx="166" cy="40" r="3" />
          <circle cx="104" cy="56" r="3" />
          <circle cx="232" cy="70" r="3" />
          <circle cx="280" cy="104" r="3" />
        </g>
      </svg>
      <ConnectorIcon large definitionId={definitionId} icon={icon} />
      <div className="connector-heading-copy">
        <div className="connector-identity">
          <h2>{title}</h2>
          {instance && (
            <ConnectorStatus
              instance={instance}
              zh={i18n.language.startsWith("zh")}
            />
          )}
          {source && <span className="connector-source">{source}</span>}
        </div>
        {description && <p>{description}</p>}
      </div>
      {children && <div className="connector-enable">{children}</div>}
    </header>
  );
}
