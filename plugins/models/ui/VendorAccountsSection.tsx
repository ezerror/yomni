import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";

import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  RefreshCw,
  Trash2,
  UserRound,
} from "@yomni/ui/icons";
import { useTranslation } from "react-i18next";
import type { VendorAccountProvider, VendorAccount } from "@yomni/contracts";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import { VendorLoginDialog } from "./VendorLoginDialog";
import { ActionTile } from "@yomni/ui/action-tile";
import { Button, IconButton } from "@yomni/ui/primitives";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { ManageItem } from "@yomni/ui/manage-item";
import "./vendor-accounts.css";
import { SettingsEmptyState } from "@yomni/ui/settings";

export function VendorAccountsSection({
  onChanged,
  addRequest,
  query = "",
  hideEmpty = false,
}: {
  onChanged(): Promise<void>;
  addRequest: number;
  query?: string;
  hideEmpty?: boolean;
}) {
  const services = useApplicationServices();
  const { t, i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const [loading, setLoading] = useState(true);
  const [vendors, setVendors] = useState<readonly VendorAccountProvider[]>([]);
  const [picker, setPicker] = useState(false);
  const [login, setLogin] = useState<VendorAccountProvider>();
  const [expanded, setExpanded] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [removing, setRemoving] = useState<VendorAccount>();
  const lastAddRequest = useRef(addRequest);
  useEffect(() => {
    if (addRequest !== lastAddRequest.current) setPicker(true);
    lastAddRequest.current = addRequest;
  }, [addRequest]);
  async function refresh() {
    setVendors(await services.accounts.list());
    await onChanged();
  }
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    void services.accounts
      .list()
      .then((value) => {
        if (active) setVendors(value);
      })
      .catch((cause) => {
        console.warn("Provider accounts unavailable", cause);
        if (active) setError(t("modelAccounts.loadFailed"));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [reload, t]);
  async function action(id: string, work: () => Promise<unknown>) {
    setBusy(id);
    setError("");
    try {
      await work();
      await refresh();
    } catch (cause) {
      console.warn("Provider account update failed", cause);
      setError(t("modelAccounts.operationFailed"));
    } finally {
      setBusy("");
    }
  }
  const accounts = vendors.flatMap((vendor) =>
    vendor.accounts.map((account) => ({ vendor, account })),
  );
  return (
    <section className="vendor-accounts-section">
      {error && (
        <DialogNotice tone="error">
          <span>{error}</span>
          <Button
            variant="quiet"
            onClick={() => setReload((value) => value + 1)}
          >
            {t("account.retry")}
          </Button>
        </DialogNotice>
      )}
      {!hideEmpty && !loading && !error && accounts.length === 0 && (
        <SettingsEmptyState
          title={zh ? "尚未连接厂商账户" : "No provider accounts connected"}
          description={
            zh
              ? "连接账户后，选择 Yomni 可用的模型。"
              : "Connect an account, then choose models available to Yomni."
          }
          actions={
            <Button variant="outline" onClick={() => setPicker(true)}>
              {zh ? "连接账户" : "Connect account"}
            </Button>
          }
        />
      )}
      <div className="vendor-account-list">
        {accounts
          .filter(({ account }) =>
            [account.label, ...account.selectedModelIds]
              .join(" ")
              .toLowerCase()
              .includes(query.toLowerCase()),
          )
          .map(({ vendor, account }) => (
            <div className="vendor-account-card" key={account.id}>
              <ManageItem
                variant="row"
                className="vendor-account-summary"
                icon={
                  <ModelBrandIcon
                    model={account.selectedModelIds[0] ?? account.vendorId}
                    size={21}
                  />
                }
                title={account.label}
                description={`${vendor.name} · ${account.selectedModelIds.length} ${zh ? "个模型" : "models"}${!account.connected ? ` · ${zh ? "需要重新登录" : "Sign-in required"}` : ""}`}
                enabled={account.enabled}
                disabled={busy === account.id}
                onEnabledChange={(enabled) =>
                  void action(account.id, () =>
                    services.accounts.setEnabled(account.id, enabled),
                  )
                }
                actions={
                  <>
                    <IconButton
                      variant="quiet"
                      size="small"
                      title={zh ? "刷新模型" : "Refresh models"}
                      aria-label={zh ? "刷新模型" : "Refresh models"}
                      disabled={busy === account.id}
                      onClick={() =>
                        void action(account.id, () =>
                          services.accounts.refresh(account.id),
                        )
                      }
                    >
                      <RefreshCw size={15} />
                    </IconButton>
                    <IconButton
                      data-tone="danger"
                      variant="quiet"
                      size="small"
                      title={zh ? "删除账户" : "Remove account"}
                      aria-label={zh ? "删除账户" : "Remove account"}
                      disabled={busy === account.id}
                      onClick={() => setRemoving(account)}
                    >
                      <Trash2 size={15} />
                    </IconButton>
                  </>
                }
              />
              <Button
                variant="quiet"
                className="vendor-models-toggle"
                aria-expanded={expanded === account.id}
                onClick={() =>
                  setExpanded(expanded === account.id ? "" : account.id)
                }
              >
                {zh ? "选择账户可用模型" : "Choose available models"}
                <ChevronDown size={15} aria-hidden />
              </Button>
              {expanded === account.id && (
                <div className="vendor-model-list">
                  {account.models.map((model) => (
                    <label key={model.id} className="vendor-model-row">
                      <input
                        type="checkbox"
                        checked={account.selectedModelIds.includes(model.id)}
                        disabled={busy === account.id}
                        onChange={() => {
                          const ids = account.selectedModelIds.includes(
                            model.id,
                          )
                            ? account.selectedModelIds.filter(
                                (id) => id !== model.id,
                              )
                            : [...account.selectedModelIds, model.id];
                          void action(account.id, () =>
                            services.accounts.setModels(account.id, ids),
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
            </div>
          ))}
      </div>
      {picker && (
        <Dialog
          open
          onOpenChange={setPicker}
          title={zh ? "连接厂商账户" : "Connect provider account"}
          description={
            zh
              ? "每次登录会创建独立账户，可以连接同一厂商的多个账户。"
              : "Each sign-in creates a separate account."
          }
          icon={<UserRound size={19} />}
        >
          <div className="vendor-picker-list">
            {vendors.map((vendor) => (
              <ActionTile
                key={vendor.id}
                icon={<ModelBrandIcon model={vendor.id} size={20} />}
                title={vendor.name}
                description={vendor.loginLabel}
                onClick={() => {
                  setPicker(false);
                  setLogin(vendor);
                }}
              />
            ))}
          </div>
        </Dialog>
      )}
      {removing && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && busy !== removing.id) setRemoving(undefined);
          }}
          title={zh ? "删除厂商账户" : "Remove provider account"}
          footer={
            <>
              <Button
                variant="quiet"
                disabled={busy === removing.id}
                onClick={() => setRemoving(undefined)}
              >
                {zh ? "取消" : "Cancel"}
              </Button>
              <Button
                data-tone="danger"
                variant="primary"
                disabled={busy === removing.id}
                onClick={() =>
                  void action(removing.id, () =>
                    services.accounts.remove(removing.id),
                  ).then(() => setRemoving(undefined))
                }
              >
                {zh ? "删除" : "Remove"}
              </Button>
            </>
          }
        >
          <DialogNotice tone="warning">
            {zh ? `删除 ${removing.label}？` : `Remove ${removing.label}?`}
          </DialogNotice>
        </Dialog>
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
