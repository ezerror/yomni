import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import type { SessionId, RunId } from "@yomni/contracts";
import { ConnectionService } from "../src/connection-service";
import { ConnectionStore } from "../src/connection-store";

// Real CLI processes against private mock API endpoints, without using a personal account.
for (const adapter of ["claude", "codex"] as const) {
  const executable = process.env[`YOMNI_TEST_${adapter.toUpperCase()}_BINARY`];
  it.runIf(executable).each(["send", "stop-edit", "stop-continue"] as const)(
    `real ${adapter} with isolated credentials and local API (%s)`,
    async (scenario) => {
      const edit = scenario === "stop-edit";
      const interruptedFirst = scenario !== "send";
      const storage = await mkdtemp(join(tmpdir(), "yomni-api-harness-"));
      const store = new ConnectionStore(storage);
      const saved = vi.spyOn(store, "saveBinding");
      const service = new ConnectionService(
        store,
        async () => {},
      );
      const received: {
        url?: string;
        auth?: string;
        model: string;
        tools: string[];
      }[] = [];
      const stop = new AbortController();
      const inputs: string[] = [];
      const server = createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const data of req) chunks.push(Buffer.from(data));
        const body = JSON.parse(Buffer.concat(chunks).toString());
        inputs.push(JSON.stringify(body.input ?? body.messages ?? []));
        if (interruptedFirst && inputs.length === 1) {
          // Hold the response until the runtime interrupts the active turn.
          stop.abort();
          return;
        }
        received.push({
          ...(req.url ? { url: req.url } : {}),
          ...(req.headers.authorization
            ? { auth: req.headers.authorization }
            : {}),
          model: body.model,
          tools: (body.tools ?? []).flatMap(
            (tool: { type?: string }) => tool.type ?? [],
          ),
        });
        const item = {
          type: "message",
          id: "reply",
          role: "assistant",
          status: "completed",
          content: [
            {
              type: "output_text",
              text: "Native API route confirmed.",
              annotations: [],
            },
          ],
        };
        res.writeHead(200, { "content-type": "text/event-stream" });
        const events =
          adapter === "codex"
            ? [
                {
                  type: "response.created",
                  response: { id: "run", status: "in_progress", output: [] },
                },
                {
                  type: "response.output_item.added",
                  output_index: 0,
                  item: { ...item, content: [], status: "in_progress" },
                },
                {
                  type: "response.output_text.delta",
                  output_index: 0,
                  content_index: 0,
                  item_id: "reply",
                  delta: "Native API route confirmed.",
                },
                { type: "response.output_item.done", output_index: 0, item },
                {
                  type: "response.completed",
                  response: {
                    id: "run",
                    status: "completed",
                    output: [item],
                    usage: {
                      input_tokens: 10,
                      output_tokens: 5,
                      total_tokens: 15,
                    },
                  },
                },
              ]
            : [
                {
                  type: "message_start",
                  message: {
                    id: "reply",
                    type: "message",
                    role: "assistant",
                    model: body.model,
                    content: [],
                    stop_reason: null,
                    stop_sequence: null,
                    usage: { input_tokens: 10, output_tokens: 0 },
                  },
                },
                {
                  type: "content_block_start",
                  index: 0,
                  content_block: { type: "text", text: "" },
                },
                {
                  type: "content_block_delta",
                  index: 0,
                  delta: {
                    type: "text_delta",
                    text: "Native API route confirmed.",
                  },
                },
                { type: "content_block_stop", index: 0 },
                {
                  type: "message_delta",
                  delta: { stop_reason: "end_turn", stop_sequence: null },
                  usage: { output_tokens: 5 },
                },
                { type: "message_stop" },
              ];
        for (const event of events)
          res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        res.end();
      });
      const signal = AbortSignal.timeout(45_000);
      try {
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(0, "127.0.0.1", resolve);
        });
        const address = server.address();
        if (!address || typeof address === "string")
          throw new Error("Test server unavailable");
        const model = "test-third-party-model";
        const sessionId = "native-api" as SessionId;
        const runtime = await service.apiRuntime(
          adapter,
          executable!,
          {
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            apiKey: "local-test-lease",
            model,
            signal,
            release: async () => {},
          },
          {
            sessionId,
            projectId: "private",
            workspacePath: storage,
            content: "Test the native API route",
            selection: { profileId: "api", model, reasoningEffort: "default" },
          },
          "test-endpoint",
        );
        const original = {
          id: "original", role: "user" as const,
          createdAt: new Date().toISOString(), content: "OBSOLETE_TURN",
        };
        if (interruptedFirst) {
          const interrupted = async () => {
            for await (const _event of runtime.run({
              sessionId,
              projectId: "private",
              runId: "stopped" as RunId,
              workspacePath: storage,
              tools: [],
              signal: AbortSignal.any([signal, stop.signal]),
              messages: [original],
            })) { /* Drain until cancellation. */ }
          };
          await expect(interrupted()).rejects.toThrow();
          expect(stop.signal.aborted).toBe(true);
          expect(inputs[0]).toContain("OBSOLETE_TURN");
        }
        const events = [];
        for await (const event of runtime.run({
          sessionId,
          projectId: "private",
          runId: "run" as RunId,
          workspacePath: storage,
          tools: [],
          signal,
          messages: [
            ...(scenario === "stop-continue" ? [original] : []),
            {
              id: "one",
              ...(edit ? { previousLinkIds: ["original"] } : {}),
              role: "user",
              createdAt: new Date().toISOString(),
              content: "Test the native API route",
            },
          ],
        }))
          events.push(event);
        expect(events.at(-1)?.type).toBe("completed");
        if (interruptedFirst) {
          expect(inputs).toHaveLength(2);
          expect(inputs[1]).toContain("Test the native API route");
          if (edit) expect(inputs[1]).not.toContain("OBSOLETE_TURN");
          const initial = saved.mock.calls[0]?.[2].threadId;
          const final = saved.mock.calls.at(-1)?.[2];
          expect(initial).toBeTruthy();
          expect(final?.threadId).toBeTruthy();
          expect(final?.threadId === initial).toBe(!edit);
          expect(final?.pending).toBeUndefined();
        }
        expect(
          events
            .filter((event) => event.type === "text-delta")
            .map((event) => event.text)
            .join(""),
        ).toContain("Native API route confirmed.");
        expect(received.length).toBeGreaterThan(0);
        for (const request of received) {
          expect(request.url?.split("?")[0]).toBe(
            adapter === "codex" ? "/v1/responses" : "/v1/messages",
          );
          expect(request).toMatchObject({
            auth: "Bearer local-test-lease",
            model,
          });
          expect(request.tools).not.toContain("web_search");
          expect(request.tools).not.toContain("image_generation");
        }
      } finally {
        service.close();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await rm(storage, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 200,
        });
      }
    },
    60_000,
  );
}
