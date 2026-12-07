import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type {
  ManagedTerminalAgentLaunch,
  ManagedTerminalProviderRequest,
  PluginContext,
  RunId,
  ServiceCallContext,
  SessionId,
} from "@yomni/contracts";
import { MODEL_INFERENCE_CONTRACT } from "@yomni/contracts/model-inference";
import type { ResolvedModelSelection } from "@yomni/contracts/model-profiles";
import { modelInferenceAdapter } from "@yomni/plugin-sdk/model-inference";
import { piProgram, piUnavailable } from "./executable";
import type { PiPackageStore } from "./package-store";
import { preparePiHandoff } from "./terminal-handoff";
import {
  piModelMessages,
  piModelTools,
  readBridgeBody,
  replyToBridge,
  writePiModelStream,
  type PiModelInput,
} from "./model-bridge";

const modelUnavailable = "Choose an enabled API or account model to open Pi.";

// Keep console and native workspace tools usable without inheriting provider keys or Pi overrides.
const shellVariables = new Set([
  "ALLUSERSPROFILE",
  "APPDATA",
  "COLORTERM",
  "COMSPEC",
  "HOME",
  "HOMEDRIVE",
  "HOMEPATH",
  "LANG",
  "LANGUAGE",
  "LC_ALL",
  "LC_CTYPE",
  "LOCALAPPDATA",
  "LOGNAME",
  "PATH",
  "PATHEXT",
  "PROGRAMDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "SHELL",
  "SYSTEMDRIVE",
  "SYSTEMROOT",
  "TEMP",
  "TERM",
  "TMP",
  "TMPDIR",
  "TZ",
  "USER",
  "USERNAME",
  "USERPROFILE",
  "WINDIR",
  "XDG_CONFIG_HOME",
  "XDG_RUNTIME_DIR",
]);

function providerIdentity(selected: ResolvedModelSelection): string {
  const { provider, profile } = selected;
  return JSON.stringify([
    provider.owner,
    provider.id,
    provider.service.id,
    profile.connection?.kind === "account"
      ? profile.connection.accountId
      : [profile.protocol, profile.baseUrl],
  ]);
}

