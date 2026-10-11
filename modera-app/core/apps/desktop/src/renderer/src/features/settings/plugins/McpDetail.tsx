import { useState } from "react";
import { ArrowLeft, Wrench } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { McpServerStatus } from "@modera/contracts";
import { Button, Dialog, DialogNotice, Input } from "@modera/ui";
import { Form, FormItem } from "@modera/ui/settings";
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
  const [removeOpen, setRemoveOpen] = useState(false);
  return (
    <div className="extension-detail">
      <Button variant="quiet" className="extension-back" onClick={onBack}>
        <ArrowLeft size={16} />
        {t("extensions.back")}
      </Button>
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
      <Form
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
        <FormItem label={t("mcp.name")}>
          <Input
            label={t("mcp.name")}
            hideLabel
            required
            value={name}
            maxLength={80}
            onChange={setName}
          />
        </FormItem>
        <FormItem label="URL">
          <Input
            label="URL"
            hideLabel
            required
            type="url"
            value={url}
            onChange={setUrl}
            placeholder="https://example.com/mcp"
          />
        </FormItem>
        <Button type="submit" variant="primary" disabled={busy}>
          {t("mcp.save")}
        </Button>
      </Form>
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
          {item.error && <DialogNotice tone="error">{item.error}</DialogNotice>}
          <Button
            disabled={busy}
            variant="outline"
            className="extension-danger"
            onClick={() => setRemoveOpen(true)}
          >
            {t("plugins.remove")}
          </Button>
          <Dialog
            open={removeOpen}
            onOpenChange={setRemoveOpen}
            title={t("extensions.removeMcp")}
            footer={
              <>
                <Button variant="quiet" onClick={() => setRemoveOpen(false)}>
                  {t("settings.cancel")}
                </Button>
                <Button
                  variant="primary"
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      await window.modera.mcp.remove(item.id);
                      setRemoveOpen(false);
                      onBack();
                    })
                  }
                >
                  {t("plugins.remove")}
                </Button>
              </>
            }
          >
            <p>{item.name}</p>
          </Dialog>
        </>
      )}
    </div>
  );
}
