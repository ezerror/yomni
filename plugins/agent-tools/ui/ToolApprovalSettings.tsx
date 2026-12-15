import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ShieldCheck } from "@yomni/ui/icons";
import type { RememberedToolApproval } from "@yomni/contracts";
import { Button } from "@yomni/ui/primitives";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { Form, FormItem } from "@yomni/ui/settings";
import { useToolLabel } from "@yomni/ui-runtime";

export function ToolApprovalSettings(): React.JSX.Element {
  const services = useApplicationServices();
  const { t, i18n } = useTranslation("core");
  const label = useToolLabel();
  const [open, setOpen] = useState(false);
  const [grants, setGrants] = useState<readonly RememberedToolApproval[]>([]);
  const [projects, setProjects] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const zh = i18n.language.startsWith("zh");
  useEffect(() => {
    let active = true;
    Promise.all([
      services.tools.approvals().then((snapshot) => snapshot.remembered),
      services.projects.list().catch(() => ({ items: [] })),
    ])
      .then(([value, snapshot]) => {
        if (!active) return;
        setGrants(value);
        setProjects(
          Object.fromEntries(snapshot.items.map((p) => [p.id, p.name])),
        );
      })
      .catch(
        () =>
          active &&
          setError(
            zh
              ? "请重新打开设置以加载授权记录。"
              : "Reopen settings to load saved approvals.",
          ),
      );
    return () => {
      active = false;
    };
  }, []);
  async function revoke(id: string): Promise<void> {
    setError("");
    setBusy(true);
    try {
      await services.tools.revokeApproval(id);
      setGrants((value) => value.filter((grant) => grant.id !== id));
    } catch {
      setError(
        zh
          ? "撤销未完成，请重试。"
          : "Could not revoke this approval. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  const groups = Object.entries(
    grants.reduce<Record<string, RememberedToolApproval[]>>((all, grant) => {
      const parts = grant.name.split(/[.:/_]/).filter(Boolean);
      const rawOwner =
        parts[0] === "yomni" ? (parts[1] ?? parts[0]) : (parts[0] ?? "other");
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
      <Form className="tool-approval-form">
        <FormItem
          variant="inline"
          label={t("tools.remembered")}
          description={
            zh
              ? `管理已记住的工具授权 · ${grants.length} 项`
              : `Manage remembered tool approvals · ${grants.length}`
          }
        >
          <Button variant="outline" size="small" onClick={() => setOpen(true)}>
            {zh ? "管理" : "Manage"}
          </Button>
        </FormItem>
      </Form>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        size="wide"
        title={t("tools.remembered")}
        description={t("tools.rememberedDescription")}
        icon={<ShieldCheck size={21} />}
      >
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
                      <p className="settings-description">
                        {t(`tools.scope.${grant.scope}`)} ·{" "}
                        {projects[grant.scopeId] ??
                          t(`tools.scope.${grant.scope}`)}
                        {grant.kind === "legacy" &&
                          (zh
                            ? " · 已过期，需重新确认"
                            : " · Expired, confirm again")}
                        {grant.kind === "workspace" &&
                          (zh ? " · 项目内普通文件" : " · Project files")}
                        {grant.kind === "command" &&
                          (zh
                            ? " · 相同目录与命令"
                            : " · Same directory and command")}
                        {grant.kind === "exact" &&
                          (zh ? " · 相同参数" : " · Matching arguments")}
                        {grant.target && ` · ${grant.target}`}
                      </p>
                    </div>
                    <Button
                      data-tone="danger"
                      variant="outline"
                      size="small"
                      disabled={busy}
                      onClick={() => void revoke(grant.id)}
                    >
                      {t("tools.revoke")}
                    </Button>
                  </div>
                ))}
              </div>
            </details>
          ))}
          {error && <DialogNotice tone="error">{error}</DialogNotice>}
        </div>
      </Dialog>
    </>
  );
}
