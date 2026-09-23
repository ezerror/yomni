import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight, ShieldCheck, X } from "lucide-react";
import { createPortal } from "react-dom";
import type { RememberedToolApproval } from "@modera/contracts";
import { useToolLabel } from "../plugin-ui/useToolLabel";

export function ToolApprovalSettings(): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const label = useToolLabel();
  const dialog = useRef<HTMLDialogElement>(null);
  const [grants, setGrants] = useState<readonly RememberedToolApproval[]>([]);
  const [projects, setProjects] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const zh = i18n.language.startsWith("zh");
  useEffect(() => {
    let active = true;
    Promise.all([
      window.modera.approvals.remembered(),
      window.modera.projects.list(),
    ])
      .then(([value, snapshot]) => {
        if (!active) return;
        setGrants(value);
        setProjects(
          Object.fromEntries(snapshot.items.map((p) => [p.id, p.name])),
        );
      })
      .catch((e) => active && setError(String(e)));
    return () => {
      active = false;
    };
  }, []);
  async function revoke(id: string): Promise<void> {
    setBusy(true);
    try {
      await window.modera.approvals.revoke(id);
      setGrants((value) => value.filter((grant) => grant.id !== id));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const groups = Object.entries(
    grants.reduce<Record<string, RememberedToolApproval[]>>((all, grant) => {
      const parts = grant.name.split(/[.:/_]/).filter(Boolean);
      const rawOwner =
        parts[0] === "modera"
          ? (parts[1] ?? parts[0])
          : (parts[0] ?? "other");
      const owner =
        rawOwner === "glob"
          ? "workspace"
          : rawOwner === "web"
            ? "websearch"
            : rawOwner;
      (all[owner] ??= []).push(grant);
      return all;
    }, {}),
  );
  const groupName = (name: string) =>
    ({
      terminal: zh ? "终端" : "Terminal",
      browser: zh ? "浏览器" : "Browser",
      workspace: zh ? "工作区" : "Workspace",
      memory: zh ? "记忆" : "Memory",
      websearch: zh ? "网络搜索" : "Web search",
    })[name] ?? name;
  return (
    <>
      <div className="general-setting-icon">
        <ShieldCheck size={18} />
      </div>
      <button
        type="button"
        className="preference-row approval-entry"
        onClick={() => {
          if (dialog.current && !dialog.current.open)
            dialog.current.showModal();
        }}
      >
        <span>
          <strong>{t("tools.remembered")}</strong>
          <small>
            {zh
              ? `按插件管理长期授权 · ${grants.length} 项`
              : `Manage persistent access by plugin · ${grants.length}`}
          </small>
        </span>
        <ChevronRight size={16} />
      </button>
      {createPortal(
        <dialog
          className="dialog approval-dialog"
          ref={dialog}
          aria-labelledby="approval-dialog-title"
          onCancel={() => dialog.current?.close()}
        >
          <header>
            <div>
              <h2 id="approval-dialog-title">{t("tools.remembered")}</h2>
              <p>{t("tools.rememberedDescription")}</p>
            </div>
            <button
              type="button"
              aria-label={zh ? "关闭" : "Close"}
              onClick={() => dialog.current?.close()}
            >
              <X size={17} />
            </button>
          </header>
          <div className="approval-dialog-body">
            {!grants.length && (
              <p className="settings-description">{t("tools.noRemembered")}</p>
            )}
            {groups.map(([name, items]) => (
              <details className="approval-group" key={name} open>
                <summary>
                  <span>
                    <strong>{groupName(name)}</strong>
                    <small>
                      {items.length} {zh ? "项授权" : "approvals"}
                    </small>
                  </span>
                  <ChevronDown size={15} />
                </summary>
                <div>
                  {items.map((grant) => (
                    <div className="approval-detail-row" key={grant.id}>
                      <div>
                        <strong>{label(grant.name, grant.title)}</strong>
                        <p
                          className="settings-description"
                          title={grant.scopeId}
                        >
                          {t(`tools.scope.${grant.scope}`)} ·{" "}
                          {projects[grant.scopeId] ?? grant.scopeId.slice(0, 8)}
                        </p>
                      </div>
                      <button
                        className="action-button compact"
                        disabled={busy}
                        onClick={() => void revoke(grant.id)}
                      >
                        {t("tools.revoke")}
                      </button>
                    </div>
                  ))}
                </div>
              </details>
            ))}
            {error && <p role="alert">{error}</p>}
          </div>
        </dialog>,
        document.body,
      )}
    </>
  );
}
