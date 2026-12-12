import { Button } from "@yomni/ui";
import { ArrowLeft, ExternalLink } from "@yomni/ui/icons";
import type {
  OrchestrationDispatch,
  OrchestrationDispatchStatus,
  OrchestrationSnapshot,
  OrchestrationTask,
} from "../../shared/orchestration";
import {
  taskStatus,
  type PeerDirectory,
  type Option,
  type Translate,
} from "./components";

export type DetailInput = {
  type: "answer" | "resolveGate" | "openGate" | "send";
  id: string;
};

function attemptStatus(status: OrchestrationDispatchStatus, t: Translate) {
  return {
    starting: t("Starting", "正在启动"),
    running: t("Running", "运行中"),
    unknown: t("Awaiting confirmation", "等待确认"),
    succeeded: t("Completed", "已完成"),
    failed: t("Failed", "失败"),
    cancelled: t("Stopped", "已停止"),
  }[status];
}

export function TaskDetail({
  task,
  state,
  directory,
  roles,
  t,
  busy,
  back,
  select,
  run,
  show,
  open,
}: {
  task: OrchestrationTask;
  state: OrchestrationSnapshot;
  directory: PeerDirectory;
  roles: Option[];
  t: Translate;
  busy: boolean;
  back(): void;
  select(id: string): void;
  run(type: "start" | "retry" | "stop", taskId: string): void;
  show(input: DetailInput): void;
  open(attempt: OrchestrationDispatch): void;
}) {
  const attempts = state.dispatches
    .filter((d) => d.taskId === task.id)
    .slice()
    .reverse();
  const current = attempts.find((d) => d.id === task.currentDispatchId);
  const gates = state.gates.filter((g) => g.taskId === task.id);
  const messages = state.messages.filter((m) => m.taskId === task.id);
  const deps = state.tasks.filter((other) => task.deps.includes(other.id));
  const live = ["pending", "ready", "dispatched", "blocked"].includes(
    task.status,
  );
  const titles = {
    message: t("Message", "消息"),
    question: t("Question", "提问"),
    answer: t("Answer", "答复"),
    report: t("Report", "报告"),
    unknown: t("Status update", "状态更新"),
  };
  const peer = directory.peers.find((p) => p.id === task.target.peerId);
  const sender = directory.grants.find((p) => p.id === task.source?.grantId);
  const role = (task.target.kind === "peer" ? (peer?.roles ?? []) : roles).find(
    (r) => r.id === task.target.roleId,
  );
  return (
    <article className="orch-detail">
      <Button size="small" variant="quiet" onClick={back}>
        <ArrowLeft size={14} />
        {t("Tasks", "任务")}
      </Button>
      <div className="orch-title">
        <h2>{task.title}</h2>
        <span className="orch-status" data-status={task.status}>
          {taskStatus(task, t, current)}
        </span>
      </div>
      <p className="orch-spec">{task.spec}</p>
      <div className="orch-meta">
        <span>
          {task.target.kind === "local"
            ? t("This computer", "本机")
            : (peer?.name ?? t("Paired machine", "已配对机器"))}
        </span>
        {task.source && (
          <span>
            {sender
              ? t(`From ${sender.name}`, `来自 ${sender.name}`)
              : t("Received task", "收到的任务")}
          </span>
        )}
        {role && <span>{role.name}</span>}
        <span>
          {task.target.mode === "terminal"
            ? t("Terminal", "终端")
            : t("Conversation", "会话")}
        </span>
        <span>
          {task.target.worktree === "new"
            ? t("New worktree", "新建工作树")
            : t("Current workspace", "当前工作区")}
        </span>
      </div>
      {deps.length > 0 && (
        <section>
          <h3>{t("Depends on", "前置任务")}</h3>
          <div className="orch-actions">
            {deps.map((dep) => (
              <Button
                size="small"
                variant="outline"
                key={dep.id}
                onClick={() => select(dep.id)}
              >
                {dep.title}
              </Button>
            ))}
          </div>
        </section>
      )}
      {!!task.body && <p className="orch-spec">{task.body}</p>}
      <div className="orch-actions">
        {task.status === "ready" && (
          <Button
            size="small"
            variant="primary"
            disabled={busy}
            onClick={() => run("start", task.id)}
          >
            {task.source
              ? t("Accept and start", "接单并启动")
              : t("Start task", "启动任务")}
          </Button>
        )}
        {!task.source &&
          (task.status === "failed" || task.status === "cancelled") && (
            <Button
              size="small"
              disabled={busy}
              onClick={() => run("retry", task.id)}
            >
              {t("Retry", "重试")}
            </Button>
          )}
        {live && !current?.stopRequested && (
          <Button
            size="small"
            variant="outline"
            disabled={busy}
            onClick={() => run("stop", task.id)}
          >
            {t("Stop", "停止")}
          </Button>
        )}
        {!task.currentDispatchId && live && (
          <Button
            size="small"
            variant="outline"
            disabled={busy}
            onClick={() => show({ type: "openGate", id: task.id })}
          >
            {t("Request decision", "请求决策")}
          </Button>
        )}
        {current && task.status === "dispatched" && (
          <Button
            size="small"
            variant="outline"
            disabled={busy}
            onClick={() => show({ type: "send", id: current.id })}
          >
            {t("Message worker", "给执行者发消息")}
          </Button>
        )}
      </div>
      {!!gates.length && (
        <section>
          <h3>{t("Decisions", "决策")}</h3>
          {gates.map((g) => (
            <div className="orch-record" key={g.id}>
              <strong>{g.question}</strong>
              {g.status === "resolved" ? (
                <p>{g.resolution}</p>
              ) : (
                <Button
                  size="small"
                  variant="outline"
                  disabled={busy}
                  onClick={() => show({ type: "resolveGate", id: g.id })}
                >
                  {t("Resolve", "作出决策")}
                </Button>
              )}
            </div>
          ))}
        </section>
      )}
      {!!messages.length && (
        <section>
          <h3>{t("Messages", "消息")}</h3>
          {messages.map((m) => (
            <div className="orch-record" key={m.id}>
              <small>{titles[m.kind]}</small>
              <p>{m.body}</p>
              {!task.source &&
                m.kind === "question" &&
                !m.answeredBy &&
                m.to === "coordinator" &&
                m.dispatchId === task.currentDispatchId && (
                  <Button
                    size="small"
                    variant="outline"
                    disabled={busy}
                    onClick={() => show({ type: "answer", id: m.id })}
                  >
                    {t("Answer", "答复")}
                  </Button>
                )}
            </div>
          ))}
        </section>
      )}
      {!!attempts.length && (
        <section>
          <h3>{t("Attempts", "执行记录")}</h3>
          {attempts.map((attempt) => (
            <div className="orch-record" key={attempt.id}>
              <div className="orch-machine-row">
                <strong>
                  {t(
                    `Attempt ${attempt.attempt}`,
                    `第 ${attempt.attempt} 次执行`,
                  )}
                </strong>
                <span className="orch-muted">
                  {attempt.awaitingInput &&
                  attempt.id === task.currentDispatchId &&
                  task.status === "dispatched"
                    ? t("Waiting for input", "等待执行端处理")
                    : attemptStatus(attempt.status, t)}
                </span>
              </div>
              {attempt.body &&
                !messages.some(
                  (m) => m.dispatchId === attempt.id && m.body === attempt.body,
                ) && <p>{attempt.body}</p>}
              {attempt.id === task.currentDispatchId &&
                (attempt.target.kind === "peer"
                  ? Boolean(
                      attempt.binding &&
                        attempt.peerStatus &&
                        !["ready", "pending", "blocked"].includes(
                          attempt.peerStatus,
                        ),
                    )
                  : Boolean(
                      attempt.binding?.sessionId || attempt.binding?.terminalId,
                    )) && (
                  <Button
                    size="small"
                    variant="quiet"
                    disabled={busy}
                    onClick={() => open(attempt)}
                  >
                    <ExternalLink size={14} />
                    {t("Open execution", "打开执行详情")}
                  </Button>
                )}
            </div>
          ))}
        </section>
      )}
    </article>
  );
}
