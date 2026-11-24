import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import type { PluginContext } from "@yomni/contracts";
import { activate, deactivate } from "../src/index";
import { ChannelStore } from "../src/store";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  await deactivate();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4icAAAAASUVORK5CYII=",
  "base64",
);
const secrets = {
  protect: async (text: string) => Buffer.from(text).toString("base64"),
  unprotect: async (text: string) => Buffer.from(text, "base64").toString(),
};

async function fixture(attachment: {
  name: string;
  mimeType?: string;
  bytes: number[];
}) {
  const directory = await mkdtemp(join(tmpdir(), "yomni-native-channel-media-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const requests: { path: string; body: Record<string, unknown> | FormData }[] =
    [];
  let url = "";
  const server = createServer(async (request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.url === "/gateway/bot") {
      response.end(JSON.stringify({ url: url.replace("http:", "ws:") }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);
    const type = String(request.headers["content-type"] ?? "");
    const body = type.startsWith("multipart/form-data")
      ? await new Response(bytes, {
          headers: { "content-type": type },
        }).formData()
      : JSON.parse(bytes.toString() || "{}");
    requests.push({ path: request.url!, body });
    response.end(JSON.stringify({ id: "sent", file_info: "uploaded-media" }));
  });
  const gateway = new WebSocketServer({ server });
  let peer: WebSocket | undefined;
  let ready = false;
  gateway.on("connection", (socket) => {
    peer = socket;
    socket.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 30000 } }));
    socket.on("message", (raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.op === 2) {
        ready = true;
        socket.send(
          JSON.stringify({
            op: 0,
            t: "READY",
            s: 1,
            d: { session_id: "qq-session" },
          }),
        );
      }
    });
  });
  cleanups.push(async () => {
    for (const socket of gateway.clients) socket.terminate();
    await new Promise<void>((resolve) => gateway.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing local port");
  url = `http://127.0.0.1:${address.port}`;

  const fetchOriginal = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "https://bots.qq.com/app/getAppAccessToken") {
        return Response.json({ access_token: "local-token", expires_in: 7200 });
      }
      // Only credentials are stubbed; gateway and all uploads use local wire I/O.
      if (!String(input).startsWith(url))
        throw new Error("Unexpected remote request");
      return fetchOriginal(input, init);
    },
  );
  const path = join(directory, "channels.json");
  const store = new ChannelStore(path, secrets);
  await store.initialize();
  await store.save({
    id: "",
    kind: "qq",
    name: "Native media",
    enabled: true,
    projectId: "project",
    selection: {
      profileId: "local",
      model: "model",
      reasoningEffort: "medium",
    },
    fields: { app_id: "bot", secret: "test-secret", api_base: url },
    responseMode: "invoke",
    showThinking: false,
    showToolHints: false,
  });
  const controller = new AbortController();
  cleanups.push(async () => controller.abort());
  const starts = vi.fn(async () => ({ runId: "native-run" }));
  const snapshots = vi.fn(async () => ({
    runId: "native-run",
    status: "completed",
    text: "Generated media",
    attachments: [attachment],
  }));
  const host = {
    storagePath: directory,
    localData: secrets,
    signal: controller.signal,
    resources: { signal: () => controller.signal },
    services: {
      projects: {
        call: async () => ({ items: [{ id: "project", name: "Project" }] }),
      },
      conversations: { call: async () => ({ id: "native-conversation" }) },
      runs: {
        call: async (operation: string) => {
          if (operation === "start") return starts();
          if (operation === "snapshot") return snapshots();
          return {};
        },
      },
      interactions: { call: async () => [] },
    },
  } as unknown as PluginContext;
  const activated = await activate(host);
  const workbench = activated!.renderers![0]!;
  const snapshot = () =>
    workbench.render!(
      { id: workbench.id, locale: "en", projectId: "project", sessionId: "" },
      {
        projectId: "project",
        sessionId: "",
        runId: "fixture",
        signal: controller.signal,
      },
    );
  await vi.waitFor(() => expect(ready).toBe(true));
  const deliver = async (kind: "channel" | "c2c") => {
    peer!.send(
      JSON.stringify({
        op: 0,
        t: kind === "channel" ? "AT_MESSAGE_CREATE" : "C2C_MESSAGE_CREATE",
        s: 2,
        d: {
          id: "incoming",
          channel_id: "guild-channel",
          author: { id: "user", user_openid: "user" },
          content: "<@bot> Generate an attachment",
        },
      }),
    );
    try {
      await vi.waitFor(
        async () => {
          const view = await snapshot();
          expect(
            (view.data as { routes: { lastOutcome?: string }[] }).routes[0]
              ?.lastOutcome,
          ).toBe("completed");
        },
        { timeout: 3000, interval: 20 },
      );
    } catch (error) {
      throw new Error(
        `Native media delivery did not settle: ${JSON.stringify({ requests: requests.map((request) => request.path), starts: starts.mock.calls.length, snapshots: snapshots.mock.calls.length })}`,
        { cause: error },
      );
    }
    expect(starts).toHaveBeenCalledTimes(1);
    expect(snapshots).toHaveBeenCalledTimes(1);
  };
  return { requests, deliver };
}

describe("native run output to channel media uploads", () => {
  it("sends the native snapshot PNG bytes as a QQ guild image upload", async () => {
    const { deliver, requests } = await fixture({
      name: "generated.png",
      mimeType: "image/png",
      bytes: Array.from(png),
    });
    await deliver("channel");
    const upload = requests.find((request) => request.body instanceof FormData);
    expect(upload?.path).toBe("/channels/guild-channel/messages");
    const form = upload!.body as FormData;
    expect(form.get("msg_id")).toBe("incoming");
    const image = form.get("file_image") as File;
    expect(image.name).toBe("generated.png");
    expect(image.type).toBe("image/png");
    expect(Buffer.from(await image.arrayBuffer())).toEqual(png);
  });

  it.each([
    ["image/png", 1],
    ["Image/PNG; charset=binary", 1],
    ["video/mp4", 2],
    ["audio/ogg", 3],
    ["application/pdf", 4],
    [undefined, 4],
  ] as const)(
    "sends native MIME %s with QQ media type %s",
    async (mimeType, fileType) => {
      const bytes = [65, 66, 67];
      const { deliver, requests } = await fixture({
        name: "generated-output",
        ...(mimeType ? { mimeType } : {}),
        bytes,
      });
      await deliver("c2c");
      const upload = requests.find((request) =>
        request.path.endsWith("/files"),
      );
      expect(upload?.body).toMatchObject({
        file_type: fileType,
        file_data: Buffer.from(bytes).toString("base64"),
      });
      expect(
        requests.some(
          (request) =>
            !(request.body instanceof FormData) &&
            (request.body.media as { file_info?: string } | undefined)
              ?.file_info === "uploaded-media",
        ),
      ).toBe(true);
    },
  );
});
