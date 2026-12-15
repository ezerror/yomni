import { createServer } from "node:http";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import type { ModelRequest, SessionId, RunId } from "@yomni/contracts";
import { CodexRpc } from "../src/adapters/codex-rpc";
import { claudeTranscriptPath } from "../src/protocols/claude-tool-wait";
import { ConnectionService } from "../src/connection-service";
import { ConnectionStore } from "../src/connection-store";

// Real CLI processes against private mock API endpoints, without using a personal account.
for (const adapter of ["claude", "codex"] as const) {
  const executable = process.env[`YOMNI_TEST_${adapter.toUpperCase()}_BINARY`];
  const scenarios = [
    "send", "stop-edit", "stop-continue", "complete-edit", "prior-stop-edit", "prior-complete-edit",
    ...(adapter === "codex" ? ["lost-stop-edit", "prior-lost-complete-edit"] as const
      : ["prior-missing-edit"] as const),
  ] as const;
  it.runIf(executable).each(scenarios)(
    `real ${adapter} with isolated credentials and local API (%s)`,
    async (scenario) => {
      const edit = scenario.endsWith("-edit");
      const interruptedFirst = scenario.includes("stop-");
      const prior = scenario.startsWith("prior-");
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
        if (interruptedFirst && inputs.length === (prior ? 2 : 1)) {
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
        const kept = {
          ...original, id: "earlier", content: "KEPT_CONTEXT",
        };
        const before = prior ? [kept] : [];
        if (prior) {
          for await (const _event of runtime.run({
            sessionId, projectId: "private", workspacePath: storage, signal, tools: [],
            runId: "seed" as RunId, messages: before,
          })) { /* Drain the first turn before the editable one. */ }
        }
        if (interruptedFirst || edit) {
          const submitOriginal = async () => {
            for await (const _event of runtime.run({
              sessionId,
              projectId: "private",
              runId: "stopped" as RunId,
              workspacePath: storage,
              tools: [],
              signal: AbortSignal.any([signal, stop.signal]),
              messages: [...before, original],
            })) { /* Drain until cancellation. */ }
          };
          if (interruptedFirst) await expect(submitOriginal()).rejects.toThrow();
          else await submitOriginal();
          expect(stop.signal.aborted).toBe(interruptedFirst);
          expect(inputs.at(-1)).toContain("OBSOLETE_TURN");
        }
        if (scenario === "prior-missing-edit") {
          const [id, session, binding, cwd] = saved.mock.calls.at(-1)!;
          const editPoint = binding.claudeEdit!;
          // Simulate an entry removed by native transcript compaction.
          await store.saveBinding(id, session, {
            ...binding,
            claudeEdit: { ...editPoint, retained: {
              ...editPoint.retained, claudeEntryId: "30dbc164-c03a-45b1-88b0-d78ac77d02eb",
            } },
          }, cwd);
        }
        const next: ModelRequest = {
          sessionId,
          projectId: "private",
          runId: "run" as RunId,
          workspacePath: storage,
          tools: [],
          signal,
          messages: [
            ...before,
            ...(scenario === "stop-continue" ? [original] : []),
            {
              id: "one",
              ...(edit ? { previousLinkIds: ["original"] } : {}),
              role: "user",
              createdAt: new Date().toISOString(),
              content: "Test the native API route",
            },
          ],
        };
        const submit = async () => {
          const events = [];
          for await (const event of runtime.run(next)) events.push(event);
          return events;
        };
        let events;
        if (scenario.includes("lost-")) {
          const release = service.acquireCodexConversation(sessionId);
          try {
            await expect(submit()).rejects.toThrow(/active Codex turn|TERMINAL_BUSY/);
          } finally {
            release();
          }
          // Drop the real response after the native server has committed the
          // rewind. No subsequent read is possible until a new process starts.
          const send = CodexRpc.prototype.request;
          const spy = vi.spyOn(CodexRpc.prototype, "request").mockImplementation(
            async function (this: CodexRpc, method, params, timeoutMs) {
              const result = await send.call(this, method, params, timeoutMs);
              if (method === "thread/revert") {
                this.close();
                throw new Error("Lost rewind response");
              }
              return result;
            },
          );
          try {
            await expect(submit()).rejects.toThrow();
            expect(saved.mock.calls.at(-1)?.[2].codexRewind?.beforeTurnId).toBeTruthy();
            expect(inputs).toHaveLength(prior ? 2 : 1);
            events = await submit();
            expect(spy.mock.calls.filter(([method]) => method === "thread/revert")).toHaveLength(1);
          } finally {
            spy.mockRestore();
          }
        } else events = await submit();
        expect(events.at(-1)?.type).toBe("completed");
        if (interruptedFirst || edit) {
          expect(inputs).toHaveLength(prior ? 3 : 2);
          expect(inputs.at(-1)).toContain("Test the native API route");
          if (edit) expect(inputs.at(-1)).not.toContain("OBSOLETE_TURN");
          if (prior) expect(inputs.at(-1)?.match(/KEPT_CONTEXT/g)).toHaveLength(1);
          const initial = saved.mock.calls[0]?.[2].threadId;
          const final = saved.mock.calls.at(-1)?.[2];
          expect(initial).toBeTruthy();
          expect(final?.threadId).toBeTruthy();
          expect(final?.threadId === initial).toBe(adapter === "codex" || !edit);
          expect(final?.pending).toBeUndefined();
          if (scenario === "prior-missing-edit") {
            expect(inputs.at(-1)).toContain("Read-only conversation history");
            expect(inputs.at(-1)).not.toContain("Native API route confirmed.");
            expect(final?.claudeEdit).toBeUndefined();
          } else if (adapter === "claude" && edit && prior) {
            // The host input contains no assistant message. Only a native
            // branch can retain that reply without a synthesized handoff.
            expect(inputs.at(-1)).toContain("Native API route confirmed.");
            expect(inputs.at(-1)).not.toContain("Read-only conversation history");
            const { home } = service.apiHome(adapter, executable!, "api", "test-endpoint", model, storage);
            const files = await readdir(join(home, "projects"), { recursive: true });
            const transcript = async (id: string) => {
              const relative = files.find(path => path.endsWith(id + ".jsonl"));
              expect(relative).toBeTruthy();
              expect(join(home, "projects", relative!)).toBe(claudeTranscriptPath(home, storage, id));
              return readFile(join(home, "projects", relative!), "utf8");
            };
            const source = await transcript(initial!);
            expect(source).toContain("KEPT_CONTEXT");
            expect(source).toContain("OBSOLETE_TURN");
            expect(source).not.toContain("Test the native API route");
            const branch = await transcript(final!.threadId);
            expect(branch).toContain("Test the native API route");
            expect(branch).not.toContain("OBSOLETE_TURN");
            let active = final!;
            let history = next.messages;
            if (scenario === "prior-complete-edit") {
              history = [...before, {
                ...original, id: "two", previousLinkIds: ["one"], content: "Second revision",
              }];
              for await (const _event of runtime.run({ ...next, messages: history, runId: "edit-again" as RunId })) {
                /* Fork at the same immutable point, excluding both previous versions. */
              }
              active = saved.mock.calls.at(-1)![2];
              expect([initial, final!.threadId]).not.toContain(active.threadId);
              expect(inputs.at(-1)).toContain("Native API route confirmed.");
              expect(inputs.at(-1)).toContain("Second revision");
              expect(inputs.at(-1)).not.toMatch(/OBSOLETE_TURN|Test the native API route/);
            }
            for await (const _event of runtime.run({
              ...next, runId: "after-edit" as RunId,
              messages: [...history, { ...original, id: "follow", content: "Follow the branch" }],
            })) { /* Drain the subsequent native resume. */ }
            expect(saved.mock.calls.at(-1)?.[2].threadId).toBe(active.threadId);
            expect(inputs).toHaveLength(scenario === "prior-complete-edit" ? 5 : 4);
            expect(inputs.at(-1)).toContain("Follow the branch");
            expect(inputs.at(-1)?.match(/KEPT_CONTEXT/g)).toHaveLength(1);
            expect(inputs.at(-1)).not.toContain("OBSOLETE_TURN");
            if (scenario === "prior-complete-edit") {
              expect(inputs.at(-1)).toContain("Second revision");
              expect(inputs.at(-1)).not.toContain("Test the native API route");
            }
          }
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
