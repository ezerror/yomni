import "./models.css";
import { AgentConnectionsSection } from "./AgentConnectionsSection";
import { useEffect, useState } from "react";
import { Plus, Search } from "@modera/ui/icons";
import {
  Button,
  Dialog,
  DialogNotice,
  Input,
  Tabs,
  TabsList,
  TabsTrigger,
} from "@modera/ui";
import { SettingsPage } from "@modera/ui/settings";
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
  const { t, i18n } = useTranslation("core");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState<"models" | "cli" | "accounts">("models");
  const [addCliRequest, setAddCliRequest] = useState(0);
  const [addAccountRequest, setAddAccountRequest] = useState(0);
  const label = (zh: string, en: string) =>
    i18n.language.startsWith("zh") ? zh : en;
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
    <div className="model-settings-view">
      <Tabs
        variant="quiet"
        value={page}
        onValueChange={(value) => setPage(value as typeof page)}
      >
        <TabsList aria-label={label("模型页面", "Model pages")}>
          <TabsTrigger value="models">{label("模型", "Models")}</TabsTrigger>
          <TabsTrigger value="cli">
            {label("本地 CLI", "Local CLI")}
          </TabsTrigger>
          <TabsTrigger value="accounts">
            {label("厂商账户", "Provider accounts")}
          </TabsTrigger>
        </TabsList>
      </Tabs>
      <SettingsPage
        className="api-settings"
        title={
          page === "models"
            ? label("模型", "Models")
            : page === "cli"
              ? label("本地 CLI", "Local CLI")
              : label("厂商账户", "Provider accounts")
        }
        description={
          page === "models"
            ? t("settings.apiDescription")
            : page === "cli"
              ? t("connections.description")
              : label(
                  "使用厂商账户额度，由 Modera 执行对话和工具。",
                  "Use your provider account with Modera's conversation and tools.",
                )
        }
        actions={
          page === "models" ? (
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => setEditing(null)}
            >
              <Plus size={16} />
              {t("api.add")}
            </Button>
          ) : page === "cli" ? (
            <Button
              variant="primary"
              onClick={() => setAddCliRequest((value) => value + 1)}
            >
              <Plus size={16} />
              {t("connections.add")}
            </Button>
          ) : (
            <Button
              variant="primary"
              onClick={() => setAddAccountRequest((value) => value + 1)}
            >
              <Plus size={16} />
              {label("连接账户", "Connect account")}
            </Button>
          )
        }
      >
        {page === "models" && (
          <>
            <div className="api-list-toolbar">
              <Input
                label={t("api.search")}
                hideLabel
                leftIcon={<Search size={16} />}
                placeholder={t("api.search")}
                value={query}
                onChange={setQuery}
              />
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
                        window.modera.models.setEnabled(
                          profile.id,
                          !profile.enabled,
                        ),
                      t(
                        profile.enabled
                          ? "api.disabledNotice"
                          : "api.enabledNotice",
                      ),
                    )
                  }
                  onCopy={() =>
                    void perform(
                      () =>
                        window.modera.models.duplicateProfile(
                          profile.id,
                          t("api.copyName", { name: profile.name }).slice(
                            0,
                            80,
                          ),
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
          </>
        )}
        {page === "cli" && (
          <AgentConnectionsSection
            onChanged={onChanged}
            addRequest={addCliRequest}
          />
        )}
        {page === "accounts" && (
          <VendorAccountsSection
            onChanged={onChanged}
            addRequest={addAccountRequest}
          />
        )}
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
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open && !busy) setDeleting(null);
            }}
            className="model-delete-ui-dialog"
            title={t("api.deleteTitle")}
            footer={
              <>
                <Button
                  variant="quiet"
                  disabled={busy}
                  onClick={() => setDeleting(null)}
                >
                  {t("settings.cancel")}
                </Button>
                <Button
                  variant="primary"
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      await window.modera.models.deleteProfile(deleting.id);
                      setDeleting(null);
                    }, t("api.deleted"))
                  }
                >
                  {t("api.confirmDelete")}
                </Button>
              </>
            }
          >
            <DialogNotice tone="warning">
              {t("api.deletePrompt", { name: deleting.name })}
            </DialogNotice>
          </Dialog>
        )}
      </SettingsPage>
    </div>
  );
}
