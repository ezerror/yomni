import { z } from "zod";

const version = "2026-07-28";
const extension = "io.modelcontextprotocol/events";
const subscriptionId = "io.modelcontextprotocol/subscriptionId";
const maxFrame = 1_048_576;
const jsonObject = z.record(z.unknown());
const cursor = z.string().max(8192).nullable();
const definition = z.object({
  name: z.string().min(1).max(256),
  description: z.string().optional(),
  delivery: z.array(z.enum(["poll", "push", "webhook"])).nonempty(),
  inputSchema: jsonObject,
  payloadSchema: jsonObject,
});
const discovery = z.object({
  resultType: z.literal("complete"),
  supportedVersions: z.array(z.string()),
  capabilities: z
    .object({
      extensions: z.record(jsonObject).optional(),
    })
    .optional(),
});
const catalog = z.object({
  resultType: z.literal("complete"),
  events: z.array(definition),
  nextCursor: cursor.optional(),
});
const occurrence = z.object({
  eventId: z.string().min(1).max(8192),
  name: z.string().min(1).max(256),
  timestamp: z.string().datetime({ offset: true }),
  data: jsonObject,
  cursor: cursor.optional(),
});
const active = z.object({
  cursor,
  truncated: z.boolean(),
  heartbeatMs: z
    .number()
    .int()
    .positive()
    .max(Math.floor(2_147_483_647 / 3)),
});
const heartbeat = z.object({ cursor });
const notification = z.object({
  jsonrpc: z.literal("2.0"),
  method: z.string(),
  params: z.object({ _meta: jsonObject }).passthrough(),
});
const responseSchema = z
  .object({
    jsonrpc: z.literal("2.0"),
    id: z.string().nullable(),
  })
  .passthrough();
const errorCode = z.object({ code: z.number().int() });

export type McpEventDefinition = z.infer<typeof definition>;
export type McpEventOccurrence = z.infer<typeof occurrence>;
export type McpEventFrame =
  | ({ kind: "active" } & z.infer<typeof active>)
  | { kind: "heartbeat"; cursor: string | null }
  | { kind: "event"; event: McpEventOccurrence }
  | { kind: "error" | "terminated"; code: number };

/** The connection owner supplies authenticated HTTP POSTs to its approved endpoint. */
export type McpEventPost = (init: {
  headers: Headers;
  body: string;
  signal: AbortSignal;
}) => Promise<Response>;

class McpEventsResponseError extends Error {
  constructor(
    readonly code: number,
    readonly status: number,
  ) {
    super("The connector rejected the MCP Events request.");
  }
}
function completed(value: unknown, id: string, status: number): unknown {
  const reply = responseSchema.parse(value);
  if (reply.id !== id && !(reply.id === null && "error" in reply))
    throw new Error("MCP Events response belongs to another request.");
  if ("error" in reply)
    throw new McpEventsResponseError(errorCode.parse(reply.error).code, status);
  if (status >= 400 || !("result" in reply))
    throw new Error("The connector did not return an MCP Events result.");
  return reply.result;
}
function responseType(response: Response): string | undefined {
  return response.headers
    .get("content-type")
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
}

async function* eventSource(response: Response): AsyncGenerator<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("The connector returned an empty event stream.");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let buffered = "";
  let data = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      buffered += chunk.done
        ? decoder.decode()
        : decoder.decode(chunk.value, { stream: true });
      if (chunk.done && buffered.endsWith("\r")) buffered += "\n";
      let line: RegExpExecArray | null;
      while ((line = /^([^\r\n]*)(\r\n|\n|\r(?!$))/.exec(buffered))) {
        buffered = buffered.slice(line[0].length);
        const content = line[1]!;
        if (content.startsWith("data:")) {
          data += content.slice(5).replace(/^ /, "") + "\n";
          if (data.length > maxFrame)
            throw new Error("MCP event frame is too large.");
        } else if (!content && data) {
          const value = JSON.parse(data) as unknown;
          data = "";
          yield value;
        }
      }
      if (buffered.length + data.length > maxFrame)
        throw new Error("MCP event frame is too large.");
      if (chunk.done) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function rpcResult(response: Response, id: string): Promise<unknown> {
  if (responseType(response) === "text/event-stream") {
    for await (const value of eventSource(response)) {
      if (responseSchema.safeParse(value).success)
        return completed(value, id, response.status);
    }
    throw new Error(
      "The connector closed before returning the MCP Events result.",
    );
  }
  if (responseType(response) !== "application/json")
    throw new McpEventsResponseError(0, response.status);
  return completed(await response.json(), id, response.status);
}

