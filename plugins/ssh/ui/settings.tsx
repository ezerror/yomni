import { useEffect, useState } from "react";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import type { SshProfile } from "@yomni/contracts/ssh";
import {
  SettingsPanel,
  SettingsEmptyState,
  SettingsPage,
  SettingsSurface,
} from "@yomni/ui/settings";
import {
  Server,
  Plus,
  Plug,
  Power,
  Pencil,
  Trash2,
  RefreshCw,
} from "@yomni/ui/icons";
import { Button, IconButton } from "@yomni/ui/primitives";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { useTranslation } from "react-i18next";
import { ConnectionDialog } from "./ConnectionDialog";
import { useRemoteText } from "./text";
import "./remote.css";
export { ConnectionDialog };
export { SshStatusItem } from "./status-bar";
export default function RemoteSettings() {
  const services = useApplicationServices(),
    text = useRemoteText(),
    { t, i18n } = useTranslation("core");
  const [profiles, setProfiles] = useState<readonly SshProfile[]>([]),
    [editor, setEditor] = useState<{ id?: string } | null>(null),
    [remove, setRemove] = useState<string>(),
    [busy, setBusy] = useState(false),
    [failed, setFailed] = useState(false);
  const refresh = async () => setProfiles(await services.ssh.list());
  useEffect(() => {
    const abort = new AbortController();
    void refresh().catch(() => setFailed(true));
    void (async () => {
      try {
        for await (const _ of services.ssh.changes(abort.signal)) {
          if (!abort.signal.aborted) await refresh();
        }
      } catch {
        if (!abort.signal.aborted) setFailed(true);
      }
    })();
    return () => abort.abort();
  }, [services]);
  const perform = async (action: () => Promise<void>) => {
    setBusy(true);
    setFailed(false);
    try {
      await action();
      await refresh();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingsSurface locale={i18n.language.startsWith("zh") ? "zh-CN" : "en"}>
      <SettingsPage
        className="ssh-settings"
        title={text("title")}
        actions={
          <Button onClick={() => setEditor({})}>
            <Plus size={14} aria-hidden />
            {text("create")}
          </Button>
        }
      >
        {failed && (
          <DialogNotice tone="error">
            {text("failed")}{" "}
            <Button disabled={busy} onClick={() => void perform(refresh)}>
              <RefreshCw size={14} aria-hidden />
              {text("retry")}
            </Button>
          </DialogNotice>
        )}
        {!profiles.length && !failed && (
          <SettingsEmptyState title={text("empty")} />
        )}
        {!!profiles.length && (
          <SettingsPanel title="SSH">
            {profiles.map((p) => (
              <div className="ssh-connection-row" key={p.id}>
                <i className="atlas-art">
                  <Server size={21} />
                </i>
                <div className="ssh-profile">
                  <div className="ssh-profile-heading">
                    <strong>{p.name}</strong>
                    <span data-status={p.status}>{t("ssh." + p.status)}</span>
                  </div>
                  <span>
                    {p.username}@{p.host}:{p.port}
                  </span>
                </div>
                <div className="ssh-row-actions">
                  <Button
                    variant="outline"
                    size="small"
                    disabled={busy}
                    onClick={() =>
                      void perform(() =>
                        p.status === "connected" ||
                        p.status === "connecting" ||
                        p.status === "reconnecting"
                          ? services.ssh.disconnect(p.id)
                          : services.ssh.connect(p.id),
                      )
                    }
                  >
                    {p.status === "connected" ||
                    p.status === "connecting" ||
                    p.status === "reconnecting" ? (
                      <Power size={14} aria-hidden />
                    ) : (
                      <Plug size={14} aria-hidden />
                    )}
                    {t(
                      p.status === "connected" ||
                        p.status === "connecting" ||
                        p.status === "reconnecting"
                        ? "ssh.disconnect"
                        : "ssh.connect",
                    )}
                  </Button>
                  <IconButton
                    variant="quiet"
                    size="icon"
                    title={text("edit")}
                    aria-label={text("edit")}
                    disabled={busy}
                    onClick={() => setEditor({ id: p.id })}
                  >
                    <Pencil size={14} aria-hidden />
                  </IconButton>
                  <IconButton
                    variant="quiet"
                    size="icon"
                    title={text("remove")}
                    aria-label={text("remove")}
                    disabled={busy}
                    onClick={() => setRemove(p.id)}
                  >
                    <Trash2 size={14} aria-hidden />
                  </IconButton>
                </div>
              </div>
            ))}
          </SettingsPanel>
        )}
        {editor && (
          <ConnectionDialog
            open
            profileId={editor.id}
            onClose={() => setEditor(null)}
            onSaved={() => {
              setEditor(null);
              void perform(refresh);
            }}
          />
        )}
        <Dialog
          open={!!remove}
          onOpenChange={(open) => {
            if (!open && !busy) setRemove(undefined);
          }}
          title={text("remove")}
          footer={
            <>
              <Button disabled={busy} onClick={() => setRemove(undefined)}>
                {text("cancel")}
              </Button>
              <Button
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    await services.ssh.remove(remove!);
                    setRemove(undefined);
                  })
                }
              >
                <Trash2 size={14} aria-hidden />
                {text("confirm")}
              </Button>
            </>
          }
        >
          {text("removeNotice")}
        </Dialog>
      </SettingsPage>
    </SettingsSurface>
  );
}
