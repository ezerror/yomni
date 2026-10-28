import "./models.css";
import { AgentConnectionsSection } from "./AgentConnectionsSection";
import { useEffect, useState } from "react";
import { Plus, Search } from "@anypal/ui/icons";
import {
  Button,
  Dialog,
  DialogNotice,
  Input,
  Tabs,
  TabsList,
  TabsTrigger,
} from "@anypal/ui";
import { SettingsPage } from "@anypal/ui/settings";
import { useTranslation } from "react-i18next";
import type { ModelProfile } from "@anypal/contracts";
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
  const [page, setPage] = useState<"models" | "embedding" | "cli" | "accounts">(
    "models",
  );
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
    (p) =>
      (!p.connection || p.connection.kind === "api") &&
      (page === "embedding"
        ? p.purpose === "embedding"
        : p.purpose !== "embedding"),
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
      <SettingsPage
        className="api-settings"
        title={label("模型", "Models")}
        description={
          page === "embedding"
            ? label(
                "配置供知识库和插件使用的向量服务。",
                "Configure embedding services for knowledge and plugins.",
              )
            : page === "models"
              ? t("settings.apiDescription")
              : page === "cli"
                ? t("connections.description")
                : label(
                    "使用厂商账户额度，由 PAL 执行对话和工具。",
                    "Use your provider account with PAL's conversation and tools.",
                  )
        }
        actions={
          page === "models" || page === "embedding" ? (
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => setEditing(null)}
            >
              <Plus size={16} />
              {page === "embedding"
                ? label("添加向量服务", "Add embedding service")
                : t("api.add")}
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
        <Tabs
          variant="quiet"
          value={page}
          onValueChange={(value) => setPage(value as typeof page)}
        >
          <TabsList aria-label={label("模型页面", "Model pages")}>
            <TabsTrigger value="models">{label("模型", "Models")}</TabsTrigger>
            <TabsTrigger value="embedding">
              {label("向量模型", "Embedding models")}
            </TabsTrigger>
            <TabsTrigger value="cli">
              {label("本地 CLI", "Local CLI")}
            </TabsTrigger>
            <TabsTrigger value="accounts">
              {label("厂商账户", "Provider accounts")}
            </TabsTrigger>
          </TabsList>
        </Tabs>
        {(page === "models" || page === "embedding") && (
          <>
            {page === "embedding" && (
              <section
                className="embedding-model-pool"
                aria-label={label("可用向量模型", "Available embedding models")}
              >
                <h3>{label("可用向量模型", "Available embedding models")}</h3>
                {apiProfiles.some(
                  (profile) => profile.enabled && profile.models.length,
                ) ? (
                  <ul>
                    {apiProfiles
                      .filter((profile) => profile.enabled)
                      .flatMap((profile) =>
                        profile.models.map((model) => (
                          <li key={`${profile.id}/${model}`}>
                            <strong>
                              {profile.modelConfigurations?.[model]?.alias ||
                                model}
                            </strong>
                            <span>{profile.name}</span>
                          </li>
                        )),
                      )}
                  </ul>
                ) : (
                  <p>
                    {label(
                      "暂无可用向量模型。添加向量服务并启用模型后可供插件使用。",
                      "No embedding models are available. Add a service and enable a model to use it in plugins.",
                    )}
                  </p>
                )}
              </section>
            )}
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
                        window.pal.models.setEnabled(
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
                        window.pal.models.duplicateProfile(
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
            purpose={page === "embedding" ? "embedding" : "chat"}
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
                  data-tone="danger"
                  variant="primary"
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      await window.pal.models.deleteProfile(deleting.id);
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
