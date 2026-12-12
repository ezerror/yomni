import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  ModelSelection,
  PluginContext,
  ToolContext,
  PluginUiRenderer,
} from "@yomni/contracts";
import {
  runSchedulingClient,
  type RunExecutionTarget,
} from "@yomni/plugin-sdk/run-execution";
import { WorkspaceResourceClient } from "@yomni/plugin-sdk/workspace-resources";
import { conversationRecordsClient } from "@yomni/plugin-sdk/conversation-records";
import { gitRunner } from "./git";

export const comparisonPanel = "yomni.project-actions.model-comparison";
interface Member {
  model: string;
  profile: string;
  selection: ModelSelection;
  target?: RunExecutionTarget;
  runId?: string;
  failed?: boolean;
}
interface Comparison {
  id: string;
  prompt: string;
  commit: string;
  createdAt: number;
  members: Member[];
}
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const key = (profile: string, model: string) =>
  JSON.stringify([profile, model]);
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

export function modelComparison(host: PluginContext) {
  const active = new Set<string>();
  function directory(session: string) {
    return join(
      host.storagePath,
      "model-comparisons",
      createHash("sha256").update(session).digest("hex"),
    );
  }
  function scheduling(context: ToolContext) {
    const handle = host.services?.comparisonRuns;
    if (!handle) throw new Error("Enable Runs to compare models.");
    return runSchedulingClient(handle, {
      projectId: context.projectId,
      signal: context.signal,
    });
  }
  async function options(context: ToolContext) {
    const result = await scheduling(context).options(context.projectId);
    return result.models.flatMap((profile) =>
      profile.models.map((model) => ({
        key: key(profile.profileId, model),
        model,
        profile: profile.name,
        selection: {
          profileId: profile.profileId,
          model,
          reasoningEffort:
            profile.defaultEfforts?.[model] ??
            profile.efforts?.[model]?.[0] ??
            "default",
        } satisfies ModelSelection,
      })),
    );
  }
  async function store(folder: string, batch: Comparison) {
    const file = join(folder, batch.id + ".json"),
      temp = file + "." + randomUUID();
    await writeFile(temp, JSON.stringify(batch));
    await rename(temp, file);
  }
  async function batches(context: ToolContext) {
    const folder = directory(context.sessionId);
    const files = await readdir(folder).catch((e) => {
      if (missing(e)) return [];
      throw e;
    });
    const values = await Promise.all(
      files
        .filter((f) => f.endsWith(".json") && uuid.test(f.slice(0, -5)))
        .map(
          async (f) =>
            JSON.parse(await readFile(join(folder, f), "utf8")) as Comparison,
        ),
    );
    return values.sort((a, b) => b.createdAt - a.createdAt);
  }
  async function launch(
    input: { id: string; prompt: string; models: string[] },
    context: ToolContext,
  ) {
    if (
      !context.projectId ||
      !context.workspacePath ||
      !host.command ||
      !uuid.test(input.id) ||
      typeof input.prompt !== "string" ||
      !input.prompt.trim() ||
      !Array.isArray(input.models) ||
      input.models.length < 2 ||
      new Set(input.models).size !== input.models.length
    )
      throw new Error("Choose a task and at least two distinct models.");
    const folder = directory(context.sessionId),
      token = join(folder, input.id);
    if (active.has(token)) return;
    active.add(token);
    try {
      await mkdir(folder, { recursive: true });
      // A repeated submission only opens the original results, including after a restart.
      if ((await batches(context)).some((batch) => batch.id === input.id))
        return;
      const available = await options(context);
      const members: Member[] = input.models.map((id) => {
        const member = available.find((item) => item.key === id);
        if (!member)
          throw new Error("Refresh the available models and try again.");
        return {
          model: member.model,
          profile: member.profile,
          selection: member.selection,
        };
      });
      const git = gitRunner(
        host.command(context),
        context.workspacePath,
        context.signal,
      );
      const commit = (
        await git(["rev-parse", "--verify", "HEAD^{commit}"])
      ).trim();
      if (!/^[a-f0-9]{40,64}$/i.test(commit))
        throw new Error("Choose a Git repository with a commit.");
      const handle = host.services?.comparisonResources;
      if (!handle)
        throw new Error("Enable workspace resources to compare models.");
      const resource = await new WorkspaceResourceClient(handle).register(
        { path: context.workspacePath },
        { projectId: context.projectId, signal: context.signal },
      );
      const client = scheduling(context);
      const query = host.services?.comparisonRecords,
        write = host.services?.comparisonRecordChanges;
      if (!query || !write)
        throw new Error("Enable Conversations to save each model choice.");
      const records = conversationRecordsClient({ query, write });
      const batch = {
        id: input.id,
        prompt: input.prompt,
        commit,
        createdAt: Date.now(),
        members,
      };
      await store(folder, batch);
      // Start each run as soon as its worktree is ready. Runs execute independently.
      for (const [index, member] of members.entries()) {
        try {
          const parent = await client.target(
            context.projectId,
            context.sessionId,
            member.selection,
            context.projectId,
            resource.id,
          );
          member.target = await client.prepare(
            parent,
            `${member.model} · ${input.prompt.slice(0, 56)}`,
            true,
            {
              taskId: input.id + "-" + index,
              workbenchId: comparisonPanel,
              reuseSession: true,
              workspace: "git-worktree",
              checkout: "detached",
              baseCommit: commit,
              includeLocalChanges: false,
              conversationMode: "native",
              presentation: {
                label: "Model comparison",
                locales: { zh: { title: "模型对比" } },
              },
            },
          );
          await store(folder, batch);
          const childScope = {
            projectId: context.projectId,
            sessionId: member.target.sessionId,
            signal: context.signal,
          };
          const record = await records.get(
            { id: member.target.sessionId },
            childScope,
          );
          if (!record)
            throw new Error("The comparison conversation is unavailable.");
          await records.commit(
            {
              id: record.id,
              expectedRevision: record.revision,
              patch: {
                preferences: {
                  ...record.preferences,
                  modelSelection: { ...member.selection },
                },
              },
            },
            childScope,
          );
          // The submitted run follows the plugin lifetime, independently of the input panel.
          const started = await client.start(
            member.target,
            input.prompt,
            host.signal,
          );
          member.runId = started.runId;
          const current = await records
            .get({ id: member.target.sessionId }, childScope)
            .catch(() => undefined);
          if (current?.title === input.prompt.trim().slice(0, 32)) {
            await records
              .commit(
                {
                  id: current.id,
                  expectedRevision: current.revision,
                  patch: {
                    title:
                      member.model + " · " + input.prompt.trim().slice(0, 56),
                  },
                },
                childScope,
              )
              .catch(() => {
                // A simultaneous message or rename keeps its revision.
              });
          }
        } catch (error) {
          member.failed = true;
          console.warn("Model comparison launch failed", error);
        }
        await store(folder, batch);
        host.invalidateUi?.(context.sessionId);
      }
    } finally {
      active.delete(token);
    }
  }
  async function open(value: unknown, context: ToolContext) {
    const input = value as { sessionId: string; view: "diff" | "preview" };
    for (const batch of await batches(context)) {
      const index = batch.members.findIndex(
        (member) => member.target?.sessionId === input.sessionId,
      );
      const member = batch.members[index];
      if (!member?.target || !member.runId) continue;
      const review = host.services?.taskReview;
      if (!review) throw new Error("Enable Change Review and try again.");
      await review.call(
        "open",
        {
          runId: member.runId,
          view: input.view,
          taskId: batch.id + "-" + index,
          workbenchId: comparisonPanel,
        },
        {
          projectId: context.projectId,
          sessionId: member.target.sessionId,
          signal: context.signal,
        },
      );
      return { opened: true };
    }
    throw new Error("Choose a completed comparison result.");
  }
  const renderer: PluginUiRenderer = {
    id: comparisonPanel,
    scope: "conversation",
    restoreVersion: 1,
    frontend: "comparison",
    requiredPermissions: [
      "yomni.conversations.read",
      "yomni.conversations.write",
      "yomni.runs.schedule",
      "yomni.workspace-resources.manage",
      "yomni.process.spawn",
      "yomni.storage.read",
      "yomni.storage.write",
      "yomni.fs.read",
    ],
    commands: [
      "yomni.project-actions.start-comparison",
      "yomni.project-actions.open-comparison-result",
    ],
    commandLimits: { maxInputChars: 64000, timeoutMs: 180000 },
    async render(request, context) {
      const groups = await batches(context);
      const client = scheduling(context);
      const results = await Promise.all(
        groups.map(async (batch) => ({
          id: batch.id,
          prompt: batch.prompt,
          commit: batch.commit,
          members: await Promise.all(
            batch.members.map(async (member) => {
              const result =
                member.target && member.runId
                  ? await client
                      .result(member.target, member.runId)
                      .catch(() => undefined)
                  : undefined;
              return {
                model: member.model,
                profile: member.profile,
                sessionId: member.target?.sessionId,
                runId: member.runId,
                status: member.failed
                  ? "failed"
                  : (result?.outcome ??
                    (active.has(join(directory(context.sessionId), batch.id))
                      ? "starting"
                      : "unknown")),
                text: result?.text,
              };
            }),
          ),
        })),
      );
      return {
        title: request.locale.startsWith("zh") ? "模型对比" : "Compare models",
        children: [],
        data: { options: await options(context), results },
      };
    },
  };
  return { renderer, open, launch };
}