function headerValue(value: string): string {
  return /^[!-~](?:[ -~]*[!-~])?$/.test(value) && !value.startsWith("=?")
    ? value
    : "=?base64?" + Buffer.from(value, "utf8").toString("base64") + "?=";
}

function argumentHeaders(
  schema: Record<string, unknown>,
  args?: Record<string, unknown>,
): Headers {
  const headers = new Headers();
  const names = new Set<string>();
  const visit = (raw: unknown, value: unknown, reachable: boolean) => {
    if (!raw || typeof raw !== "object") return;
    if (Array.isArray(raw)) {
      for (const item of raw) visit(item, undefined, false);
      return;
    }
    const node = raw as Record<string, unknown>;
    if (Object.hasOwn(node, "x-mcp-header")) {
      const name = node["x-mcp-header"];
      const type = node.type;
      if (
        !reachable ||
        typeof name !== "string" ||
        !/^[!#$%&'*+.^_`|~0-9a-z-]+$/i.test(name) ||
        names.has(name.toLowerCase()) ||
        (type !== "string" && type !== "integer" && type !== "boolean")
      )
        throw new Error(
          "The connector declared an invalid event routing header.",
        );
      names.add(name.toLowerCase());
      if (value !== undefined && value !== null) {
        if (
          type === "integer"
            ? !Number.isSafeInteger(value)
            : typeof value !== type
        )
          throw new Error(
            "The event filter contains an invalid routing parameter.",
          );
        headers.set("Mcp-Param-" + name, headerValue(String(value)));
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (
        key === "properties" &&
        child &&
        typeof child === "object" &&
        !Array.isArray(child)
      ) {
        for (const [field, definition] of Object.entries(child)) {
          const fieldValue =
            value && typeof value === "object" && Object.hasOwn(value, field)
              ? (value as Record<string, unknown>)[field]
              : undefined;
          visit(definition, fieldValue, reachable);
        }
      } else if (
        [
          "items",
          "oneOf",
          "anyOf",
          "allOf",
          "not",
          "if",
          "then",
          "else",
          "$defs",
          "additionalProperties",
          "patternProperties",
        ].includes(key)
      ) {
        visit(child, undefined, false);
      }
    }
  };
  for (const [key, child] of Object.entries(schema)) {
    if (key === "properties") visit({ properties: child }, args, true);
    else if (key === "x-mcp-header")
      throw new Error(
        "The connector declared an invalid event routing header.",
      );
    else visit(child, undefined, false);
  }
  return headers;
}

export class McpEventsHttp {
  private advertised?: boolean;
  private next = 0;
  constructor(private readonly post: McpEventPost) {}

  private request(
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
    headers = new Headers(),
  ) {
    const id = String(++this.next);
    headers.set("Accept", "application/json, text/event-stream");
    headers.set("Content-Type", "application/json");
    headers.set("MCP-Protocol-Version", version);
    headers.set("Mcp-Method", method);
    if (typeof params.name === "string")
      headers.set("Mcp-Name", headerValue(params.name));
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": version,
          "io.modelcontextprotocol/clientInfo": {
            name: "Yomni",
            version: "1.0.0",
          },
          "io.modelcontextprotocol/clientCapabilities": {
            extensions: { [extension]: {} },
          },
        },
      },
    });
    return { id, response: this.post({ headers, body, signal }) };
  }

  async discover(signal: AbortSignal): Promise<boolean> {
    if (this.advertised !== undefined) return this.advertised;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
    const { id, response } = this.request("server/discover", {}, deadline);
    try {
      const result = discovery.parse(await rpcResult(await response, id));
      return (this.advertised =
        result.supportedVersions.includes(version) &&
        !!result.capabilities?.extensions?.[extension]);
    } catch (error) {
      if (
        error instanceof McpEventsResponseError &&
        ([-32601, -32022].includes(error.code) ||
          (error.code === 0 && [400, 404, 405, 415].includes(error.status)))
      )
        return (this.advertised = false);
      throw error;
    }
  }

  async list(signal: AbortSignal): Promise<readonly McpEventDefinition[]> {
    if (!(await this.discover(signal))) return [];
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
    const all: McpEventDefinition[] = [];
    const seen = new Set<string>();
    let next: string | null | undefined;
    do {
      const { id, response } = this.request(
        "events/list",
        next == null ? {} : { cursor: next },
        deadline,
      );
      const page = catalog.parse(await rpcResult(await response, id));
      for (const event of page.events) {
        try {
          argumentHeaders(event.inputSchema);
          all.push(event);
        } catch {
          // Other valid descriptors on the same server remain available.
        }
      }
      next = page.nextCursor;
      if (next != null) {
        if (seen.has(next))
          throw new Error("The connector repeated its event catalog cursor.");
        seen.add(next);
      }
    } while (next != null);
    return all;
  }

  async *stream(
    input: {
      event: McpEventDefinition;
      arguments: Record<string, unknown>;
      cursor: string | null;
    },
    signal: AbortSignal,
  ): AsyncGenerator<McpEventFrame> {
    if (
      !input.event.delivery.includes("push") ||
      !(await this.discover(signal))
    )
      throw new Error("Choose an event type that supports push delivery.");
    const controller = new AbortController();
    const cancellation = AbortSignal.any([signal, controller.signal]);
    let heartbeatMs: number | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const watchdog = () => {
      timer = setTimeout(
        () => controller.abort(new Error("MCP Events stream timed out.")),
        heartbeatMs === undefined ? 15_000 : heartbeatMs * 3,
      );
      timer.unref();
    };
    watchdog();
    try {
      const { id, response } = this.request(
        "events/stream",
        {
          name: input.event.name,
          arguments: input.arguments,
          cursor: input.cursor,
        },
        cancellation,
        argumentHeaders(input.event.inputSchema, input.arguments),
      );
      const reply = await response;
      if (!reply.ok || responseType(reply) !== "text/event-stream") {
        await rpcResult(reply, id);
        throw new Error("The connector did not open an MCP Events stream.");
      }
      for await (const value of eventSource(reply)) {
        if (responseSchema.safeParse(value).success) {
          z.object({ resultType: z.literal("complete") }).parse(
            completed(value, id, reply.status),
          );
          return;
        }
        const frame = notification.parse(value);
        if (frame.params._meta[subscriptionId] !== id)
          throw new Error("MCP Events frame belongs to another subscription.");
        if (
          heartbeatMs === undefined &&
          frame.method !== "notifications/events/active"
        )
          throw new Error(
            "The connector sent an event before acknowledging the stream.",
          );
        clearTimeout(timer!);
        switch (frame.method) {
          case "notifications/events/active": {
            const state = active.parse(frame.params);
            heartbeatMs = state.heartbeatMs;
            yield { kind: "active", ...state };
            break;
          }
          case "notifications/events/heartbeat":
            yield { kind: "heartbeat", ...heartbeat.parse(frame.params) };
            break;
          case "notifications/events/event": {
            const event = occurrence.parse(frame.params);
            if (event.name !== input.event.name)
              throw new Error("MCP Events frame has an unexpected event type.");
            yield { kind: "event", event };
            break;
          }
          case "notifications/events/error":
            yield { kind: "error", ...errorCode.parse(frame.params.error) };
            break;
          case "notifications/events/terminated":
            yield {
              kind: "terminated",
              ...errorCode.parse(frame.params.error),
            };
            return;
        }
        watchdog();
      }
      cancellation.throwIfAborted();
      throw new Error("MCP Events stream disconnected.");
    } finally {
      clearTimeout(timer!);
      controller.abort();
    }
  }
}
