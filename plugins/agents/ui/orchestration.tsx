import { useCallback, useEffect, useRef, useState } from "react";
import { yomni } from "@yomni/plugin-sdk";
import { mountPlugin, usePluginSnapshot } from "@yomni/plugin-sdk/react";
import { Button, Dialog, IconButton, Select, UiProvider } from "@yomni/ui";
import {
  ChevronRight,
  GitBranch,
  List,
  Monitor,
  Plus,
  RefreshCw,
} from "@yomni/ui/icons";
import type {
  OrchestrationAction,
  OrchestrationDispatch,
  OrchestrationSnapshot,
} from "../shared/orchestration";
import {
  TaskForm,
  TextDialog,
  taskStatus,
  type Option,
  type PairingAction,
  type PeerDirectory,
  type Translate,
} from "./orchestration/components";
import { TaskDetail, type DetailInput } from "./orchestration/detail";
import { TaskGraph } from "./orchestration/graph";
import { MachineDialog } from "./orchestration/machines";
import "@yomni/ui/styles.css";
import "./orchestration/style.css";

type Action = OrchestrationAction | { type: "stop"; taskId: string };
type Modal = DetailInput | { type: "createRun" | "createTask" | "machines" };
type Transcript = { role: "user" | "assistant"; content: string }[];
const emptyDirectory: PeerDirectory = { peers: [], grants: [] };
const command = async <T,>(id: string, input: unknown): Promise<T> =>
  (await yomni.command.execute(
    "yomni.agents.orchestration." + id,
    input,
  )) as unknown as T;

