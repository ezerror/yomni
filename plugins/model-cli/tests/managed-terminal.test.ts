import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  PluginContext,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import { MODEL_WORKER_TRANSPORT_CONTRACT } from "@yomni/contracts/model-background-transport";
import { expect, it, vi } from "vitest";
import { ConnectionService } from "../src/connection-service";
import { ConnectionStore } from "../src/connection-store";
import { prepareManagedTerminal } from "../src/managed-terminal";

it.each([
  ["openai-chat", "api", "high"],
  ["openai-responses", "api", "high"],
  ["openai-responses", "account", "max"],
  ["openai-responses", "account", "ultra"],
] as const)(
  "routes native Codex through %s (%s) with %s and an independent lifetime",
  async (protocol, kind, effort) => {
    const root = await mkdtemp(join(tmpdir(), "yomni-managed-cli-"));
    const terminal = new AbortController();
    const setup = new AbortController();
    const selection = {
      profileId: "configured-model",
      model: "saved-model-id",
      harness: "yomni.model-cli.codex-runtime",
      reasoningEffort: effort,
    } as const;
    const connections = new ConnectionService(
      new ConnectionStore(root),
      async () => {},
    );
    const release = vi.fn(async () => terminal.abort());
    const lease = vi.fn(async () => ({
      baseUrl: "http://127.0.0.1:32000/v1",
      apiKey: "temporary-model-token",
      model: "provider-model-id",
      signal: terminal.signal,
      release,
    }));
    const select = vi.fn(async () => ({
      profile: {
        id: selection.profileId, protocol, baseUrl: "https://example.invalid/v1",
        ...(kind === "account" ? {
          workerRoutes: { [selection.model]: { "openai-responses": "direct" } },
          harnesses: [{
            id: selection.harness,
            subscriptionModelReasoningEfforts: { [selection.model]: ["low", "max", "ultra"] },
          }],
        } : {}),
      },
      selection,
      provider: {
        owner: "provider",
        kind,
        workerTransport: {
          id: "provider.worker-transport",
          ...MODEL_WORKER_TRANSPORT_CONTRACT,
        },
      },
    }));
    const service = vi.fn(async () => ({ call: lease }));
    try {
      const launch = await prepareManagedTerminal(
        {
          services: { selection: { call: select } },
          selectService: service,
          pluginId: "yomni.model-cli",
        } as unknown as PluginContext,
        connections,
        {
          name: "Codex",
          executable: process.execPath,
          args: [
            "--ask-for-approval", "on-request",
            "-c", 'model_provider="old-provider"',
            '-c=model_providers."yomni_api".base_url="stale"',
          ],
        },
        selection,
        { signal: setup.signal, projectId: "p", sessionId: "s" } as ServiceCallContext,
        terminal.signal,
      );
      expect(select).toHaveBeenCalledWith(
        "resolve", selection, { signal: setup.signal, projectId: "p", sessionId: "s" },
      );
      expect(lease).toHaveBeenCalledWith(
        "lease",
        {
          profileId: selection.profileId,
          model: selection.model,
          protocol: "openai-responses",
          lifetime: terminal.signal,
          ...(kind === "api" ? { reasoningEffort: effort } : {}),
        },
        { signal: setup.signal, projectId: "p", sessionId: "s" },
      );
      expect(launch.args).toEqual(expect.arrayContaining([
        "--model", "provider-model-id", 'model_provider="yomni_api"',
        `model_reasoning_effort="${effort}"`, 'sandbox_mode="workspace-write"', 'approval_policy="on-request"',
      ]));
      const flags = launch.args.join(" ");
      expect(flags).toContain("http://127.0.0.1:32000/v1");
      expect(flags).not.toMatch(/temporary-model-token|old-provider|stale/);
      expect(flags.includes("request_max_retries=0")).toBe(protocol === "openai-chat" || kind === "account");
      expect(launch.env).toMatchObject({ YOMNI_MODEL_TOKEN: "temporary-model-token" });
      expect(launch.env?.CODEX_HOME).toContain(join(root, "api-homes"));
      setup.abort();
      expect(launch.signal.aborted).toBe(false);
      await launch.release();
      expect(release).toHaveBeenCalledOnce();
    } finally {
      terminal.abort();
      connections.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);
