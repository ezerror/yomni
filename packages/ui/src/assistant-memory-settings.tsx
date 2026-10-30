"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { AssistantProfileActions } from "./assistants.js";
import { Button, Input, Textarea, ToggleRow, Select } from "./primitives.js";
import { Dialog, DialogNotice } from "./dialog.js";
import type { AssistantMemoryClient, Row } from "./assistant-memory-types.js";
import type { AssistantMemoryWorkspaceLabels } from "./assistant-memory-labels.js";
import {
  row,
  items,
  text,
  localDate,
  download,
} from "./assistant-memory-data.js";
import type {
  AssistantMemoryOperation,
  AssistantMemorySettings,
  ModelSelection,
} from "@anypal/contracts";
export function MemorySettingsEditor({
  api,
  copy,
  proactive,
  models,
  enabled,
  onEnabledChange,
}: {
  api: AssistantMemoryClient;
  copy: AssistantMemoryWorkspaceLabels;
  proactive: boolean;
  models: readonly { label: string; selection: ModelSelection }[];
  enabled: boolean;
  onEnabledChange?: ((enabled: boolean) => Promise<void>) | undefined;
}) {
  const [settings, setSettings] = useState<AssistantMemorySettings>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState("");
  const [extraBody, setExtraBody] = useState("{}");
  const load = useCallback(() => {
    setFailed(false);
    void api
      .request<AssistantMemorySettings>("settings_get")
      .then((value) => {
        setSettings(value);
        setExtraBody(JSON.stringify(value.extraBody, null, 2));
      })
      .catch(() => setFailed(true));
  }, [api]);
  useEffect(load, [load]);
  const save = async () => {
    if (!settings) return;
    setBusy(true);
    setFailed(false);
    setNotice("");
    try {
      const body: unknown = JSON.parse(extraBody);
      if (!body || typeof body !== "object" || Array.isArray(body))
        throw new Error("Expected an object");
      setSettings(
        await api.request<AssistantMemorySettings>("settings_save", {
          ...settings,
          extraBody: body,
        }),
      );
      setNotice(copy.saved);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const numeric = (
    key:
      | "idleSeconds"
      | "intervalSeconds"
      | "maxTokens"
      | "lightTimeoutSeconds"
      | "heavyTimeoutSeconds"
      | "maxRetries"
      | "retryBackoffSeconds",
    title: string,
    min = 1,
    max = 86400,
  ) =>
    settings && (
      <Input
        key={key}
        label={title}
        type="number"
        min={min}
        max={max}
        step={1}
        value={String(settings[key])}
        disabled={busy}
        onChange={(value) => setSettings({ ...settings, [key]: Number(value) })}
      />
    );
  const updateProactive = (
    patch: Partial<AssistantMemorySettings["proactive"]>,
  ) => {
    if (settings)
      setSettings({
        ...settings,
        proactive: { ...settings.proactive, ...patch },
      });
  };
  return (
    <div className="mu-memory-settings">
      <AssistantProfileActions>
        <Button
          size="small"
          loading={busy}
          disabled={!settings || busy}
          onClick={() => {
            void save();
          }}
        >
          {copy.save}
        </Button>
      </AssistantProfileActions>
      {failed && (
        <DialogNotice tone="error">
          <span>{copy.actionFailed}</span>
          <Button variant="quiet" size="small" onClick={load}>
            {copy.retry}
          </Button>
        </DialogNotice>
      )}
      {notice && <DialogNotice>{notice}</DialogNotice>}
      {!settings ? (
        <p className="mu-memory-empty">{copy.loading}</p>
      ) : proactive ? (
        <div className="mu-memory-form">
          <ToggleRow
            label={copy.enabled}
            checked={settings.proactive.enabled}
            onCheckedChange={(value) => updateProactive({ enabled: value })}
          />
          <div className="mu-memory-field-grid">
            <Input
              label={copy.activeStart}
              type="time"
              value={settings.proactive.activeStart}
              onChange={(activeStart) => updateProactive({ activeStart })}
            />
            <Input
              label={copy.activeEnd}
              type="time"
              value={settings.proactive.activeEnd}
              onChange={(activeEnd) => updateProactive({ activeEnd })}
            />
            <Input
              label={copy.minInterval}
              type="number"
              min={1}
              value={String(settings.proactive.minIntervalHours)}
              onChange={(value) =>
                updateProactive({ minIntervalHours: Number(value) })
              }
            />
            <Input
              label={copy.maxInterval}
              type="number"
              min={1}
              value={String(settings.proactive.maxIntervalHours)}
              onChange={(value) =>
                updateProactive({ maxIntervalHours: Number(value) })
              }
            />
          </div>
          <DialogNotice>{copy.whileOpen}</DialogNotice>
        </div>
      ) : (
        <>
          <div className="mu-memory-form">
            {onEnabledChange && (
              <ToggleRow
                label={copy.enabled}
                checked={enabled}
                disabled={busy}
                onCheckedChange={(next) => {
                  setBusy(true);
                  void onEnabledChange(next)
                    .catch(() => setFailed(true))
                    .finally(() => setBusy(false));
                }}
              />
            )}
            <ToggleRow
              label={copy.automatic}
              checked={settings.automatic}
              onCheckedChange={(automatic) =>
                setSettings({ ...settings, automatic })
              }
            />
            <label className="mu-memory-field">
              <span>{copy.trigger}</span>
              <Select
                label={copy.trigger}
                value={settings.trigger}
                onValueChange={(trigger) =>
                  setSettings({
                    ...settings,
                    trigger: trigger as "idle" | "interval",
                  })
                }
                options={[
                  { value: "idle", label: copy.idle },
                  { value: "interval", label: copy.interval },
                ]}
              />
            </label>
            <div className="mu-memory-field-grid">
              {settings.trigger === "idle"
                ? numeric("idleSeconds", copy.idleSeconds)
                : numeric("intervalSeconds", copy.intervalSeconds)}
            </div>
            <label className="mu-memory-field">
              <span>{copy.model}</span>
              <Select
                label={copy.model}
                value={
                  settings.selection
                    ? JSON.stringify(settings.selection)
                    : "__assistant__"
                }
                onValueChange={(value) =>
                  setSettings({
                    ...settings,
                    selection:
                      value === "__assistant__"
                        ? null
                        : (JSON.parse(value) as ModelSelection),
                  })
                }
                options={[
                  { value: "__assistant__", label: copy.followModel },
                  ...models.map((model) => ({
                    value: JSON.stringify(model.selection),
                    label: model.label,
                  })),
                ]}
              />
            </label>
            <label className="mu-memory-field">
              <span>{copy.thinking}</span>
              <Select
                label={copy.thinking}
                value={settings.thinking}
                onValueChange={(thinking) =>
                  setSettings({
                    ...settings,
                    thinking: thinking as AssistantMemorySettings["thinking"],
                  })
                }
                options={["auto", "off", "on"].map((value) => ({
                  value,
                  label: copy[value as "auto" | "off" | "on"],
                }))}
              />
            </label>
            <div className="mu-memory-field-grid">
              {numeric("maxTokens", copy.maxTokens, 0, 65536)}
              {numeric("lightTimeoutSeconds", copy.lightTimeout, 0, 3600)}
              {numeric("heavyTimeoutSeconds", copy.heavyTimeout, 0, 3600)}
              {numeric("maxRetries", copy.retries, 0, 5)}
              {numeric("retryBackoffSeconds", copy.retryBackoff, 0, 60)}
            </div>
            <Textarea
              label={copy.extraBody}
              value={extraBody}
              onChange={(event) => setExtraBody(event.target.value)}
              rows={4}
              disabled={busy}
            />
          </div>
          <MemoryStorage api={api} copy={copy} />
        </>
      )}
    </div>
  );
}

function MemoryStorage({
  api,
  copy,
}: {
  api: AssistantMemoryClient;
  copy: AssistantMemoryWorkspaceLabels;
}) {
  const [check, setCheck] = useState<Row>();
  const [backups, setBackups] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState("");
  const [confirmation, setConfirmation] = useState<{
    message: string;
    operation: AssistantMemoryOperation;
    input?: Row;
  }>();
  const file = useRef<HTMLInputElement>(null);
  const [incoming, setIncoming] = useState<{
    content: string;
    encoding?: string;
  }>();
  const refresh = useCallback(async () => {
    const [state, saved] = await Promise.all([
      api.request<Row>("storage_check"),
      api.request("storage_backups"),
    ]);
    setCheck(state);
    setBackups(items(saved));
  }, [api]);
  useEffect(() => {
    let alive = true;
    void api
      .request("storage_backups")
      .then((saved) => {
        if (alive) setBackups(items(saved));
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [api]);
  const perform = async (
    operation: AssistantMemoryOperation,
    input: Row = {},
  ) => {
    setBusy(true);
    setFailed(false);
    setNotice("");
    try {
      const result = await api.request<Row>(operation, input);
      if (operation === "portable_export")
        download(
          text(result.content),
          text(result.filename) || "memory.jsonl",
          result.encoding === "base64",
        );
      else if (operation === "storage_backup") setNotice(copy.backupCreated);
      else if (operation === "portable_import") setNotice(copy.imported);
      await refresh();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const size = (value: unknown) =>
    `${((Number(value) || 0) / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 })} KB`;
  return (
    <section className="mu-memory-storage mu-memory-section">
      <h3>{copy.storage}</h3>
      {failed && <DialogNotice tone="error">{copy.actionFailed}</DialogNotice>}
      {notice && <DialogNotice>{notice}</DialogNotice>}
      <div className="mu-memory-storage-actions">
        <Button
          variant="quiet"
          size="small"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void refresh()
              .catch(() => setFailed(true))
              .finally(() => setBusy(false));
          }}
        >
          {copy.checkStorage}
        </Button>
        <Button
          variant="quiet"
          size="small"
          disabled={busy}
          onClick={() => {
            void perform("storage_backup");
          }}
        >
          {copy.backup}
        </Button>
        <Button
          variant="quiet"
          size="small"
          disabled={busy}
          onClick={() =>
            setConfirmation({
              message: copy.optimizeConfirm,
              operation: "storage_optimize",
            })
          }
        >
          {copy.optimize}
        </Button>
        <Button
          variant="quiet"
          size="small"
          disabled={busy}
          onClick={() => {
            void perform("portable_export", { format: "hmpkg" });
          }}
        >
          {copy.export}
        </Button>
        <Button
          variant="quiet"
          size="small"
          disabled={busy}
          onClick={() => file.current?.click()}
        >
          {copy.import}
        </Button>
        <div hidden>
          <Input
            ref={file}
            type="file"
            label={copy.importContent}
            accept=".hmpkg,.jsonl"
            onChange={() => {
              const selected = file.current?.files?.[0];
              if (selected)
                void (
                  selected.name.endsWith(".hmpkg")
                    ? selected.arrayBuffer().then((buffer) => {
                        const bytes = new Uint8Array(buffer);
                        let binary = "";
                        for (const byte of bytes)
                          binary += String.fromCharCode(byte);
                        return { content: btoa(binary), encoding: "base64" };
                      })
                    : selected.text().then((content) => ({ content }))
                )
                  .then(setIncoming)
                  .catch(() => setFailed(true));
              if (file.current) file.current.value = "";
              if (file.current) file.current.value = "";
            }}
          />
        </div>
      </div>
      {check && (
        <dl className="mu-memory-storage-check">
          <div>
            <dt>{copy.status}</dt>
            <dd>{check.integrity === "ok" ? copy.healthy : copy.damaged}</dd>
          </div>
          {[
            ["file_size", copy.fileSize],
            ["wal_size", copy.walSize],
            ["reclaimable_bytes", copy.reclaimable],
          ].map(([key, title]) => (
            <div key={key}>
              <dt>{title}</dt>
              <dd>{size(check[key!])}</dd>
            </div>
          ))}
        </dl>
      )}
      {backups.length > 0 && (
        <>
          <h3>{copy.backups}</h3>
          <div>
            {backups.map((backup) => (
              <article className="mu-memory-record" key={text(backup.id)}>
                <div className="mu-memory-record-heading">
                  <strong>{localDate(backup.created_at)}</strong>
                  <small>{size(backup.size)}</small>
                </div>
                <div className="mu-memory-row-actions">
                  <Button
                    variant="quiet"
                    size="small"
                    disabled={busy}
                    onClick={() =>
                      setConfirmation({
                        message: copy.restoreConfirm,
                        operation: "storage_restore",
                        input: { id: backup.id },
                      })
                    }
                  >
                    {copy.restore}
                  </Button>
                  <Button
                    variant="quiet"
                    size="small"
                    disabled={busy}
                    onClick={() =>
                      setConfirmation({
                        message: copy.deleteBackupConfirm,
                        operation: "storage_delete_backup",
                        input: { id: backup.id },
                      })
                    }
                  >
                    {copy.removeBackup}
                  </Button>
                </div>
              </article>
            ))}
          </div>
        </>
      )}
      <Dialog
        open={!!confirmation}
        onOpenChange={(open) => {
          if (!open && !busy) setConfirmation(undefined);
        }}
        title={confirmation?.message ?? ""}
        size="form"
        footer={
          <>
            <Button
              variant="quiet"
              size="small"
              disabled={busy}
              onClick={() => setConfirmation(undefined)}
            >
              {copy.cancel}
            </Button>
            <Button
              size="small"
              loading={busy}
              onClick={() => {
                const selected = confirmation;
                if (selected)
                  void perform(selected.operation, selected.input).then(() =>
                    setConfirmation(undefined),
                  );
              }}
            >
              {copy.confirm}
            </Button>
          </>
        }
      >
        <DialogNotice>{copy.storageBackedUp}</DialogNotice>
      </Dialog>
      <Dialog
        open={incoming !== undefined}
        onOpenChange={(open) => {
          if (!open && !busy) setIncoming(undefined);
        }}
        title={copy.importConfirm}
        size="form"
        footer={
          <>
            <Button
              variant="quiet"
              size="small"
              disabled={busy}
              onClick={() => setIncoming(undefined)}
            >
              {copy.cancel}
            </Button>
            <Button
              size="small"
              loading={busy}
              onClick={() => {
                void perform("portable_import", incoming).then(() =>
                  setIncoming(undefined),
                );
              }}
            >
              {copy.import}
            </Button>
          </>
        }
      >
        <DialogNotice>{copy.storageBackedUp}</DialogNotice>
      </Dialog>
    </section>
  );
}
