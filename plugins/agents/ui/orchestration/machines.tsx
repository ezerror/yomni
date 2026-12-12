import { useState } from "react";
import { Button, Dialog, Input, Textarea } from "@yomni/ui";
import {
  FormDialog,
  type Option,
  type PairingAction,
  type PeerDirectory,
  type Translate,
} from "./components";

type Page = "list" | "invite" | "connect" | "invitation" | "remove" | "revoke";
export function MachineDialog({
  directory,
  pair,
  copy,
  close,
  t,
}: {
  directory: PeerDirectory;
  pair(action: PairingAction): Promise<PeerDirectory & { invitation?: string }>;
  copy(text: string): Promise<void>;
  close(): void;
  t: Translate;
}) {
  const [page, setPage] = useState<Page>("list");
  const [name, setName] = useState("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("48632");
  const [invitation, setInvitation] = useState("");
  const [selected, setSelected] = useState<Option>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  function show(next: Page) {
    setName("");
    setHost("");
    setPort("48632");
    setInvitation("");
    setError("");
    setCopied(false);
    setPage(next);
  }
  async function submit(action: PairingAction) {
    setBusy(true);
    setError("");
    try {
      const result = await pair(action);
      if (action.type === "invite") {
        if (!result.invitation) throw new Error("Missing invitation");
        setInvitation(result.invitation);
        setPage("invitation");
      } else show("list");
    } catch {
      setError(
        action.type === "connect"
          ? t(
              "Check the invitation and the connection to the other computer, then retry.",
              "请检查邀请码和对方机器的连接后重试。",
            )
          : action.type === "invite"
            ? t(
                "Check this computer’s address and port, then retry.",
                "请检查本机地址与端口后重试。",
              )
            : t(
                "Refresh the machine list and retry.",
                "请刷新机器列表后重试。",
              ),
      );
    } finally {
      setBusy(false);
    }
  }
  function group(title: string, entries: Option[], op: "remove" | "revoke") {
    return (
      <section className="orch-machine-group">
        <h3>{title}</h3>
        {!entries.length ? (
          <p className="orch-muted">{t("None", "无")}</p>
        ) : (
          entries.map((item) => (
            <div className="orch-machine-row" key={item.id}>
              <span>{item.name}</span>
              <Button
                variant="quiet"
                size="small"
                onClick={() => {
                  show(op);
                  setSelected(item);
                }}
              >
                {op === "remove" ? t("Remove", "移除") : t("Revoke", "撤销")}
              </Button>
            </div>
          ))
        )}
      </section>
    );
  }
  if (page === "list")
    return (
      <Dialog
        title={t("Machines", "执行机器")}
        open
        size="form"
        className="orch-dialog"
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        {group(t("Execution machines", "执行目标"), directory.peers, "remove")}
        <Button size="small" variant="outline" onClick={() => show("connect")}>
          {t("Add execution machine", "添加执行机器")}
        </Button>
        {group(
          t("Dispatch access to this conversation", "可向本会话派发任务"),
          directory.grants,
          "revoke",
        )}
        <Button size="small" variant="outline" onClick={() => show("invite")}>
          {t("Allow another computer to dispatch", "允许另一台电脑派发")}
        </Button>
      </Dialog>
    );
  if (page === "invitation")
    return (
      <Dialog
        title={t("Invitation", "邀请码")}
        open
        size="form"
        className="orch-dialog"
        onOpenChange={(open) => {
          if (!open) show("list");
        }}
        footer={
          <>
            <Button variant="quiet" onClick={() => show("list")}>
              {t("Done", "完成")}
            </Button>
            <Button
              onClick={async () => {
                try {
                  await copy(invitation);
                  setCopied(true);
                  setError("");
                } catch {
                  setError(
                    t(
                      "Select and copy the invitation manually.",
                      "请选择并手动复制邀请码。",
                    ),
                  );
                }
              }}
            >
              {copied
                ? t("Copied", "已复制")
                : t("Copy invitation", "复制邀请码")}
            </Button>
          </>
        }
      >
        <Textarea
          readOnly
          label={t("Invitation code", "邀请码")}
          value={invitation}
          rows={3}
          onFocus={(e) => e.target.select()}
        />
        {error && (
          <p role="alert" className="orch-error">
            {error}
          </p>
        )}
      </Dialog>
    );
  if ((page === "remove" || page === "revoke") && selected) {
    const title =
      page === "remove"
        ? t("Remove execution machine", "移除执行机器")
        : t("Revoke dispatch access", "撤销派发授权");
    return (
      <FormDialog
        {...{ title, busy, t, error }}
        close={() => show("list")}
        valid
        label={page === "remove" ? t("Remove", "移除") : t("Revoke", "撤销")}
        submit={() => void submit({ type: page, id: selected.id })}
      >
        <p>
          {page === "remove"
            ? t(
                `Future tasks cannot be sent to ${selected.name}.`,
                `后续任务将无法派发到 ${selected.name}。`,
              )
            : t(
                `${selected.name} will lose access to this conversation.`,
                `${selected.name} 将失去向本会话派发任务的权限。`,
              )}
        </p>
      </FormDialog>
    );
  }
  const invite = page === "invite";
  return (
    <FormDialog
      title={
        invite
          ? t("Allow another computer to dispatch", "允许另一台电脑派发")
          : t("Add execution machine", "添加执行机器")
      }
      label={
        invite ? t("Create invitation", "创建邀请码") : t("Connect", "连接")
      }
      busy={busy}
      error={error}
      t={t}
      close={() => show("list")}
      valid={Boolean(
        name.trim() &&
          (invite
            ? host.trim() &&
              Number.isInteger(Number(port)) &&
              Number(port) > 0 &&
              Number(port) <= 65535
            : invitation.trim()),
      )}
      submit={() =>
        void submit(
          invite
            ? {
                type: "invite",
                name: name.trim(),
                host: host.trim(),
                port: Number(port),
              }
            : {
                type: "connect",
                name: name.trim(),
                invitation: invitation.trim(),
              },
        )
      }
    >
      <Input
        autoFocus
        label={t("Machine name", "机器名称")}
        value={name}
        onChange={setName}
      />
      {invite ? (
        <>
          <Input
            label={t(
              "This computer’s reachable hostname or IP",
              "本机可达的主机名或 IP",
            )}
            value={host}
            onChange={setHost}
          />
          <Input
            label={t("Port", "端口")}
            type="number"
            min={1}
            max={65535}
            value={port}
            onChange={setPort}
          />
        </>
      ) : (
        <Textarea
          label={t("Invitation code", "邀请码")}
          rows={3}
          value={invitation}
          onChange={(e) => setInvitation(e.target.value)}
        />
      )}
    </FormDialog>
  );
}