export async function preparePiTerminal(
  host: PluginContext,
  assets: string,
  raw: unknown,
  context: ServiceCallContext,
  packages?: PiPackageStore,
  storage = host.storagePath,
): Promise<ManagedTerminalAgentLaunch> {
  const input = raw as Partial<ManagedTerminalProviderRequest> | undefined;
  if (
    !(input?.lifetime instanceof AbortSignal) ||
    !input.selection?.profileId ||
    !input.selection.model
  )
    throw new Error(modelUnavailable);
  if (!input.executable) throw new Error(piUnavailable);
  const runtime = piProgram(input.executable, true);
  const selection = {
    profileId: input.selection.profileId,
    model: input.selection.model,
    reasoningEffort: input.selection.reasoningEffort,
  };
  const controller = new AbortController();
  const signal = AbortSignal.any([
    input.lifetime,
    host.signal,
    host.lifetime.revokedSignal,
    controller.signal,
    ...(context.authorizationSignal ? [context.authorizationSignal] : []),
    ...(context.ownerSignal ? [context.ownerSignal] : []),
  ]);
  const preparing = AbortSignal.any([signal, context.signal]);
  const scope = {
    ...(context.projectId ? { projectId: context.projectId } : {}),
    ...(context.sessionId ? { sessionId: context.sessionId } : {}),
  };
  const selectionService = host.services?.selection;
  const profilesService = host.services?.modelProfiles;
  if (!selectionService || !profilesService || !host.selectService)
    throw new Error(modelUnavailable);
  const resolveModel = async (callSignal: AbortSignal) => {
    const selected = (await selectionService.call("resolve", selection, {
      ...scope,
      signal: callSignal,
    })) as ResolvedModelSelection;
    const provider = selected.provider;
    if (
      (provider.kind !== "api" && provider.kind !== "account") ||
      !provider.service.id.startsWith(`${provider.owner}.`) ||
      provider.service.contract !== MODEL_INFERENCE_CONTRACT.contract ||
      provider.service.apiVersion !== MODEL_INFERENCE_CONTRACT.apiVersion ||
      (provider.service.transport ?? "clone") !== "clone"
    )
      throw new Error(modelUnavailable);
    return selected;
  };
  const inference = (
    selected: ResolvedModelSelection,
    callSignal: AbortSignal,
  ) =>
    host.selectService!(
      "modelInference",
      {
        provider: selected.provider.owner,
        service: selected.provider.service.id,
      },
      { ...scope, signal: callSignal },
    );

  preparing.throwIfAborted();
  const selected = await resolveModel(preparing);
  await inference(selected, preparing);
  const identity = providerIdentity(selected);
  const boundModel = async (callSignal: AbortSignal) => {
    try {
      const current = await resolveModel(callSignal);
      if (providerIdentity(current) === identity) return current;
    } catch {
      callSignal.throwIfAborted();
    }
    controller.abort(new Error(modelUnavailable));
    throw new Error(modelUnavailable);
  };
  const requestId = randomUUID();
  const sessionId = (context.sessionId ?? requestId) as SessionId;
  // Pi shows its provider's model ID in the terminal footer. Always use a printable ID.
  const modelId =
    selection.model.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim() ||
    "selected";
  const budget = selected.profile.modelBudgets?.[selection.model];
  const contextWindow =
    budget?.contextInputBudget ??
    selected.profile.contextInputBudget ??
    budget?.contextWindowTokens ??
    selected.profile.modelCatalog?.[selection.model]?.contextWindow ??
    48000;
  const maxOutputTokens = budget?.maxOutputTokens;
  const token = randomBytes(32).toString("hex");
  let handoff: Awaited<ReturnType<typeof preparePiHandoff>> | undefined;
  let finishRequested = false;

  const serve = async (incoming: IncomingMessage, response: ServerResponse) => {
    if (
      incoming.method !== "POST" ||
      (incoming.url !== "/model" && incoming.url !== "/handoff" && incoming.url !== "/handoff-status") ||
      incoming.headers.authorization !== `Bearer ${token}`
    ) {
      replyToBridge(response, { error: "Unavailable" }, 401);
      return;
    }
    if (incoming.url !== "/model") {
      if (!handoff) {
        replyToBridge(response, { error: "Unavailable" }, 404);
        return;
      }
      if (incoming.url === "/handoff") await handoff.sync();
      replyToBridge(response, { finishRequested });
      return;
    }
    const connection = new AbortController();
    response.once("close", () => connection.abort());
    const callSignal = AbortSignal.any([signal, connection.signal]);
    const modelInput = (await readBridgeBody(incoming)) as PiModelInput;
    const model = await boundModel(callSignal);
    const handle = await inference(model, callSignal);
    const limit = modelInput.maxOutputTokens;
    await writePiModelStream(
      response,
      modelInferenceAdapter(handle, model.selection, { requestId }),
      {
        ...scope,
        sessionId,
        runId: randomUUID() as RunId,
        signal: callSignal,
        messages: piModelMessages(modelInput),
        tools: piModelTools(modelInput),
        ...(limit !== undefined && Number.isSafeInteger(limit) && limit > 0
          ? { maxOutputTokens: limit }
          : {}),
      },
      { modelId },
    );
  };
  const server = createServer((incoming, response) => {
    void serve(incoming, response).catch(() =>
      replyToBridge(
        response,
        {
          error:
            "Pi could not reach the selected model. Check the connection and retry.",
        },
        502,
      ),
    );
  });

  let home: string | undefined;
  let cleanup: Promise<void> | undefined;
  const release = () =>
    (cleanup ??= Promise.resolve().then(async () => {
      controller.abort();
      const closed = new Promise<void>((resolve) =>
        server.close(() => resolve()),
      );
      server.closeAllConnections();
      await closed;
      try {
        await handoff?.sync();
      } finally {
        handoff?.release();
        if (home)
          await rm(home, {
            recursive: true,
            force: true,
            maxRetries: 4,
            retryDelay: 75,
          });
      }
    }));
  try {
    if (input.continueConversation) {
      if (!packages) throw new Error("The Pi session cannot be transferred.");
      handoff = await preparePiHandoff(host, context, packages, storage);
    }
    const terminalDirectory = join(storage, "terminal");
    await mkdir(terminalDirectory, { recursive: true, mode: 0o700 });
    const sessionsKey = createHash("sha256")
      .update(JSON.stringify([selection.profileId, selection.model]))
      .digest("hex");
    const sessions = handoff?.directory ?? join(terminalDirectory, "sessions", sessionsKey);
    await mkdir(sessions, { recursive: true, mode: 0o700 });
    home = await mkdtemp(join(terminalDirectory, "run-"));
    await packages?.configureChat(home, input.executable, preparing);
    const listening = once(server, "listening", { signal: preparing });
    server.listen(0, "127.0.0.1");
    await listening;
    preparing.throwIfAborted();
    signal.addEventListener(
      "abort",
      () => {
        void release().catch((error) =>
          console.warn("Pi terminal cleanup failed", error),
        );
      },
      { once: true },
    );
    void (async () => {
      try {
        for await (const _change of profilesService.subscribe("changed", {
          ...scope,
          signal,
        }))
          await boundModel(signal);
      } catch (error) {
        if (!signal.aborted) controller.abort(error);
      }
    })();
    const inherited = Object.fromEntries(
      Object.keys(process.env)
        .filter((key) => !shellVariables.has(key.toUpperCase()))
        .map((key) => [key, null]),
    );
    return {
      name: "Pi",
      executable: runtime.executable,
      shiftEnter: "csi-u",
      args: [
        ...runtime.args,
        "--provider",
        "yomni",
        "--model",
        modelId,
        "--models",
        "yomni/**",
        "--session-dir",
        sessions,
        ...(handoff ? ["--session", handoff.file] : []),
        "--no-approve",
        ...(!packages ? ["--no-extensions"] : []),
        "--no-mcp",
        "--offline",
        "--extension",
        join(assets, "yomni-bridge.mjs"),
      ],
      env: {
        ...inherited,
        ...runtime.env,
        PI_CODING_AGENT_DIR: home,
        YOMNI_PI_BRIDGE: JSON.stringify({
          endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
          token,
          modelId,
          modelName: modelId,
          inputBudget: contextWindow,
          maxOutputTokens,
          supportsImages:
            selected.profile.modelConfigurations?.[selection.model]
              ?.supportsImages,
          nativeTerminal: true,
          handoff: Boolean(handoff),
          tools: [],
        }),
      },
      ...(handoff ? { requestFinish: () => { finishRequested = true; } } : {}),
      signal,
      release,
    };
  } catch (error) {
    await release();
    throw error;
  }
}
