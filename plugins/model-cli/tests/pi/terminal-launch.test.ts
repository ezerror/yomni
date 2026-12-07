import { EventEmitter, on } from "node:events";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  PluginContext,
  ServiceCallContext,
  ServiceCallScope,
  ServiceHandle,
} from "@yomni/contracts";
import {
  MODEL_INFERENCE_CONTRACT,
  type ModelInferenceRequest,
} from "@yomni/contracts/model-inference";
import { afterEach, describe, expect, it, vi } from "vitest";
import { preparePiTerminal } from "../../src/pi/terminal-launch";
import { externalPi } from "./native-fixture";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
  vi.unstubAllEnvs();
});

const selection = {
  profileId: "configured",
  model: "team/model-v1",
  reasoningEffort: "high",
} as const;

async function fixture(kind: "api" | "account" | "agent") {
  const storagePath = await mkdtemp(join(tmpdir(), "yomni-pi-terminal-test-"));
  roots.push(storagePath);
  const plugin = new AbortController();
  const authorization = new AbortController();
  const operation = new AbortController();
  const terminal = new AbortController();
  const changed = new EventEmitter();
  let enabled = true;
  const selectionService = {
    call: vi.fn(async () => {
      if (!enabled) throw new Error("Model disabled");
      return {
        provider: {
          owner: `test.${kind}`,
          kind,
          id: kind,
          service: {
            id: `test.${kind}.inference`,
            ...MODEL_INFERENCE_CONTRACT,
          },
        },
        selection,
        profile: {
          enabled,
          protocol: "openai-chat",
          baseUrl: "http://127.0.0.1/secret-test-route",
          ...(kind === "account"
            ? { connection: { kind, accountId: "test-account" } }
            : {}),
        },
      };
    }),
  };
  const requests: ModelInferenceRequest[] = [];
  const handle = {
    stream: vi.fn(async function* (
      _method: string,
      request: ModelInferenceRequest,
      _scope: ServiceCallScope,
    ) {
      requests.push(request);
      yield { type: "text-delta", text: "Local synthetic reply" };
      yield { type: "completed" };
    }),
  };
  const selectService = vi.fn(async () => handle as unknown as ServiceHandle);
  const host = {
    storagePath,
    signal: plugin.signal,
    lifetime: { revokedSignal: plugin.signal },
    services: {
      selection: selectionService,
      modelProfiles: {
        subscribe: (_event: string, scope: { signal: AbortSignal }) =>
          on(changed, "change", scope),
      },
    },
    selectService,
  } as unknown as PluginContext;
  const context = {
    projectId: "project-1",
    sessionId: "session-1",
    signal: operation.signal,
    authorizationSignal: authorization.signal,
  } as ServiceCallContext;
  return {
    launch: () =>
      preparePiTerminal(
        host,
        join(storagePath, "assets"),
        { selection, lifetime: terminal.signal, executable: externalPi },
        context,
      ),
    operation,
    authorization,
    terminal,
    requests,
    selectService,
    stream: handle.stream,
    disableModel() {
      enabled = false;
      changed.emit("change");
    },
  };
}

function client(env: Readonly<Record<string, string | null>> | undefined) {
  const config = JSON.parse(env!.YOMNI_PI_BRIDGE!);
  return {
    config,
    send: (text: string, token = config.token) =>
      fetch(`${config.endpoint}/model`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          messages: [{ role: "user", content: [{ type: "text", text }] }],
          tools: [
            {
              name: "read",
              description: "Read native Pi file",
              parameters: { type: "object" },
            },
          ],
        }),
      }),
  };
}

describe("managed Pi terminal", () => {
  it.each(["api", "account"] as const)(
    "uses the selected %s inference route for successive prompts",
    async (kind) => {
      vi.stubEnv("OPENAI_API_KEY", "inherited-test-key");
      vi.stubEnv("PI_CODING_AGENT_DIR", "user-pi-directory");
      const runtime = await fixture(kind);
      const launch = await runtime.launch();
      expect(launch.shiftEnter).toBe("csi-u");
      const bridge = client(launch.env);
      try {
        runtime.operation.abort(); // A finished prepare operation does not own the PTY.
        expect(launch.signal.aborted).toBe(false);
        expect(launch.args.slice(1, 7)).toEqual([
          "--provider",
          "yomni",
          "--model",
          selection.model,
          "--models",
          "yomni/**",
        ]);
        expect(launch.env?.OPENAI_API_KEY).toBeNull();
        expect(launch.env?.PI_CODING_AGENT_DIR).not.toBe("user-pi-directory");
        expect(JSON.stringify(bridge.config)).not.toContain(
          "secret-test-route",
        );
        expect((await bridge.send("rejected", "wrong-token")).status).toBe(401);
        for (const prompt of ["first", "second"]) {
          const response = await bridge.send(prompt);
          expect(response.headers.get("content-type")).toBe(
            "application/x-ndjson",
          );
          const stream = await response.text();
          expect(stream).toContain("Local synthetic reply");
          expect(stream).toContain(`"model":"${selection.model}"`);
        }
        expect(runtime.requests).toHaveLength(2);
        expect(runtime.requests[1]).toMatchObject({
          ...selection,
          messages: [{ role: "user", content: "second" }],
          tools: [{ id: "read" }],
        });
        expect(runtime.selectService).toHaveBeenLastCalledWith(
          "modelInference",
          {
            provider: `test.${kind}`,
            service: `test.${kind}.inference`,
          },
          expect.objectContaining({
            projectId: "project-1",
            sessionId: "session-1",
          }),
        );
      } finally {
        runtime.terminal.abort();
        await launch.release();
      }
      await expect(
        access(launch.env!.PI_CODING_AGENT_DIR!),
      ).rejects.toMatchObject({ code: "ENOENT" });
      await expect(bridge.send("closed")).rejects.toThrow();
    },
  );

  it("cancels active inference and closes the bridge when its selected model is disabled", async () => {
    const runtime = await fixture("api");
    let inferenceSignal: AbortSignal | undefined;
    runtime.stream.mockImplementationOnce(
      async function* (_method, _request, scope) {
        inferenceSignal = scope.signal!;
        yield { type: "text-delta", text: "Pending reply" };
        await new Promise<void>((resolve) => {
          if (inferenceSignal?.aborted) resolve();
          else
            inferenceSignal?.addEventListener("abort", () => resolve(), {
              once: true,
            });
        });
      },
    );
    const launch = await runtime.launch();
    try {
      const bridge = client(launch.env);
      const response = await bridge.send("interrupted");
      expect(response.status).toBe(200);
      runtime.disableModel();
      await vi.waitFor(() => expect(launch.signal.aborted).toBe(true));
      expect(inferenceSignal?.aborted).toBe(true);
      await expect(response.text()).rejects.toThrow();
      await expect(bridge.send("closed")).rejects.toThrow();
    } finally {
      await launch.release();
    }
  });

  it("rejects agent connections as inference sources", async () => {
    const runtime = await fixture("agent");
    await expect(runtime.launch()).rejects.toThrow(
      "Choose an enabled API or account model",
    );
    expect(runtime.selectService).not.toHaveBeenCalled();
  });
});
