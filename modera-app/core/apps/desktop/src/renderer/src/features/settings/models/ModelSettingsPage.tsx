import "./models.css";
import { AgentConnectionsSection } from "./AgentConnectionsSection";
import { useEffect, useState } from "react";
import { Plus, Search } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ModelProfile } from "@modera/contracts";
import { ServiceProfileCard } from "./ServiceProfileCard";
import { ServiceProfileDialog } from "./ServiceProfileDialog";
import { VendorAccountsSection } from "./VendorAccountsSection";

interface Props {
  readonly profiles: readonly ModelProfile[];
  readonly onChanged: () => Promise<void>;
}
export function ModelSettingsPage({
  profiles,
  onChanged,
}: Props): React.JSX.Element {
  const { t } = useTranslation("core");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<ModelProfile | null | undefined>();
  const [deleting, setDeleting] = useState<ModelProfile | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 2600);
    return () => clearTimeout(timer);
  }, [notice]);
  const apiProfiles = profiles.filter(
    (p) => !p.connection || p.connection.kind === "api",
  );
  const filtered = apiProfiles.filter((profile) =>
    [
      profile.name,
      profile.baseUrl,
      ...profile.models,
      ...Object.values(profile.modelConfigurations ?? {}).map(
        (config) => config.alias ?? "",
      ),
    ]
      .join(" ")
      .toLowerCase()
      .includes(query.toLowerCase().trim()),
  );
  async function perform(
    action: () => Promise<unknown>,
    message: string,
  ): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
      await onChanged();
      setNotice(message);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="api-settings">
      <header className="settings-heading">
        <div>
          <h1>{t("settings.api")}</h1>
          <p className="settings-description">{t("settings.apiDescription")}</p>
        </div>
        <button
          type="button"
          className="primary-button action-button"
          disabled={busy}
          onClick={() => setEditing(null)}
        >
          <Plus size={16} />
          {t("api.add")}
        </button>
      </header>
      <div className="api-list-toolbar">
        <label className="api-search">
          <Search size={16} />
          <input
            aria-label={t("api.search")}
            placeholder={t("api.search")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <span className="muted">
          {t("api.count", {
            count: apiProfiles.length,
            enabled: apiProfiles.filter((item) => item.enabled).length,
          })}
        </span>
      </div>
      {error && (
        <p role="alert" className="form-status error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="model-save-toast">
          {notice}
        </p>
      )}
      <div className="api-profile-list">
        {filtered.map((profile) => (
          <ServiceProfileCard
            key={profile.id}
            profile={profile}
            busy={busy}

            onEdit={() => setEditing(profile)}
            onDelete={() => setDeleting(profile)}
            onToggle={() =>
              void perform(
                () =>
                  window.modera.models.setEnabled(profile.id, !profile.enabled),
                t(profile.enabled ? "api.disabledNotice" : "api.enabledNotice"),
              )
            }
            onCopy={() =>
              void perform(
                () =>
                  window.modera.models.duplicateProfile(
                    profile.id,
                    t("api.copyName", { name: profile.name }).slice(0, 80),
                  ),
                t("api.copied"),
              )
            }
          />
        ))}
        {filtered.length === 0 && (
          <div className="api-empty">
            {t(apiProfiles.length ? "api.noResults" : "api.empty")}
          </div>
        )}
      </div>
      <AgentConnectionsSection onChanged={onChanged} />
      <VendorAccountsSection onChanged={onChanged} />
      {editing !== undefined && (
        <ServiceProfileDialog
          profile={editing}
          onClose={() => setEditing(undefined)}
          onSaved={async (close) => {
            await onChanged();
            if (close) setEditing(undefined);
            setNotice(t("models.saved"));
          }}
        />
      )}
      {deleting && (
        <div className="dialog-backdrop">
          <section
            className="confirm-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-api-title"
          >
            <h2 id="delete-api-title">{t("api.deleteTitle")}</h2>
            <p>{t("api.deletePrompt", { name: deleting.name })}</p>
            <div className="confirm-actions">
              <button
                type="button"
                disabled={busy}
                onClick={() => setDeleting(null)}
              >
                {t("settings.cancel")}
              </button>
              <button
                type="button"
                disabled={busy}
                className="danger-button"
                onClick={() =>
                  void perform(async () => {
                    await window.modera.models.deleteProfile(deleting.id);
                    setDeleting(null);
                  }, t("api.deleted"))
                }
              >
                {t("api.confirmDelete")}
              </button>
            </div>
          </section>
        </div>
      )}
    </section>
  );
}