function Board({
  sessionId,
  t,
  roles,
  visible,
}: {
  sessionId: string;
  t: Translate;
  roles: Option[];
  visible: boolean;
}) {
  const [state, setState] = useState<OrchestrationSnapshot>();
  const [directory, setDirectory] = useState<PeerDirectory>(emptyDirectory);
  const [selectedRun, setRun] = useState("");
  const [selectedTask, setTask] = useState("");
  const [graph, setGraph] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<
    "load" | "action" | "peers" | "open" | null
  >(null);
  const [modal, setModal] = useState<Modal>();
  const [remote, setRemote] = useState<{
    attempt: OrchestrationDispatch;
    transcript: Transcript;
  }>();
  const running = useRef(false);
  const pendingChange = useRef<
    { fingerprint: string; requestId: string } | undefined
  >(undefined);
  const alive = useRef(true);
  const select = (next: OrchestrationSnapshot) => {
    if (alive.current && next.sessionId === sessionId)
      setState((prev) =>
        !prev || next.revision >= prev.revision ? next : prev,
      );
  };
  const refresh = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    try {
      select(await command<OrchestrationSnapshot>("read", {}));
      if (alive.current) setProblem((last) => (last === "load" ? null : last));
    } catch {
      if (alive.current) setProblem("load");
    } finally {
      running.current = false;
    }
  }, [sessionId]);
  const refreshPeers = useCallback(async () => {
    try {
      const data = await command<PeerDirectory>("peers", {});
      if (alive.current) setDirectory(data);
      return true;
    } catch {
      if (alive.current) setProblem("peers");
      return false;
    }
  }, []);
  useEffect(() => {
    alive.current = true;
    if (!visible) return;
    void refresh();
    void refreshPeers();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, 1500);
    return () => {
      alive.current = false;
      window.clearInterval(timer);
    };
  }, [refresh, refreshPeers, visible]);
  const run =
    state?.runs.find((r) => r.id === selectedRun) ?? state?.runs.at(-1);
  const tasks = state?.tasks.filter((task) => task.runId === run?.id) ?? [];
  const task = tasks.find((item) => item.id === selectedTask);
  function show(next: Modal) {
    setProblem(null);
    setModal(next);
  }
  function close() {
    setModal(undefined);
    setProblem(null);
    pendingChange.current = undefined;
  }
  async function change(action: Action) {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const fingerprint = JSON.stringify(action);
      if (pendingChange.current?.fingerprint !== fingerprint) {
        pendingChange.current = { fingerprint, requestId: crypto.randomUUID() };
      }
      const { requestId } = pendingChange.current;
      const creates =
        action.type === "createRun" || action.type === "createTask";
      const value = await command<OrchestrationSnapshot>("mutate", {
        ...action,
        requestId,
        ...(creates ? { id: requestId } : {}),
      });
      select(value);
      if (action.type === "createRun") {
        setRun(requestId);
        setTask("");
      }
      if (action.type === "createTask") setTask(requestId);
      close();
    } catch {
      setProblem("action");
    } finally {
      setBusy(false);
    }
  }
  async function open(attempt: OrchestrationDispatch) {
    setBusy(true);
    setProblem(null);
    try {
      const result = await command<{
        sessionId?: string;
        transcript?: Transcript;
      } | null>("open", { taskId: attempt.taskId, dispatchId: attempt.id });
      if (Array.isArray(result?.transcript))
        setRemote({ attempt, transcript: result.transcript });
      else if (attempt.target.kind === "local" && result?.sessionId)
        await yomni.openConversation(result.sessionId);
    } catch {
      setProblem("open");
    } finally {
      setBusy(false);
    }
  }
  const error =
    problem === "load"
      ? t(
          "Could not load tasks. Refresh to retry.",
          "无法读取任务，请刷新重试。",
        )
      : problem === "action"
        ? t(
            "Could not apply this change. Check the task status and machine connection, then retry.",
            "操作未完成，请检查任务状态和执行机器的连接后重试。",
          )
        : problem === "peers"
          ? t(
              "Could not load machines. Refresh to retry.",
              "无法读取执行机器，请刷新重试。",
            )
          : problem === "open"
            ? t(
                "Could not open this execution. Check that its conversation or terminal is available.",
                "无法打开本次执行，请检查对应会话或终端是否仍可用。",
              )
            : "";
  const entryName = t("New run", "新建编排");
  const machineName = t("Machines", "执行机器");
  const refreshName = t("Refresh", "刷新");
  const detailText =
    modal?.type === "answer"
      ? [t("Answer question", "答复提问"), t("Answer", "答复")]
      : modal?.type === "resolveGate"
        ? [t("Resolve decision", "作出决策"), t("Decision", "决策结果")]
        : modal?.type === "openGate"
          ? [t("Request decision", "请求决策"), t("Question", "待决问题")]
          : [t("Message worker", "给执行者发消息"), t("Message", "消息")];
  return (
    <main className="orch-board">
      <header className="orch-toolbar">
        {run && state && (
          <Select
            label={t("Run", "编排")}
            value={run.id}
            onValueChange={(value) => {
              setRun(value);
              setTask("");
            }}
            options={state.runs.map((r) => ({
              value: r.id,
              label:
                r.title === "Incoming assignments" &&
                state.tasks.some((item) => item.source && item.runId === r.id)
                  ? t("Incoming assignments", "收到的任务")
                  : r.title,
            }))}
          />
        )}
        <div className="orch-toolbar-buttons">
          {run && (
            <IconButton
              aria-label={entryName}
              title={entryName}
              variant="quiet"
              onClick={() => show({ type: "createRun" })}
            >
              <Plus size={15} />
            </IconButton>
          )}
          <IconButton
            aria-label={machineName}
            title={machineName}
            variant="quiet"
            onClick={async () => {
              if (await refreshPeers()) show({ type: "machines" });
            }}
          >
            <Monitor size={15} />
          </IconButton>
          <IconButton
            aria-label={refreshName}
            title={refreshName}
            variant="quiet"
            onClick={() => {
              setProblem(null);
              void refresh();
              void refreshPeers();
            }}
          >
            <RefreshCw size={15} />
          </IconButton>
        </div>
      </header>
      {error && !remote && (!modal || problem !== "action") && (
        <p role="alert" className="orch-error">
          {error}
        </p>
      )}
      {!state ? (
        !error && (
          <p className="orch-muted">{t("Loading tasks…", "正在读取任务…")}</p>
        )
      ) : !run ? (
        <div className="orch-empty">
          <GitBranch size={21} />
          <h2>{t("No runs yet", "暂无编排")}</h2>
          <Button
            size="small"
            variant="outline"
            onClick={() => show({ type: "createRun" })}
          >
            <Plus size={14} />
            {entryName}
          </Button>
        </div>
      ) : task ? (
        <TaskDetail
          {...{ task, state, directory, roles, t, busy, show, open }}
          back={() => setTask("")}
          select={setTask}
          run={(type, taskId) => void change({ type, taskId })}
        />
      ) : (
        <>
          <div className="orch-subhead">
            <h2>{t("Tasks", "任务")}</h2>
            {tasks.length > 0 && (
              <IconButton
                variant="quiet"
                aria-label={
                  graph
                    ? t("List view", "列表视图")
                    : t("Dependency graph", "依赖图")
                }
                title={
                  graph
                    ? t("List view", "列表视图")
                    : t("Dependency graph", "依赖图")
                }
                onClick={() => setGraph(!graph)}
              >
                {graph ? <List size={15} /> : <GitBranch size={15} />}
              </IconButton>
            )}
            <Button
              variant="outline"
              size="small"
              onClick={() => show({ type: "createTask" })}
            >
              <Plus size={14} />
              {t("New task", "新建任务")}
            </Button>
          </div>
          {!tasks.length ? (
            <p className="orch-empty">{t("No tasks yet", "暂无任务")}</p>
          ) : graph ? (
            <TaskGraph
              tasks={tasks}
              dispatches={state.dispatches}
              select={setTask}
              t={t}
            />
          ) : (
            <ul className="orch-task-list">
              {tasks.map((item) => {
                const attention =
                  state.gates.some(
                    (g) => g.taskId === item.id && g.status === "open",
                  ) ||
                  (!item.source &&
                    state.messages.some(
                      (m) =>
                        m.taskId === item.id &&
                        m.dispatchId === item.currentDispatchId &&
                        m.kind === "question" &&
                        !m.answeredBy &&
                        m.to === "coordinator",
                    ));
                return (
                  <li key={item.id}>
                    <Button variant="quiet" onClick={() => setTask(item.id)}>
                      <strong>{item.title}</strong>
                      <span className="orch-status" data-status={item.status}>
                        {attention
                          ? t("Needs input", "待答复")
                          : taskStatus(
                              item,
                              t,
                              state.dispatches.find(
                                (d) => d.id === item.currentDispatchId,
                              ),
                            )}
                      </span>
                      <ChevronRight size={14} />
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
      {modal?.type === "createRun" && (
        <TextDialog
          title={entryName}
          prompt={t("Run name", "编排名称")}
          label={t("Create", "创建")}
          multiline={false}
          {...{ t, busy, close, error }}
          confirm={(title) => void change({ type: "createRun", title })}
        />
      )}
      {modal?.type === "createTask" && run && (
        <TaskForm
          {...{ roles, tasks, t, busy, close, error }}
          peers={directory.peers}
          save={(title, spec, deps, target) =>
            void change({
              type: "createTask",
              runId: run.id,
              title,
              spec,
              deps,
              target,
            })
          }
        />
      )}
      {modal?.type === "machines" && (
        <MachineDialog
          {...{ directory, close, t }}
          copy={(text) => yomni.copyText(text)}
          pair={async (action: PairingAction) => {
            const result = await command<
              PeerDirectory & { invitation?: string }
            >("pairing", action);
            setDirectory({ peers: result.peers, grants: result.grants });
            return result;
          }}
        />
      )}
      {remote && (
        <Dialog
          open
          title={task?.title ?? t("Remote execution", "远端执行详情")}
          className="orch-dialog"
          size="wide"
          onOpenChange={(open) => {
            if (!open) {
              setRemote(undefined);
              setProblem(null);
            }
          }}
          footer={
            <Button
              size="small"
              variant="outline"
              disabled={busy}
              onClick={() => void open(remote.attempt)}
            >
              <RefreshCw size={14} />
              {refreshName}
            </Button>
          }
        >
          {error && (
            <p className="orch-error" role="alert">
              {error}
            </p>
          )}
          {!remote.transcript.length ? (
            <p className="orch-muted">
              {t("No conversation output yet.", "尚无会话输出。")}
            </p>
          ) : (
            <ol className="orch-transcript">
              {remote.transcript.map((message, index) => (
                <li key={index}>
                  <strong>
                    {message.role === "assistant"
                      ? t("Worker", "执行者")
                      : t("User", "用户")}
                  </strong>
                  <p>{message.content}</p>
                </li>
              ))}
            </ol>
          )}
        </Dialog>
      )}
      {modal && "id" in modal && (
        <TextDialog
          title={detailText[0]!}
          prompt={detailText[1]!}
          label={
            modal.type === "openGate"
              ? t("Request", "提交请求")
              : t("Send", "发送")
          }
          {...{ t, busy, close, error }}
          confirm={(value) => {
            const { type, id } = modal;
            void change(
              type === "answer"
                ? { type, messageId: id, body: value }
                : type === "resolveGate"
                  ? { type, gateId: id, resolution: value }
                  : type === "openGate"
                    ? { type, taskId: id, question: value }
                    : { type, dispatchId: id, body: value },
            );
          }}
        />
      )}
    </main>
  );
}

function OrchestrationPanel() {
  const { snapshot, error } = usePluginSnapshot();
  const zh =
    snapshot?.locale.startsWith("zh") ?? navigator.language.startsWith("zh");
  const t: Translate = (english, chinese) => (zh ? chinese : english);
  useEffect(() => {
    document.documentElement.lang = zh ? "zh-CN" : "en";
  }, [zh]);
  useEffect(() => {
    if (snapshot) void yomni.ready().catch(() => {});
  }, [Boolean(snapshot)]);
  const data = snapshot?.view.data as
    | { sessionId: string; roles: Option[] }
    | undefined;
  return (
    <UiProvider
      theme={snapshot?.theme?.mode ?? "system"}
      accent={snapshot?.theme?.accent}
      density="compact"
      locale={zh ? "zh-CN" : "en"}
      className="orch-root"
      style={Object.fromEntries(
        Object.entries(snapshot?.theme?.colors ?? {}).map(([key, value]) => [
          "--yomni-" + key,
          value,
        ]),
      )}
    >
      {data ? (
        <Board
          key={data.sessionId}
          {...data}
          visible={snapshot?.visible !== false}
          t={t}
        />
      ) : (
        error && (
          <p className="orch-error" role="alert">
            {t(
              "Reopen this panel from the team conversation.",
              "请从团队会话重新打开面板。",
            )}
          </p>
        )
      )}
    </UiProvider>
  );
}

mountPlugin(<OrchestrationPanel />);
