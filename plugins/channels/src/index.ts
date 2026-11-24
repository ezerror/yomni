import type { PluginContext } from "@yomni/contracts/plugin";
import type { DesktopPluginCapabilities } from "@yomni/plugin-sdk/desktop";
import type { AgentPluginCapabilities } from "@yomni/plugin-sdk/agent";

import { join } from "node:path";
import type { PluginModule } from "@yomni/plugin-sdk";
import type {
  ProjectSnapshot,
  ServiceHandle,
  ConversationExecutorCatalog,
} from "@yomni/contracts";
import { adapterFactories } from "./adapters";
import { ChannelStore } from "./store";
import {
  ChannelRuntime,
  type ChannelInteraction,
  type ChannelRunSnapshot,
  type ChannelRuntimePorts,
} from "./runtime";
import { channelsUi } from "./ui";
import type { ChannelAttachment } from "./types";

type DomainPluginContext = PluginContext &
  DesktopPluginCapabilities &
  AgentPluginCapabilities;

function attachmentKind(mimeType?: string): ChannelAttachment["kind"] {
  const type = mimeType?.trim().toLowerCase();
  return type?.startsWith("image/")
    ? "image"
    : type?.startsWith("audio/")
      ? "audio"
      : type?.startsWith("video/")
        ? "video"
        : "file";
}

let active: ChannelRuntime | undefined;
export const deactivate = async (): Promise<void> => {
  await active?.shutdown();
  active = undefined;
};
export const activate: PluginModule<DomainPluginContext>["activate"] = async (
  host,
) => {
  if (!host.localData)
    throw new Error("Encrypted local storage is unavailable");
  const requireService = (name: string): ServiceHandle => {
    const service = host.services?.[name];
    if (!service)
      throw new Error(`Required channel service unavailable: ${name}`);
    return service;
  };
  const projects = requireService("projects"),
    conversations = requireService("conversations"),
    runs = requireService("runs"),
    interactions = requireService("interactions");
  const scope = (projectId: string, sessionId?: string) => ({
    projectId,
    sessionId,
    signal: host.resources?.signal({ projectId }) ?? host.signal,
  });
  const ports: ChannelRuntimePorts = {
    projectSignal: (projectId) =>
      host.resources?.signal({ projectId }) ?? host.signal,
    async projects() {
      return (
        (await projects.call(
          "list",
          {},
          { signal: host.signal },
        )) as ProjectSnapshot
      ).items.map(({ id, name }) => ({ id, name }));
    },
    async models(projectId) {
      return (
        (await runs.call("options", {}, scope(projectId))) as {
          models: Awaited<ReturnType<ChannelRuntimePorts["models"]>>;
        }
      ).models;
    },
    async executors(projectId) {
      return (
        (
          (await runs.call("options", {}, scope(projectId))) as {
            executors?: ConversationExecutorCatalog;
          }
        ).executors?.items ?? []
      );
    },
    async create(projectId, title) {
      const created = (await conversations.call(
        "create",
        { projectId },
        scope(projectId),
      )) as { id: string };
      await conversations.call(
        "update",
        { id: created.id, patch: { title: title.slice(0, 120) } },
        scope(projectId, created.id),
      );
      return created.id;
    },
    async start(account, sessionId, content, attachments, idempotencyKey) {
      return (await runs.call(
        "start",
        {
          sessionId,
          content,
          selection: account.selection,
          ...(account.executor ? { executor: account.executor } : {}),
          attachments: attachments
            .filter((item) => item.data)
            .map((item) => ({
              name: item.name,
              ...(item.mimeType ? { mimeType: item.mimeType } : {}),
              bytes: Array.from(item.data!),
            })),
          idempotencyKey,
        },
        scope(account.projectId, sessionId),
      )) as { runId: string };
    },
    async snapshot(projectId, sessionId, runId) {
      const snapshot = (await runs.call(
        "snapshot",
        { sessionId, ...(runId ? { runId } : {}) },
        scope(projectId, sessionId),
      )) as Omit<
        ChannelRunSnapshot,
        "attachments" | "interactions" | "status"
      > & {
        status: string;
        attachments?: { name: string; mimeType?: string; bytes: number[] }[];
      };
      const requests = (await interactions.call(
        "list",
        { sessionId, ...(snapshot.runId ? { runId: snapshot.runId } : {}) },
        scope(projectId, sessionId),
      )) as (Omit<ChannelInteraction, "kind"> & {
        kind: "approval" | "question";
        questions?: { multiSelect?: boolean }[];
      })[];
      const status: ChannelRunSnapshot["status"] = [
        "starting",
        "running",
        "pause-requested",
        "paused",
      ].includes(snapshot.status)
        ? "running"
        : snapshot.status === "completed"
          ? "completed"
          : snapshot.status === "cancelled"
            ? "cancelled"
            : snapshot.status === "idle"
              ? "idle"
              : "error";
      return {
        ...snapshot,
        status,
        attachments: snapshot.attachments?.map(({ bytes, ...attachment }) => ({
          ...attachment,
          kind: attachmentKind(attachment.mimeType),
          data: new Uint8Array(bytes),
        })),
        interactions: requests.map((request) => ({
          ...request,
          multiple: request.questions?.[0]?.multiSelect,
          kind:
            request.kind === "question"
              ? request.choices?.length
                ? ("confirm" as const)
                : ("prompt" as const)
              : ("approval" as const),
        })),
      };
    },
    async stop(projectId, sessionId, runId) {
      await runs.call(
        "stop",
        { sessionId, ...(runId ? { runId } : {}) },
        scope(projectId, sessionId),
      );
    },
    async respond(projectId, sessionId, id, value, runId) {
      await interactions.call(
        "respond",
        { sessionId, id, value, ...(runId ? { runId } : {}) },
        scope(projectId, sessionId),
      );
    },
  };
  const store = new ChannelStore(
    join(host.storagePath, "channels.json"),
    host.localData,
  );
  await store.initialize();
  const runtime = new ChannelRuntime(
    store,
    ports,
    adapterFactories,
    host.signal,
    () => host.invalidateUi?.(),
  );
  active = runtime;
  host.signal.addEventListener(
    "abort",
    () => {
      void runtime.shutdown();
    },
    { once: true },
  );
  await runtime.initialize();
  return { renderers: channelsUi(runtime) };
};
