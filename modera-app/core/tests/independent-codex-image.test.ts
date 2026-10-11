import { configureImageArtifacts } from "../apps/desktop/src/main/plugins/image-generation";
import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ConnectionStore } from "../apps/desktop/src/main/connections/connection-store";
import { ConnectionService } from "../apps/desktop/src/main/connections/connection-service";
import { CodexAdapter } from "../apps/desktop/src/main/connections/adapters/codex-adapter";
import { localData } from "../apps/desktop/src/main/plugins/local-data";
import type {
  AgentRpc,
  RpcMessage,
} from "../apps/desktop/src/main/connections/transport/stdio-rpc";
const state = vi.hoisted(() => ({ directory: "" }));
vi.mock("electron", () => ({
  app: { getPath: () => state.directory },
  nativeImage: { createFromBuffer: () => ({ isEmpty: () => false }) },
}));
afterEach(async () => {
  if (state.directory)
    await rm(state.directory, { recursive: true, force: true });
});
it("uses the separately selected CLI login/model, imports the image and leaves chat bindings untouched", async () => {
  state.directory = await mkdtemp(join(tmpdir(), "modera-independent-image-"));
  configureImageArtifacts(state.directory);
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMZkAAAAASUVORK5CYII=";
  const calls: { method: string; params: any }[] = [];
  const listeners = new Set<(message: RpcMessage) => void>();
  const close = vi.fn();
  const rpc: AgentRpc = {
    async request<T>(method: string, params: any) {
      calls.push({ method, params });
      if (method === "thread/start")
        return { thread: { id: "image-thread" } } as T;
      if (method === "turn/start") {
        const emit = (message: RpcMessage) =>
          listeners.forEach((listener) => listener(message));
        emit({
          method: "item/completed",
          params: {
            threadId: "image-thread",
            turnId: "image-turn",
            item: {
              id: "image",
              type: "imageGeneration",
              status: "completed",
              result: png,
              failure: null,
            },
          },
        });
        emit({
          method: "turn/completed",
          params: {
            threadId: "image-thread",
            turn: { id: "image-turn", status: "completed" },
          },
        });
        return { turn: { id: "image-turn" } } as T;
      }
      return {} as T;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close,
    reply() {},
    reject() {},
    notify() {},
  };
  const connect = vi.fn(async () => rpc);
  const store = new ConnectionStore(join(state.directory, "connections"));
  const service = new ConnectionService(store, async () => {}, [
    new CodexAdapter(store.root, async () => {}, connect),
  ]);
  const connection = await service.save({
    adapterId: "codex",
    name: "Image account",
    executable: "codex",
    authentication: "isolated-cli",
    enabled: true,
    models: ["cli-model"],
  });
  await store.saveBinding(connection.id, "chat", {
    threadId: "existing-chat",
    lastMessageId: "prior",
  });
  const host = localData(
    "modera.imagegen",
    () => true,
    () => false,
    () => true,
    undefined,
    {
      connections: () => service.imageConnections(),
      generate: (input, context) => service.generateImage(input, context),
    },
  ).imagegen!;
  expect(await host.status()).toMatchObject({
    configured: false,
    connections: [{ id: connection.id }],
  });
  const context = {
    sessionId: "chat",
    runId: "run",
    projectId: "p",
    workspacePath: state.directory,
    signal: new AbortController().signal,
  };
  const result = (await host.generate(
    {
      provider: "codex-cli",
      connectionId: connection.id,
      cliModel: "cli-model",
      model: "gpt-image-1.5",
      prompt: "dog",
    },
    context,
  )) as { path: string; images: { data: string }[] };
  expect(connect).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id: connection.id }),
    join(store.root, "cli-homes", connection.id),
  );
  expect(
    calls.find((call) => call.method === "thread/start")?.params,
  ).toMatchObject({
    model: "cli-model",
    ephemeral: false,
    sandbox: "read-only",
    approvalPolicy: "never",
  });
  const jobs = await readdir(join(store.root, "image-jobs"));
  const trace = await readFile(
    join(store.root, "image-jobs", jobs[0]!),
    "utf8",
  );
  expect(JSON.parse(trace)).toMatchObject({
    phase: "completed",
    threadId: "image-thread",
    turnId: "image-turn",
  });
  expect(trace).not.toContain(png);
  expect(
    calls.find((call) => call.method === "turn/start")?.params.input,
  ).toEqual([
    expect.objectContaining({
      type: "text",
      text: expect.stringContaining("dog"),
    }),
  ]);
  expect(result.images[0]?.data).toBe(png);
  expect(await readFile(result.path)).toEqual(Buffer.from(png, "base64"));
  expect(await store.loadBinding(connection.id, "chat")).toEqual({
    threadId: "existing-chat",
    lastMessageId: "prior",
  });
  expect(close).toHaveBeenCalledTimes(1);
  await expect(
    host.generate(
      {
        provider: "codex-cli",
        connectionId: connection.id,
        cliModel: "disabled-model",
        model: "ignored",
        prompt: "dog",
      },
      context,
    ),
  ).rejects.toThrow("DISABLED");
  expect(connect).toHaveBeenCalledTimes(1);
});
