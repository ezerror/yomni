import { useId, useRef, useState } from "react";
import { Button, Dialog, DialogNotice, Input, Select, Switch, Textarea } from "@yomni/ui";
import { FieldRow, Form, FormItem } from "@yomni/ui/settings";
import {
  quickCommandLabelLimit,
  quickCommandTextLimit,
  validQuickCommand,
  type QuickCommand,
  type QuickCommandChange,
  type QuickCommandList,
} from "../shared/quick-commands";

function newCommand(): QuickCommand {
  return {
    id: crypto.randomUUID(),
    revision: 0,
    label: "",
    command: "",
    appendEnter: true,
    projectOnly: false,
  };
}

export function TerminalQuickCommandsDialog({
  initial,
  locale,
  change,
  reload,
  close,
}: {
  initial: QuickCommandList;
  locale: string;
  change(input: QuickCommandChange): Promise<QuickCommandList>;
  reload(): Promise<QuickCommandList>;
  close(): void;
}) {
  const t = (en: string, zh: string) => locale.startsWith("zh") ? zh : en;
  const [list, setList] = useState(initial);
  const [draft, setDraft] = useState(newCommand);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const activeSave = useRef(false);
  const formId = useId();
  const saved = draft.revision > 0;
  const select = (id: string) => {
    setDraft(list.commands.find((command) => command.id === id) ?? newCommand());
    setFailed(false);
  };
  const save = async (input: QuickCommandChange) => {
    if (activeSave.current) return;
    activeSave.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const updated = await change(input);
      setList(updated);
      setDraft(updated.commands.find((command) => command.id === input.id) ?? newCommand());
    } catch {
      setFailed(true);
    } finally {
      activeSave.current = false;
      setBusy(false);
    }
  };
  const refresh = async () => {
    if (activeSave.current) return;
    activeSave.current = true;
    setBusy(true);
    try {
      const updated = await reload();
      setList(updated);
      setDraft(updated.commands.find((command) => command.id === draft.id) ?? newCommand());
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      activeSave.current = false;
      setBusy(false);
    }
  };
  const submit = () => {
    if (validQuickCommand(draft)) void save({ action: "save", ...draft });
  };
  return (
    <Dialog
      open
      title={t("Quick Commands", "快捷命令")}
      size="form"
      onOpenChange={(open) => { if (!open && !activeSave.current) close(); }}
      footerStart={saved && (
        <Button variant="quiet" disabled={busy}
          onClick={() => void save({ action: "delete", id: draft.id, revision: draft.revision })}>
          {t("Delete", "删除")}
        </Button>
      )}
      footer={
        <>
          <Button variant="quiet" disabled={busy} onClick={close}>{t("Close", "关闭")}</Button>
          <Button type="submit" form={formId} variant="primary" disabled={busy || !validQuickCommand(draft)}>
            {t("Save", "保存")}
          </Button>
        </>
      }
    >
      <Form id={formId} onSubmit={(event) => { event.preventDefault(); submit(); }}>
        {list.commands.length > 0 && (
          <FormItem label={t("Saved commands", "已保存命令")}>
            <Select
              label={t("Saved commands", "已保存命令")}
              value={saved ? draft.id : "new"}
              disabled={busy}
              onValueChange={select}
              options={[
                { value: "new", label: t("New quick command", "新建快捷命令") },
                ...list.commands.map((command) => ({ value: command.id, label: command.label })),
              ]}
            />
          </FormItem>
        )}
        <Input
          label={t("Name", "名称")}
          autoFocus
          value={draft.label}
          maxLength={quickCommandLabelLimit}
          disabled={busy}
          onChange={(label) => setDraft({ ...draft, label })}
        />
        <Textarea
          label={t("Shell command", "Shell 命令")}
          rows={4}
          value={draft.command}
          maxLength={quickCommandTextLimit}
          disabled={busy}
          onChange={(event) => setDraft({ ...draft, command: event.target.value })}
        />
        {list.projectScoped && (
          <FormItem variant="inline" label={t("Scope", "范围")}>
            <Select
              label={t("Scope", "范围")}
              value={draft.projectOnly ? "project" : "global"}
              disabled={busy}
              onValueChange={(value) => setDraft({ ...draft, projectOnly: value === "project" })}
              options={[
                { value: "global", label: t("All projects", "所有项目") },
                { value: "project", label: t("This project", "当前项目") },
              ]}
            />
          </FormItem>
        )}
        <FormItem variant="inline" label={t("Press Enter after inserting", "填入后按 Enter 执行")}>
          <Switch
            label={t("Press Enter after inserting", "填入后按 Enter 执行")}
            checked={draft.appendEnter}
            disabled={busy}
            onCheckedChange={(value) => setDraft({ ...draft, appendEnter: value })}
          />
        </FormItem>
        {failed && (
          <FieldRow>
            <DialogNotice tone="error">
              {t("Could not save the change. Try again or reload the commands.", "无法保存改动。请重试或重新加载命令。")}
            </DialogNotice>
            <Button disabled={busy} onClick={() => void refresh()}>{t("Reload", "重新加载")}</Button>
          </FieldRow>
        )}
      </Form>
    </Dialog>
  );
}
