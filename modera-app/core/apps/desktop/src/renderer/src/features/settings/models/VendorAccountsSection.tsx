import { useEffect, useState } from "react";
import { Check, Plus, RefreshCw, Trash2, UserRound } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { VendorAccountProvider, VendorAccount } from "@modera/contracts";
import { ModelBrandIcon } from "../../../components/ModelBrandIcon";
import { VendorLoginDialog } from "./VendorLoginDialog";
import "./vendor-accounts.css";

export function VendorAccountsSection({
  onChanged,
}: {
  onChanged(): Promise<void>;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [vendors, setVendors] = useState<readonly VendorAccountProvider[]>([]);
  const [picker, setPicker] = useState(false);
  const [login, setLogin] = useState<VendorAccountProvider>();
  const [expanded, setExpanded] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  async function refresh() {
    setVendors(await window.modera.vendorAccounts.list());
    await onChanged();
  }
  useEffect(() => {
    void window.modera.vendorAccounts
      .list()
      .then(setVendors)
      .catch((cause) => setError(String(cause)));
  }, []);
  async function action(id: string, work: () => Promise<unknown>) {
    setBusy(id);
    setError("");
    try {
      await work();
      await refresh();
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy("");
    }
  }
  const accounts = vendors.flatMap((vendor) =>
    vendor.accounts.map((account) => ({ vendor, account })),
  );
  return (
    <section className="vendor-accounts-section">
      <header className="settings-heading">
        <div>
          <h2>{zh ? "厂商账户" : "Vendor accounts"}</h2>
          <p className="settings-description">
            {zh
              ? "使用厂商账户额度，由 Modera 执行对话和工具。"
              : "Use your provider account with Modera's conversation and tools."}
          </p>
        </div>
        <button
          type="button"
          className="action-button"
          onClick={() => setPicker(true)}
        >
          <Plus size={15} />
          {zh ? "连接账户" : "Connect account"}
        </button>
      </header>
      {error && (
        <p role="alert" className="form-status error">
          {error}
        </p>
      )}
      {accounts.length === 0 && (
        <p className="vendor-empty">
          {zh
            ? "还没有连接的厂商账户。"
            : "No provider accounts connected yet."}
        </p>
      )}
      <div className="vendor-account-list">
        {accounts.map(({ vendor, account }) => (
          <article className="vendor-account-card" key={account.id}>
            <div className="vendor-account-main">
              <span className="api-brand">
                <ModelBrandIcon
                  model={account.selectedModelIds[0] ?? account.vendorId}
                  size={21}
                />
              </span>
              <div className="vendor-account-copy">
                <strong>{account.label}</strong>
                <small>
                  {vendor.name} · {account.selectedModelIds.length}{" "}
                  {zh ? "个模型" : "models"}
                  {!account.connected &&
                    ` · ${zh ? "需要重新登录" : "Sign-in required"}`}
                </small>
              </div>
              <div className="service-card-actions">
                <button
                  type="button"
                  title={zh ? "刷新模型" : "Refresh models"}
                  aria-label={zh ? "刷新模型" : "Refresh models"}
                  disabled={busy === account.id}
                  onClick={() =>
                    void action(account.id, () =>
                      window.modera.vendorAccounts.refresh(account.id),
                    )
                  }
                >
                  <RefreshCw size={15} />
                </button>
                <button
                  type="button"
                  title={zh ? "删除账户" : "Remove account"}
                  aria-label={zh ? "删除账户" : "Remove account"}
                  disabled={busy === account.id}
                  onClick={() => {
                    if (
                      window.confirm(
                        zh
                          ? `删除 ${account.label}？`
                          : `Remove ${account.label}?`,
                      )
                    )
                      void action(account.id, () =>
                        window.modera.vendorAccounts.remove(account.id),
                      );
                  }}
                >
                  <Trash2 size={15} />
                </button>
              </div>
              <button
                className="api-toggle"
                role="switch"
                aria-label={`${account.label} ${zh ? "启用" : "Enabled"}`}
                aria-checked={account.enabled}
                disabled={busy === account.id}
                onClick={() =>
                  void action(account.id, () =>
                    window.modera.vendorAccounts.setEnabled(
                      account.id,
                      !account.enabled,
                    ),
                  )
                }
              >
                <span className="toggle-track" />
              </button>
            </div>
            <button
              type="button"
              className="vendor-models-toggle"
              aria-expanded={expanded === account.id}
              onClick={() =>
                setExpanded(expanded === account.id ? "" : account.id)
              }
            >
              {zh ? "选择账户可用模型" : "Choose available models"}
              <span>{expanded === account.id ? "−" : "+"}</span>
            </button>
            {expanded === account.id && (
              <div className="vendor-model-list">
                {account.models.map((model) => (
                  <label key={model.id} className="vendor-model-row">
                    <input
                      type="checkbox"
                      checked={account.selectedModelIds.includes(model.id)}
                      disabled={busy === account.id}
                      onChange={() => {
                        const ids = account.selectedModelIds.includes(model.id)
                          ? account.selectedModelIds.filter(
                              (id) => id !== model.id,
                            )
                          : [...account.selectedModelIds, model.id];
                        void action(account.id, () =>
                          window.modera.vendorAccounts.setModels(
                            account.id,
                            ids,
                          ),
                        );
                      }}
                    />
                    <ModelBrandIcon model={model.id} size={16} />
                    <span>
                      <strong>{model.name}</strong>
                      <small>{model.id}</small>
                    </span>
                    {account.selectedModelIds.includes(model.id) && (
                      <Check size={14} />
                    )}
                  </label>
                ))}
                {account.models.length === 0 && (
                  <p>
                    {zh
                      ? "暂无模型，请刷新列表。"
                      : "No models yet. Refresh the list."}
                  </p>
                )}
              </div>
            )}
          </article>
        ))}
      </div>
      {picker && (
        <div
          className="vendor-picker-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setPicker(false);
          }}
        >
          <section
            className="vendor-picker"
            role="dialog"
            aria-modal="true"
            aria-label={zh ? "选择厂商" : "Choose provider"}
          >
            <header>
              <UserRound size={19} />
              <h3>{zh ? "连接厂商账户" : "Connect provider account"}</h3>
              <button type="button" onClick={() => setPicker(false)}>
                ×
              </button>
            </header>
            <p>
              {zh
                ? "每次登录会创建独立账户，可以连接同一厂商的多个账户。"
                : "Each sign-in creates a separate account."}
            </p>
            <div className="vendor-picker-list">
              {vendors.map((vendor) => (
                <button
                  type="button"
                  key={vendor.id}
                  onClick={() => {
                    setPicker(false);
                    setLogin(vendor);
                  }}
                >
                  <ModelBrandIcon model={vendor.id} size={20} />
                  <span>
                    <strong>{vendor.name}</strong>
                    <small>{vendor.loginLabel}</small>
                  </span>
                  <Plus size={15} />
                </button>
              ))}
            </div>
          </section>
        </div>
      )}
      {login && (
        <VendorLoginDialog
          vendor={login}
          zh={zh}
          onClose={() => setLogin(undefined)}
          onDone={refresh}
        />
      )}
    </section>
  );
}
