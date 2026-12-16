import { createServer } from "node:http";
import { mkdtemp, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { zstdCompressSync } from "node:zlib";
import { readCodexHistory } from "../src/protocols/codex-history-items";
import { scanSessionHistory } from "../src/session-history";
import { join, toNamespacedPath } from "node:path";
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
    ...(adapter === "codex" ? [
      "prior-archived", "prior-rolled-back", "prior-newer", "lost-stop-edit", "prior-lost-complete-edit", "prior-compressed-complete-edit", "prior-compressed-stop-edit",
      "prior-fork-complete-edit", "prior-fork-stop-edit", "native-question", "native-question-cancel", "native-question-stop-edit",
    ] as const
      : ["prior-missing-edit", "auth-error", "rate-limit", "prior-rate-limit"] as const),
  ] as const;
  it.runIf(executable).each(scenarios)(
    `real ${adapter} with isolated credentials and local API (%s)`,
    async (scenario) => {
      const edit = scenario.endsWith("-edit");
      const question = scenario.startsWith("native-question");
      const ask = vi.fn(async () => {
        if (scenario === "native-question-stop-edit") stop.abort();
        if (scenario !== "native-question") return null;
        return { kind: "answers" as const, answers: [{ questionId: "q1", optionIds: ["o2"] }] };
      });
      let offeredQuestion = false;
      const interruptedFirst = scenario.includes("stop-");
      const prior = scenario.startsWith("prior-");
      const rejected = scenario === "auth-error" || scenario.endsWith("rate-limit");
      const rejectionIndex = prior ? 2 : 1;
      const storage = await mkdtemp(join(tmpdir(), "yomni-api-harness-"));
      const store = new ConnectionStore(storage);
      const saved = vi.spyOn(store, "saveBinding");
      const service = new ConnectionService(
        store,
        async () => {},
      );
      const diagnostic = vi.fn();
      service.diagnostic = diagnostic;
      const received: {
        url?: string;
        auth?: string;
        model: string;
        tools: string[];
      }[] = [];
      const stop = new AbortController();
      const inputs: string[] = [];
      const route = adapter === "codex" ? "/v1/responses" : "/v1/messages";
      let invalidRequests = 0;
      const server = createServer(async (req, res) => {
        if (req.method !== "POST" || req.url?.split("?")[0] !== route) {
          res.writeHead(404).end();
          return;
        }
        const chunks: Buffer[] = [];
        let body;
        try {
          for await (const data of req) chunks.push(Buffer.from(data));
          body = JSON.parse(Buffer.concat(chunks).toString());
          if (!body || typeof body !== "object") throw new Error("Expected an API request");
        } catch {
          invalidRequests++;
          res.writeHead(400).end();
          return;
        }
        inputs.push(JSON.stringify(body.input ?? body.messages ?? []));
        if (rejected && inputs.length === rejectionIndex) {
          const auth = scenario === "auth-error";
          res.writeHead(auth ? 401 : 429, { "content-type": "application/json", "x-should-retry": "false" });
          res.end(JSON.stringify({ type: "error", error: {
            type: auth ? "authentication_error" : "rate_limit_error", message: "synthetic-error-marker",
          } }));
          return;
        }
        if (!question && interruptedFirst && inputs.length === (prior ? 2 : 1)) {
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
        if (question && inputs.length === 1) {
          const namespace = (body.tools ?? []).find((tool: {name?:string}) => tool.name === "message_user");
          offeredQuestion = (namespace?.tools ?? body.tools ?? []).some((tool: {name?:string}) => tool.name === "request_user_input");
          const call = {
            type: "function_call", id: "fc_question", call_id: "call_question", name: "request_user_input",
            ...(namespace && { namespace: "message_user" }),
            arguments: JSON.stringify({ questions: [{ id: "destination", header: "Region", question: "Select region",
              options: [{label:"Local",description:"Nearby"},{label:"Remote",description:"Far away"}] }] }),
          };
          for (const event of [
            { type:"response.created", response:{ id:"question",status:"in_progress",output:[] } },
            { type:"response.output_item.added", output_index:0, item:{...call, arguments:""} },
            { type:"response.output_item.done", output_index:0, item:call },
            { type:"response.completed",response:{ id:"question",status:"completed",output:[call] } },
          ]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
          res.end();
          return;
        }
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
          undefined, false, false, undefined, question ? ask : undefined,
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
        const seed = saved.mock.calls.at(-1);
        if (interruptedFirst || edit || scenario === "prior-rolled-back" || scenario === "prior-newer") {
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
        if (scenario.startsWith("prior-compressed-")) {
          const { home } = service.apiHome(adapter, executable!, "api", "test-endpoint", model, storage);
          const sessions = join(home, "sessions");
          const thread = saved.mock.calls.at(-1)![2].threadId!;
          const name = (await readdir(sessions, { recursive: true })).find(p => p.endsWith(thread + ".jsonl"));
          expect(name).toBeTruthy();
          const path = join(sessions, name!);
          await writeFile(path + ".zst", zstdCompressSync(await readFile(path)), { flag: "wx" });
          await unlink(path);
          const transcript = await readCodexHistory(path, thread, signal);
          const prompts = [...transcript.values()].flat().filter(msg => msg.role === "user");
          expect(prompts.map(msg => msg.content)).toEqual(["KEPT_CONTEXT", "OBSOLETE_TURN"]);
          const interruptions = [...transcript.values()].flat().filter(msg => msg.runInterruption);
          expect(interruptions).toHaveLength(interruptedFirst ? 1 : 0);
          if (interruptedFirst) expect(interruptions[0]!.runInterruption?.startMessageId).toBe(prompts[1]!.id);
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
            ...(scenario === "stop-continue" || scenario === "prior-rolled-back" ? [original] : []),
            {
              id: "one",
              ...(edit ? { previousLinkIds: ["original"] } : {}),
              role: "user",
              createdAt: new Date().toISOString(),
              content: "Test the native API route",
            },
          ],
        };
        const delivered: unknown[] = [];
        const submit = async () => {
          const events = [];
          for await (const event of runtime.run(next)) {
            events.push(event);
            if (rejected) delivered.push(event);
          }
          return events;
        };
        if (rejected) {
          const code = scenario === "auth-error" ? "MODEL_CONNECTION_AUTH" : "MODEL_CONNECTION_RATE_LIMIT";
          await expect(submit()).rejects.toThrow(code);
          expect(inputs).toHaveLength(rejectionIndex);
          expect(diagnostic).toHaveBeenCalledWith(expect.objectContaining({ level: "error", code }), sessionId);
          expect(JSON.stringify([delivered, diagnostic.mock.calls])).not.toContain("synthetic-error-marker");
          // The provider has recovered. A duplicate delivery is still blocked,
          // but an explicit edit can start again without the rejected prompt.
          await expect(submit()).rejects.toThrow(/already been delivered/);
          expect(inputs).toHaveLength(rejectionIndex);
          const edited = [];
          for await (const event of runtime.run({
            ...next, runId: "after-rejection" as RunId,
            messages: [...before, { ...original, id: "resend", previousLinkIds: ["one"], content: "Edited after rejection" }],
          })) edited.push(event);
          expect(edited.at(-1)?.type).toBe("completed");
          expect(inputs).toHaveLength(rejectionIndex + 1);
          expect(inputs.at(-1)).toContain("Edited after rejection");
          expect(inputs.at(-1)).not.toContain("Test the native API route");
          if (prior) {
            expect(inputs.at(-1)?.match(/KEPT_CONTEXT/g)).toHaveLength(1);
            expect(inputs.at(-1)).toContain("Native API route confirmed.");
            expect(inputs.at(-1)).not.toContain("synthetic-error-marker");
          }
          expect(saved.mock.calls.at(-1)?.[2].pending).toBeUndefined();
          return;
        }
        let events;
        if (scenario === "prior-newer") {
          // The native second turn exists, but this client still has the first checkpoint.
          const [profile, session, checkpoint, workspace] = seed!;
          const current = saved.mock.calls.at(-1)![2];
          expect(current.threadId).toBe(checkpoint.threadId);
          expect(current.lastTurnId).not.toBe(checkpoint.lastTurnId);
          await store.saveBinding(profile, session, checkpoint, workspace);
          await expect(submit()).rejects.toThrow(/history/i);
          expect(inputs).toHaveLength(2);
          expect(await store.loadBinding(profile, session, workspace)).toEqual(checkpoint);
          return;
        }
        if (scenario === "prior-archived") {
          const { home } = service.apiHome(adapter, executable!, "api", "test-endpoint", model, storage);
          const threadId = seed![2].threadId;
          const rpc = new CodexRpc(executable!, home, storage, {
            home, model, apiKey: "local-test-lease", baseUrl: `http://127.0.0.1:${address.port}/v1`,
          }, undefined, undefined, true);
          try {
            await rpc.initialize();
            await rpc.request("thread/archive", { threadId });
            expect((await readdir(join(home, "archived_sessions"))).some(file => file.includes(threadId))).toBe(true);
          } finally {
            rpc.close();
            await rpc.waitForExit();
          }
          expect((await submit()).at(-1)?.type).toBe("completed");
          expect(saved.mock.calls.at(-1)![2].threadId).toBe(threadId);
          expect(inputs).toHaveLength(2);
          expect(inputs[1]).toContain("KEPT_CONTEXT");
          expect(inputs[1]).toContain("Test the native API route");
          return;
        }
        if (scenario === "prior-rolled-back") {
          const { home } = service.apiHome(adapter, executable!, "api", "test-endpoint", model, storage);
          const [profile, session, checkpoint, workspace] = saved.mock.calls.at(-1)!;
          const rpc = new CodexRpc(executable!, home, storage, {
            home, model, apiKey: "local-test-lease", baseUrl: `http://127.0.0.1:${address.port}/v1`,
          }, undefined, undefined, true);
          try {
            await rpc.initialize();
            const threadId = checkpoint.threadId;
            await rpc.request("thread/resume", { threadId, cwd: storage, model, excludeTurns: true });
            await rpc.request("thread/revert", { threadId, beforeTurnId: checkpoint.lastTurnId });
            const tail = await rpc.request("thread/turns/list", {
              threadId, sortDirection: "desc", limit: 1, itemsView: "notLoaded",
            });
            expect(tail.data[0].id).toBe(checkpoint.codexEdit!.retained!.lastTurnId);
          } finally {
            rpc.close();
            await rpc.waitForExit();
          }
          const outcome = await submit().then(() => undefined, error => error);
          expect.soft(inputs).toHaveLength(2);
          expect.soft(outcome).toBeInstanceOf(Error);
          expect.soft(outcome?.message).toMatch(/history/i);
          expect(await store.loadBinding(profile, session, workspace)).toEqual(checkpoint);
          return;
        }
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
        if (question) {
          expect(offeredQuestion).toBe(true);
          expect(ask).toHaveBeenCalledOnce();
          expect(inputs).toHaveLength(2);
          if (interruptedFirst) {
            expect(inputs[1]).not.toContain("call_question");
          } else {
            const result = JSON.parse(inputs[1]!).find((row: {call_id:string;type:string}) =>
              row.call_id === "call_question" && row.type === "function_call_output");
            expect(JSON.parse(result.output)).toEqual({
              answers: scenario === "native-question" ? { destination: { answers: ["Remote"] } } : {},
            });
            const initial = saved.mock.calls.at(-1)![2].threadId;
            for await (const _event of runtime.run({
              ...next, runId:"follow" as RunId, messages:[...next.messages, {...original,id:"two",content:"continue"}],
            })) { /* Verify a fresh app-server resumes without asking twice. */ }
            expect(saved.mock.calls.at(-1)![2].threadId).toBe(initial);
            expect(ask).toHaveBeenCalledOnce();
            expect(inputs).toHaveLength(3);
            expect(inputs[2]).toContain("continue");
          }
        }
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
          if (scenario.startsWith("prior-fork-")) {
            const { home } = service.apiHome(adapter, executable!, "api", "test-endpoint", model, storage);
            const rpc = new CodexRpc(executable!, home, storage, {
              home, model, apiKey: "local-test-lease", baseUrl: `http://127.0.0.1:${address.port}/v1`,
            }, undefined, undefined, true);
            try {
              await rpc.initialize();
              type Thread = { id: string; path: string };
              const { thread } = await rpc.request<{ thread: Thread }>("thread/read", {
                threadId: final!.threadId, includeTurns: false,
              });
              const original = await readCodexHistory(thread.path, thread.id, signal);
              const texts = (messages: typeof original) =>
                [...messages.values()].flat().filter(m => m.role === "user").map(m => m.content);
              expect(texts(original)).toEqual(["KEPT_CONTEXT", "Test the native API route"]);
              expect(final!.lastTurnId).toBeTruthy();
              const { thread: fork } = await rpc.request<{ thread: Thread }>("thread/fork", {
                threadId: thread.id, beforeTurnId: final!.lastTurnId, threadSource: "user",
                cwd: storage, model, excludeTurns: true,
              });
              expect(fork.id).not.toBe(thread.id);
              const history = await readCodexHistory(fork.path, fork.id, signal);
              expect(texts(history)).toEqual(["KEPT_CONTEXT"]);
              expect([...history.values()].flat().some(m => m.content === "Native API route confirmed.")).toBe(true);
              const result = await scanSessionHistory(signal, storage, { CODEX_HOME: home }, new Set(["codex"]));
              expect(result.partial).toBe(false);
              const record = result.records.find(r => r.id === fork.id);
              expect(result.records.filter(r => r.id === thread.id)).toHaveLength(1);
              expect(toNamespacedPath(result.records.find(r => r.id === thread.id)!.path)).toBe(toNamespacedPath(thread.path));
              expect(record?.messages.filter(m => m.role === "user").map(m => m.text)).toEqual(["KEPT_CONTEXT"]);
              expect(record?.lastTurnId).toBe([...history.keys()].at(-1));
              expect(inputs).toHaveLength(3);
            } finally {
              rpc.close();
            }
          }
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
          expect(request.url?.split("?")[0]).toBe(route);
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
        expect(invalidRequests).toBe(0);
      }
    },
    60_000,
  );
}
