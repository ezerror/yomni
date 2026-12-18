import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SCHEDULED_ROLE_START_REJECTED } from "@yomni/contracts";
import type {
  DelegateDefinition,
  ModelSelection,
  PluginContext,
} from "@yomni/contracts";
import type { ConversationWorkflowSnapshot } from "@yomni/contracts/conversation-workflow";
import type { RunExecutionTarget } from "@yomni/contracts/run-execution";
import { runSchedulingClient } from "@yomni/plugin-sdk/run-execution";
import { displayMessageContent } from "@yomni/plugin-sdk/conversation-content";
import type { OrchestrationBinding } from "../shared/orchestration.ts";

export interface WorkerLaunch {
  dispatchId: string;
  projectId: string;
  coordinatorSessionId: string;
  title: string;
  task: string;
  worktree: "current" | "new";
  mode: "chat" | "terminal";
  roleId?: string | undefined;
}

interface Receipt {
  fingerprint: string;
  target: RunExecutionTarget;
  binding: OrchestrationBinding;
  starting: boolean;
  rejected?: boolean;
  mode: WorkerLaunch["mode"];
  cancelled?: boolean;
}

export interface WorkerInspection {
  outcome: "running" | "succeeded" | "failed" | "cancelled" | "unknown";
  body: string;
  binding?: OrchestrationBinding;
  waitingForInput?: boolean;
}

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export class OrchestrationExecution {
  private readonly pending = new Map<string, Promise<unknown>>();
  private readonly host: PluginContext;
  constructor(host: PluginContext) {
    this.host = host;
  }

  private async locked<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const operation = (this.pending.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(fn);
    this.pending.set(key, operation);
    try {
      return await operation;
    } finally {
      if (this.pending.get(key) === operation) this.pending.delete(key);
    }
  }

  private service(alias: string) {
    const handle = this.host.services?.[alias];
    if (!handle)
      throw new Error(
        `Enable the provider for ${alias} before running this task.`,
      );
    return handle;
  }

  private scheduling(projectId: string) {
    return runSchedulingClient(this.service("runScheduling"), {
      projectId,
      signal: this.host.signal,
    });
  }

  private async conversation(projectId: string, sessionId: string, read: "get" | "getForDisplay" = "get") {
    const doc = (await this.service("workerConversations").call(
      read,
      { args: [sessionId] },
      { projectId, sessionId, signal: this.host.signal },
    )) as ConversationWorkflowSnapshot | null;
    if (
      !doc ||
      doc.id !== sessionId ||
      doc.projectId !== projectId ||
      doc.deletedAt ||
      doc.archived
    )
      throw new Error("Open an active conversation in this project.");
    return doc;
  }

  async binding(projectId: string, coordinatorSessionId: string, read: "get" | "getForDisplay" = "get") {
    const doc = await this.conversation(projectId, coordinatorSessionId, read);
    const team = doc.executionBinding;
    if (
      doc.delegationSource ||
      doc.delegateExecution ||
      !team ||
      team.owner !== this.host.pluginId ||
      team.kind !== "team"
    )
      throw new Error(
        "Start a conversation with an Agents team before dispatching a worker.",
      );
    const reports = new Set(team.reportsTo?.map((edge) => edge.memberId));
    const roles = team.members.filter((role) => !reports.has(role.id));
    const target: RunExecutionTarget = {
      projectId,
      sessionId: coordinatorSessionId,
      selection:
        team.modelPolicy === "conversation"
          ? (doc.modelSelection ?? team.execution.selection)
          : team.execution.selection,
      ...(doc.workspaceBinding?.resourceId
        ? { workspaceResource: doc.workspaceBinding.resourceId }
        : {}),
    };
    return { target, roles };
  }

  private file(dispatchId: string) {
    return join(
      this.host.storagePath,
      "worker-runs",
      digest(dispatchId) + ".json",
    );
  }

  private async receipt(dispatchId: string): Promise<Receipt | undefined> {
    try {
      return JSON.parse(
        await readFile(this.file(dispatchId), "utf8"),
      ) as Receipt;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  private async cancelledBeforeLaunch(dispatchId: string) {
    try {
      await access(this.file(dispatchId) + ".cancelled");
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }

  private async save(dispatchId: string, value: Receipt) {
    const path = this.file(dispatchId);
    await mkdir(join(this.host.storagePath, "worker-runs"), {
      recursive: true,
    });
    const temp = path + "." + randomUUID() + ".tmp";
    await writeFile(temp, JSON.stringify(value), { flag: "wx" });
    await rename(temp, path);
  }

  async launch(
    input: WorkerLaunch,
    onPrepared?: (binding: OrchestrationBinding) => Promise<void>,
  ): Promise<OrchestrationBinding> {
    const {
      dispatchId,
      projectId,
      coordinatorSessionId,
      task,
      title,
      mode,
      worktree,
      roleId,
    } = input;
    if (
      !dispatchId ||
      !projectId ||
      !coordinatorSessionId ||
      !task?.trim() ||
      !title?.trim() ||
      !["terminal", "chat"].includes(mode) ||
      !["current", "new"].includes(worktree)
    )
      throw new Error("Choose a project, task and worker target.");
    const fingerprint = digest(
      JSON.stringify([
        projectId,
        coordinatorSessionId,
        task,
        title,
        mode,
        worktree,
        roleId ?? null,
      ]),
    );
    return this.locked(dispatchId, async () => {
      if (await this.cancelledBeforeLaunch(dispatchId))
        throw new Error("This dispatch was cancelled.");
      const { target: coordinator, roles } = await this.binding(
        projectId,
        coordinatorSessionId,
      );
      const role: DelegateDefinition | undefined = roleId
        ? roles.find((item) => item.id === roleId)
        : roles.length === 1
          ? roles[0]
          : undefined;
      if (!role) throw new Error("Choose one of this team's direct reports.");
      const runs = this.scheduling(projectId);
      let receipt = await this.receipt(dispatchId);
      if (receipt && receipt.fingerprint !== fingerprint)
        throw new Error("Dispatch identity belongs to a different task.");
      if (!receipt) {
        if (mode === "terminal") this.service("workerTerminal");
        const target = await runs.prepare(coordinator, title, true, {
          taskId: dispatchId,
          workbenchId: "yomni.agents.orchestration",
          reuseSession: true,
          conversationMode: "native",
          ...(worktree === "new"
            ? {
                workspace: "git-worktree" as const,
                checkout: "branch" as const,
              }
            : {}),
          presentation: {
            label: "Worker",
            locales: { "zh-CN": { title: "子智能体" } },
            icon: "workflow",
          },
        });
        const workspace =
          worktree === "new" ? await runs.workspace(target) : undefined;
        const binding: OrchestrationBinding = {
          projectId,
          sessionId: target.sessionId,
          ...(workspace?.worktreeId
            ? { worktreeId: workspace.worktreeId }
            : {}),
          ...(workspace?.branch ? { ref: workspace.branch } : {}),
        };
        receipt = { target, binding, mode, starting: false, fingerprint };
        await this.save(dispatchId, receipt);
      }
      if (receipt.cancelled) throw new Error("This dispatch was cancelled.");
      await onPrepared?.({ ...receipt.binding });
      if (receipt.binding.runId || receipt.rejected) return { ...receipt.binding };
      if (receipt.starting) {
        const observed = await runs.inspect(receipt.target);
        if (!observed.runId)
          throw new Error(
            "The previous launch is unresolved. Inspect the worker before retrying.",
          );
        receipt.binding.runId = observed.runId;
      } else {
        if (mode === "terminal") {
          receipt.binding.terminalId = await this.openTerminal(receipt);
          await this.save(dispatchId, receipt);
          await onPrepared?.({ ...receipt.binding });
        }
        receipt.starting = true;
        await this.save(dispatchId, receipt);
        const started = await runs
          .startRole(receipt.target, role, task, this.host.signal, {
            workflowTools: ["agent_worker_event"],
            teamSessionId: coordinatorSessionId,
          })
          .catch((error) => {
            console.warn("[Agents] Worker launch did not return a receipt", {
              dispatchId,
              error,
            });
            if (String(error).includes(SCHEDULED_ROLE_START_REJECTED)) return undefined;
            throw error;
          });
        if (started) receipt.binding.runId = started.runId;
        else receipt.rejected = true;
      }
      await this.save(dispatchId, receipt);
      return { ...receipt.binding };
    });
  }

  private async openTerminal(receipt: Receipt, reveal = false) {
    const { sessionId, projectId } = receipt.binding;
    if (!projectId || !sessionId)
      throw new Error("Worker conversation is unavailable.");
    const opened = (await this.service("workerTerminal").call(
      "openConversation",
      { reveal },
      {
        projectId,
        sessionId,
        signal: this.host.signal,
      },
    )) as { terminalId: string };
    return opened.terminalId;
  }

  async reopenTerminal(dispatchId: string) {
    const receipt = await this.receipt(dispatchId);
    if (!receipt || receipt.mode !== "terminal")
      throw new Error("This worker has no terminal.");
    await this.openTerminal(receipt, true);
  }

  async transcript(
    dispatchId: string,
  ): Promise<{ role: "user" | "assistant"; content: string }[]> {
    const receipt = await this.receipt(dispatchId);
    if (!receipt?.binding.projectId || !receipt.binding.sessionId)
      throw new Error("Worker conversation is unavailable.");
    const doc = await this.conversation(
      receipt.binding.projectId,
      receipt.binding.sessionId,
    );
    if (
      doc.scheduledSource?.owner !== this.host.pluginId ||
      doc.scheduledSource.taskId !== dispatchId ||
      doc.scheduledSource.workbenchId !== "yomni.agents.orchestration"
    )
      throw new Error("Worker conversation belongs to another dispatch.");
    const result: { role: "user" | "assistant"; content: string }[] = [];
    let remaining = 24_000;
    for (
      let i = doc.messages.length - 1;
      i >= 0 && result.length < 40 && remaining > 0;
      i--
    ) {
      const item = doc.messages[i]!;
      if (
        (item.role !== "user" && item.role !== "assistant") ||
        item.setupActivity ||
        item.continuationOf ||
        item.delegationReport ||
        item.runInterruption
      )
        continue;
      const content = displayMessageContent(item).slice(
        -Math.min(6000, remaining),
      );
      if (content.trim()) {
        result.push({ role: item.role, content });
        remaining -= content.length;
      }
    }
    return result.reverse();
  }

  async inspect(dispatchId: string): Promise<WorkerInspection> {
    return this.locked(dispatchId, async () => {
      const receipt = await this.receipt(dispatchId);
      if (!receipt && (await this.cancelledBeforeLaunch(dispatchId)))
        return { outcome: "cancelled", body: "" };
      if (!receipt)
        return { outcome: "unknown", body: "Worker launch has no receipt." };
      const binding = receipt.binding;
      if (receipt.rejected) return { outcome: "failed", binding,
        body: "The worker could not start. Check the team's model and tool availability, then retry." };
      const runs = this.scheduling(binding.projectId!);
      if (receipt.cancelled && !binding.runId)
        return { outcome: "cancelled", body: "", binding };
      if (!binding.runId) {
        if (!receipt.starting)
          return {
            outcome: "unknown",
            body: "Worker has been prepared and has not started.",
            binding,
          };
        const observed = await runs.inspect(receipt.target);
        if (!observed.runId)
          return {
            outcome: "unknown",
            body: "Worker start is unresolved.",
            binding,
          };
        binding.runId = observed.runId;
        await this.save(dispatchId, receipt);
      }
      const snapshot = await runs.snapshot(receipt.target, binding.runId);
      const outcome =
        snapshot.outcome === "completed"
          ? "succeeded"
          : snapshot.outcome === "interrupted"
            ? "failed"
            : snapshot.outcome;
      return {
        outcome,
        body: snapshot.text,
        binding: { ...binding },
        ...(snapshot.waitingForInput ? { waitingForInput: true } : {}),
      };
    });
  }

  async stop(dispatchId: string) {
    return this.locked(dispatchId, async () => {
      const receipt = await this.receipt(dispatchId);
      if (!receipt) {
        await mkdir(join(this.host.storagePath, "worker-runs"), {
          recursive: true,
        });
        await writeFile(this.file(dispatchId) + ".cancelled", "");
        return;
      }
      if (receipt.rejected) return;
      const runs = this.scheduling(receipt.binding.projectId!);
      const runId =
        receipt.binding.runId ??
        (receipt.starting
          ? (await runs.inspect(receipt.target)).runId
          : undefined);
      if (!runId && receipt.starting)
        throw new Error(
          "Worker start is unresolved. Inspect the worker before cancelling.",
        );
      if (runId) {
        await runs.stop(receipt.target, runId);
        receipt.binding.runId = runId;
      }
      receipt.cancelled = true;
      await this.save(dispatchId, receipt);
    });
  }

  private async send(
    projectId: string,
    sessionId: string,
    messageId: string,
    body: string,
    selection: ModelSelection,
  ) {
    if (!messageId || !body.trim())
      throw new Error("Provide a message to deliver.");
    const id = digest(
      JSON.stringify([this.host.pluginId, projectId, sessionId, messageId]),
    )
      .slice(0, 32)
      .replace(
        /^(........)(....)(....)(....)(............)$/,
        "$1-$2-$3-$4-$5",
      );
    const content = `[Orchestration message]\n${body}`;
    const scope = { projectId, sessionId, signal: this.host.signal };
    const doc = await this.conversation(projectId, sessionId);
    const previous = [...(doc.pendingInputs ?? []), ...doc.messages].find(
      (item) => item.id === id,
    );
    if (previous) {
      if (previous.content !== content)
        throw new Error("Message identity was reused with different content.");
      return undefined;
    }
    try {
      // The transport checks its durable receipt before reporting that the session is busy.
      const started = (await this.service("workerInput").call(
        "start",
        {
          sessionId,
          content,
          selection,
          idempotencyKey: id,
        },
        scope,
      )) as { runId: string };
      return started.runId;
    } catch (error) {
      if (!String(error).includes("CONVERSATION_INPUT_BUSY")) throw error;
    }
    const live = await this.conversation(projectId, sessionId);
    if (!live.run)
      throw new Error("The current turn just ended. Retry this delivery.");
    await this.service("workerControl").call(
      "enqueue",
      {
        args: [
          {
            runId: live.run.runId,
            sessionId,
            projectId,
            messageId: id,
            content,
            timing: "steer",
          },
        ],
      },
      scope,
    );
    return live.run.runId;
  }

  async deliver(dispatchId: string, messageId: string, body: string) {
    return this.locked(dispatchId, async () => {
      const receipt = await this.receipt(dispatchId);
      if (!receipt || receipt.cancelled)
        throw new Error("Worker is unavailable.");
      const { projectId, sessionId } = receipt.binding;
      const conversation = await this.conversation(projectId!, sessionId!);
      if (
        conversation.scheduledSource?.owner !== this.host.pluginId ||
        conversation.scheduledSource.taskId !== dispatchId ||
        !conversation.delegateExecution
      )
        throw new Error(
          "Worker conversation is unavailable for this dispatch.",
        );
      const runId = await this.send(
        projectId!,
        sessionId!,
        messageId,
        body,
        conversation.delegateExecution.selection,
      );
      if (runId && runId !== receipt.binding.runId) {
        receipt.binding.runId = runId;
        await this.save(dispatchId, receipt);
      }
    });
  }

  async deliverCoordinator(
    projectId: string,
    sessionId: string,
    messageId: string,
    body: string,
  ) {
    await this.locked("message:" + sessionId, async () => {
      const { target } = await this.binding(projectId, sessionId);
      await this.send(projectId, sessionId, messageId, body, target.selection);
    });
  }
}
