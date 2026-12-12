import { useId, useState, type ReactNode } from "react";
import {
  Button,
  Dialog,
  Input,
  MultiSelect,
  Select,
  Textarea,
} from "@yomni/ui";
import type {
  OrchestrationDispatch,
  OrchestrationTarget,
  OrchestrationTask,
} from "../../shared/orchestration";

export type Translate = (english: string, chinese: string) => string;
export type Option = { id: string; name: string };
export type Peer = Option & { roles?: Option[] };
export type PeerDirectory = { peers: Peer[]; grants: Option[] };
export type PairingAction =
  | { type: "invite"; host: string; port: number; name: string }
  | { type: "connect"; name: string; invitation: string }
  | { type: "remove" | "revoke"; id: string };

export function taskStatus(
  task: OrchestrationTask,
  t: Translate,
  attempt?: OrchestrationDispatch,
) {
  if (task.status === "dispatched" && attempt) {
    if (attempt.stopRequested) return t("Stopping", "正在停止");
    if (attempt.status === "unknown")
      return t("Awaiting confirmation", "等待确认状态");
    if (attempt.awaitingInput) return t("Waiting for input", "等待执行端处理");
    if (attempt.peerStatus === "ready")
      return t("Awaiting acceptance", "等待对方接单");
    if (
      attempt.peerStatus === "dispatched" ||
      (attempt.status === "running" && task.target.kind === "local")
    )
      return t("Running", "运行中");
  }
  if (task.status === "ready" && task.source)
    return t("Awaiting your acceptance", "待接单");
  return {
    pending: t("Waiting", "等待依赖"),
    ready: t("Ready", "可启动"),
    dispatched: t("Dispatched", "已派发"),
    completed: t("Completed", "已完成"),
    failed: t("Failed", "失败"),
    blocked: t("Blocked", "已阻塞"),
    cancelled: t("Stopped", "已停止"),
  }[task.status];
}

export function FormDialog({
  title,
  close,
  submit,
  children,
  label,
  busy,
  valid,
  error,
  t,
}: {
  title: string;
  close(): void;
  submit(): void;
  children: ReactNode;
  label: string;
  busy: boolean;
  valid: boolean;
  error?: string;
  t: Translate;
}) {
  const id = useId();
  return (
    <Dialog
      open
      title={title}
      size="form"
      className="orch-dialog"
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      footer={
        <>
          <Button variant="quiet" onClick={close} disabled={busy}>
            {t("Cancel", "取消")}
          </Button>
          <Button
            type="submit"
            form={id}
            variant="primary"
            loading={busy}
            disabled={!valid}
          >
            {label}
          </Button>
        </>
      }
    >
      <form
        id={id}
        className="orch-fields"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && valid) submit();
        }}
      >
        {children}
        {error && (
          <p className="orch-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}

export function TextDialog({
  title,
  label,
  prompt,
  busy,
  close,
  confirm,
  error,
  t,
  multiline = true,
}: {
  title: string;
  label: string;
  prompt: string;
  busy: boolean;
  error?: string;
  close(): void;
  confirm(text: string): void;
  t: Translate;
  multiline?: boolean;
}) {
  const [value, setValue] = useState("");
  return (
    <FormDialog
      {...{ title, label, busy, close, t, error }}
      valid={Boolean(value.trim())}
      submit={() => confirm(value.trim())}
    >
      {multiline ? (
        <Textarea
          autoFocus
          label={prompt}
          value={value}
          rows={4}
          onChange={(e) => setValue(e.target.value)}
        />
      ) : (
        <Input autoFocus label={prompt} value={value} onChange={setValue} />
      )}
    </FormDialog>
  );
}

export function TaskForm({
  roles,
  tasks,
  peers,
  busy,
  error,
  close,
  save,
  t,
}: {
  roles: Option[];
  tasks: OrchestrationTask[];
  peers: Peer[];
  busy: boolean;
  error?: string;
  close(): void;
  save(
    title: string,
    spec: string,
    deps: string[],
    target: OrchestrationTarget,
  ): void;
  t: Translate;
}) {
  const [title, setTitle] = useState("");
  const [spec, setSpec] = useState("");
  const [deps, setDeps] = useState<readonly string[]>([]);
  const [machine, setMachine] = useState("local");
  const [worktree, setWorktree] =
    useState<OrchestrationTarget["worktree"]>("current");
  const [mode, setMode] = useState<OrchestrationTarget["mode"]>("chat");
  const [role, setRole] = useState(roles[0]?.id ?? "");
  const local = machine === "local";
  const members = local
    ? roles
    : (peers.find((peer) => peer.id === machine)?.roles ?? []);
  const selectedRole =
    members.find((member) => member.id === role)?.id ?? members[0]?.id;
  return (
    <FormDialog
      title={t("New task", "新建任务")}
      label={t("Create task", "创建任务")}
      {...{ close, busy, t, error }}
      valid={Boolean(title.trim() && spec.trim() && selectedRole)}
      submit={() =>
        save(title.trim(), spec.trim(), [...deps], {
          kind: local ? "local" : "peer",
          ...(local ? {} : { peerId: machine }),
          worktree,
          mode,
          ...(selectedRole ? { roleId: selectedRole } : {}),
        })
      }
    >
      <Input
        autoFocus
        label={t("Task name", "任务名称")}
        value={title}
        onChange={setTitle}
      />
      <Textarea
        label={t("Instructions", "任务要求")}
        rows={3}
        value={spec}
        onChange={(e) => setSpec(e.target.value)}
      />
      {!!tasks.length && (
        <MultiSelect
          label={t("Depends on", "前置任务")}
          placeholder={t("None", "无")}
          options={tasks.map((task) => ({ value: task.id, label: task.title }))}
          value={deps}
          onValueChange={setDeps}
        />
      )}
      <label>
        {t("Machine", "执行机器")}
        <Select
          label={t("Machine", "执行机器")}
          value={machine}
          onValueChange={setMachine}
          options={[
            { value: "local", label: t("This computer", "本机") },
            ...peers.map((p) => ({ value: p.id, label: p.name })),
          ]}
        />
      </label>
      {members.length > 0 && (
        <label>
          {t("Team member", "团队成员")}
          <Select
            label={t("Team member", "团队成员")}
            value={selectedRole}
            onValueChange={setRole}
            options={members.map((r) => ({ value: r.id, label: r.name }))}
          />
        </label>
      )}
      <label>
        {t("Workspace", "工作区")}
        <Select
          label={t("Workspace", "工作区")}
          value={worktree}
          onValueChange={(v) => setWorktree(v as typeof worktree)}
          options={[
            { value: "current", label: t("Current workspace", "当前工作区") },
            { value: "new", label: t("New worktree", "新建工作树") },
          ]}
        />
      </label>
      <label>
        {t("Execution", "执行方式")}
        <Select
          label={t("Execution", "执行方式")}
          value={mode}
          onValueChange={(v) => setMode(v as typeof mode)}
          options={[
            { value: "chat", label: t("Agent conversation", "智能体会话") },
            { value: "terminal", label: t("Agent terminal", "智能体终端") },
          ]}
        />
      </label>
    </FormDialog>
  );
}
