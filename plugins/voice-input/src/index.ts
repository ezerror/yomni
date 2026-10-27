import manifest from "../pal-manifest.json";
import { definePlugin } from "@anypal/plugin-sdk";
import type {
  ToolContext,
  PluginUiRequest,
  PluginUiView,
  ComposerRequest,
  ComposerEdit,
  PluginCommandExecution,
  PluginCommandDeclaration,
} from "@anypal/contracts";
import { join } from "node:path";
import type { PluginModule } from "@anypal/plugin-sdk";
import {
  SpeechBackend,
  installationError,
  type InstallProgress,
} from "./backend";
import type { SpeechModel, StreamingModel } from "./streaming";
import { cleanTranscript, polishLocally } from "./text-polish";

export const activate: PluginModule["activate"] = async (host) => {
  const backend = new SpeechBackend(join(host.storagePath, "sensevoice"));
  let installing = false,
    recognizing = false,
    error = "";
  let progress: InstallProgress | undefined;
  const permissions = [
    "pal.audio.record",
    "pal.process.spawn",
    "pal.network.fetch",
    "pal.storage.read",
    "pal.storage.write",
  ] as const;
  const settings = async (projectId?: string) => {
    const values = (await host.config?.read(projectId))?.values ?? {};
    const model: SpeechModel =
      values.recognitionModel === "zipformer-small" ||
      values.recognitionModel === "zipformer-bilingual"
        ? values.recognitionModel
        : "sensevoice";
    const streamingModel: StreamingModel =
      values.streamingModel === "zipformer-bilingual"
        ? "zipformer-bilingual"
        : "zipformer-small";
    return {
      values,
      model,
      streamingModel,
      realtime: values.realtime === true,
      optimize: values.textCleanup !== "none",
      cleanup: String(values.textCleanup ?? "basic"),
      threads: Math.max(
        1,
        Math.min(8, Math.floor(Number(values.threads) || 2)),
      ),
    };
  };
  host.signal.addEventListener("abort", () => backend.close(), { once: true });

  const commands = (context: ToolContext) => {
    const client = host.command?.(context);
    if (!client) throw new Error("Host command client unavailable");
    return client;
  };
  const status = async (
    request: PluginUiRequest,
    context: ToolContext,
  ): Promise<PluginUiView> => {
    const config = await settings(context.projectId);
    const zh = request.locale.startsWith("zh");
    const label =
      progress?.stage === "environment"
        ? zh
          ? "创建语音环境"
          : "Creating speech environment"
        : progress?.stage === "dependencies"
          ? zh
            ? "安装语音运行库"
            : "Installing speech runtime"
          : progress?.stage === "verify"
            ? zh
              ? "验证语音环境"
              : "Verifying speech environment"
            : progress?.file === "tokens.txt"
              ? zh
                ? "下载词表"
                : "Downloading vocabulary"
              : zh
                ? "下载语音模型"
                : "Downloading speech model";
    return {
      title: zh ? "语音输入" : "Voice input",
      children: [],
      live: installing,
      audioInput: {
        ready:
          !installing &&
          (await backend.ready(config.model)) &&
          (!config.realtime || (await backend.ready(config.streamingModel))),
        preparing: installing,
        error,
        realtime: config.realtime,
        optimize: config.optimize,
        ...(progress
          ? {
              progress: {
                label,
                ...(progress.completed === undefined
                  ? {}
                  : { completed: progress.completed }),
                ...(progress.total === undefined
                  ? {}
                  : { total: progress.total }),
              },
            }
          : {}),
      },
    };
  };
  const transcribe = async (
    request: ComposerRequest,
    context: ToolContext,
  ): Promise<readonly ComposerEdit[]> => {
    const streamKey = request.audioSession
      ? JSON.stringify([
          context.projectId,
          context.sessionId,
          request.audioSession.id,
        ])
      : undefined;
    if (request.audioSession?.operation === "close") {
      backend.closeStream(streamKey!);
      return [];
    }
    const config = await settings(context.projectId);
    const lifetime = AbortSignal.any([
      host.signal,
      host.scopeSignal?.(context.projectId) ?? host.signal,
    ]);
    const signal = AbortSignal.any([context.signal, lifetime]);
    if (request.audioTask === "polish") {
      if (request.query.length > 16000)
        throw new Error("Transcript too long for cleanup");
      const text =
        config.cleanup === "ollama"
          ? await polishLocally(
              request.query,
              String(config.values.cleanupModel ?? ""),
              signal,
            )
          : config.cleanup === "none"
            ? request.query
            : cleanTranscript(request.query);
      return [{ type: "insertText", text }];
    }
    if (!request.audio) throw new Error("Recording required");
    if (request.audioSession?.operation === "chunk") {
      if (!config.realtime || installing)
        throw new Error("Live transcription is unavailable");
      const text = await backend.preview(
        streamKey!,
        request.audioSession.sequence!,
        request.audio.base64,
        config.streamingModel,
        config.threads,
        lifetime,
        signal,
      );
      return [{ type: "insertText", text }];
    }
    if (installing || recognizing) throw new Error("Speech engine is busy");
    recognizing = true;
    try {
      const text = await backend.transcribe(
        request.audio.base64,
        String(config.values.language ?? "auto"),
        config.threads,
        signal,
        config.model,
      );
      return [{ type: "insertText", text }];
    } finally {
      recognizing = false;
    }
  };
  const install = async (context: ToolContext) => {
    if (installing) return;
    const tasks = host.public?.(context).tasks;
    if (!tasks) throw new Error("Host task service unavailable");
    installing = true;
    error = "";
    progress = { stage: "environment" };
    try {
      const task = await tasks.submit({
        title: "安装本地语音模型",
        command: "pal.voice-input.install.run",
        input: {},
        scope: context.sessionId ? "session" : "project",
        key: "speech-install",
        notify: "on-failure",
      });
      void task
        .result()
        .catch((cause) => {
          if (!host.signal.aborted) error = installationError(cause);
        })
        .finally(() => {
          installing = false;
          host.invalidateUi?.();
        });
    } catch (cause) {
      installing = false;
      error = installationError(cause);
      throw cause;
    }
    host.invalidateUi?.();
  };
  const installModels = async (execution: PluginCommandExecution) => {
    if (!execution.task) throw new Error("Installation requires a host task");
    const config = await settings(execution.context.projectId);
    const signal = AbortSignal.any([
      host.signal,
      execution.task.signal,
      AbortSignal.timeout(20 * 60 * 1000),
    ]);
    try {
      await backend.install(
        String(config.values.pythonExecutable ?? "python"),
        signal,
        String(config.values.modelSource ?? "huggingface.co"),
        (next) => {
          const changed =
            progress?.stage !== next.stage || progress?.file !== next.file;
          progress = next;
          execution.task!.update({
            completed: next.completed ?? 0,
            ...(next.total === undefined ? {} : { total: next.total }),
            ...(next.stage === "download" ? { unit: "bytes" } : {}),
            message:
              {
                environment: "准备语音环境",
                dependencies: "安装依赖",
                download: "下载模型",
                verify: "验证模型",
              }[next.stage] + (next.file ? " · " + next.file : ""),
          });
          if (changed) host.invalidateUi?.();
        },
        [config.model, ...(config.realtime ? [config.streamingModel] : [])],
      );
    } catch (cause) {
      error = installationError(cause);
      throw new Error(error);
    } finally {
      host.invalidateUi?.();
    }
  };
  const registered = await definePlugin((pal) => {
    for (const definition of manifest.declarations.provides.commands)
      pal.command.register({
        ...(definition as PluginCommandDeclaration),
        requiredPermissions: definition.requiredPermissions,
        inputSchema: definition.inputSchema,
        run: async (input, execution) => {
          if (definition.id === "pal.voice-input.status")
            return status(execution.request, execution.context);
          if (definition.id === "pal.voice-input.install")
            return install(execution.context);
          if (definition.id === "pal.voice-input.install.run")
            return installModels(execution);
          return transcribe(input as ComposerRequest, execution.context);
        },
      });
    pal.ui.register({
      id: "pal.voice-input.microphone",
      slot: "pal.conversation.composer",
      requiredPermissions: permissions,
      audioInput: {
        contributionId: "pal.voice-input.transcribe",
        prepareCommand: "pal.voice-input.install",
      },
      commands: ["pal.voice-input.install"],
      render: (request, context, execution) =>
        (execution?.command ?? commands(context)).execute(
          "pal.voice-input.status",
          {},
        ) as Promise<PluginUiView>,
    });
  }).activate(host);
  return {
    ...registered,
    composer: [
      {
        id: "pal.voice-input.transcribe",
        title: "Transcribe local audio",
        kind: "action",
        requiredPermissions: permissions,
        audioInput: { maxDurationSeconds: 120 },
        execute: (request, context) =>
          commands(context).execute("pal.voice-input.transcribe", {
            locale: request.locale,
            query: request.query,
            ...(request.audio ? { audio: request.audio } : {}),
            ...(request.audioTask ? { audioTask: request.audioTask } : {}),
            ...(request.audioSession
              ? { audioSession: request.audioSession }
              : {}),
          }) as Promise<readonly ComposerEdit[]>,
      },
    ],
  };
};
