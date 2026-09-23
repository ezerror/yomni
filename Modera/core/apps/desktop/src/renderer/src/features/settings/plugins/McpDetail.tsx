import { useState } from "react";
import { ArrowLeft, Wrench } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { McpServerStatus } from "@modera/contracts";
import { ExtensionIcon, ExtensionToggle } from "./ExtensionVisuals";

export function McpDetail({
  item,
  busy,
  onBack,
  perform,
}: {
  item?: McpServerStatus;
  busy: boolean;
  onBack(): void;
  perform(action: () => Promise<void>): Promise<void>;
}): React.JSX.Element {
  const { t } = useTranslation("core");
  const [name, setName] = useState(item?.name ?? "");
  const [url, setUrl] = useState(item?.url ?? "");
  return (
    <div className="extension-detail">
      <button className="extension-back" onClick={onBack}>
        <ArrowLeft size={16} />
        {t("extensions.back")}
      </button>
      <ExtensionIcon kind="mcp" large />
      <header className="extension-detail-heading">
        <div>
          <h1>{item?.name ?? t("extensions.addMcp")}</h1>
          <p>{t("extensions.mcpScope")}</p>
        </div>
        {item && (
          <ExtensionToggle
            enabled={item.state === "connected"}
            disabled={busy}
            label={item.name}
            onChange={() =>
              void perform(() =>
                item.state === "connected"
                  ? window.modera.mcp.disconnect(item.id)
                  : window.modera.mcp.connect(item.id),
              )
            }
          />
        )}
      </header>
      <form
        className="extension-form"
        onSubmit={(event) => {
          event.preventDefault();
          void perform(async () => {
            await window.modera.mcp.save({
              name,
              url,
              ...(item ? { id: item.id } : {}),
            });
            onBack();
          });
        }}
      >
        <label>
          {t("mcp.name")}
          <input
            required
            value={name}
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label>
          URL
          <input
            required
            type="url"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://example.com/mcp"
          />
        </label>
        <button className="extension-primary" disabled={busy}>
          {t("mcp.save")}
        </button>
      </form>
      <p className="extension-footnote">{t("mcp.description")}</p>
      {item && (
        <>
          <section>
            <h2>
              TOOL <small>{item.tools.length}</small>
            </h2>
            {item.tools.map((tool) => (
              <div className="capability-row" key={tool}>
                <Wrench size={17} />
                <strong>{tool}</strong>
              </div>
            ))}
            {!item.tools.length && (
              <p className="extension-empty">{t("extensions.connectTools")}</p>
            )}
          </section>
          {item.error && <p role="alert">{item.error}</p>}
          <button
            disabled={busy}
            className="extension-danger"
            onClick={() => {
              if (window.confirm(t("extensions.removeMcp")))
                void perform(async () => {
                  await window.modera.mcp.remove(item.id);
                  onBack();
                });
            }}
          >
            {t("plugins.remove")}
          </button>
        </>
      )}
    </div>
  );
}
