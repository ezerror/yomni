import { expect, it } from "vitest";
import { StdioRpc } from "../src/transport/stdio-rpc";

function pipe(noise: unknown[]) {
  const code = `
    const noise = JSON.parse(process.argv[1]);
    const send = value => console.log(JSON.stringify(value));
    require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
      const { id, method, result } = JSON.parse(line);
      if (!method) {
        send({ id: 1, result: { thread: "first", approved: [id, result] } });
      } else if (id === 2) {
        noise.forEach(send);
        send({ id: "1", method: "item/commandExecution/requestApproval", params: { turnId: "a" } });
        send({ id: 2, result: "second" });
        send({ id: 2, result: "duplicate" });
      } else if (id === 3) {
        send({ id: 1, error: { message: "late" } });
        send({ id, result: "third" });
      }
    });
  `;
  return new StdioRpc(process.execPath, ["-e", code, JSON.stringify(noise)], false);
}

it.each([
  { id: "1", result: "string" },
  { id: "02", error: { message: "wrong error" } },
  { id: "1e0", result: "exponent" },
  { id: true, result: "boolean" },
  { id: [2], result: "array" },
  { id: { toString: "not callable" }, result: "object" },
  { id: 1, params: { unexpected: true } },
  { id: 1, method: false, result: "method" },
  { id: 2, method: { name: "turn/completed" }, params: {} },
  { id: [], method: "turn/started", params: {} },
  { id: null, method: "turn/completed", params: {} },
  { params: { unknown: true } },
])("does not route ambiguous frame %# into a pending call or an approval", async frame => {
  const rpc = pipe([frame]);
  const events: unknown[] = [];
  rpc.subscribe(message => {
    events.push(message);
    if (message.method === "item/commandExecution/requestApproval") rpc.reply(message.id!, "accept");
  });
  try {
    const results = await Promise.allSettled([
      rpc.request("thread/resume", {}, 3000),
      rpc.request("thread/read", {}, 3000),
    ]);
    expect(results).toEqual([
      { status: "fulfilled", value: { thread: "first", approved: ["1", "accept"] } },
      { status: "fulfilled", value: "second" },
    ]);
    expect(events).toEqual([
      { id: "1", method: "item/commandExecution/requestApproval", params: { turnId: "a" } },
    ]);
    expect(await rpc.request("turn/start", {}, 3000)).toBe("third");
  } finally {
    rpc.close();
    await rpc.waitForExit();
  }
});

it("preserves the method and code when a provider error has no usable detail", async () => {
  const rpc = pipe([{ id: 2, error: { code: -32602, message: { raw: "detail" } } }]);
  rpc.subscribe(message => { if (message.id === "1") rpc.reply("1", "accept"); });
  try {
    const outcome = await Promise.allSettled([rpc.request("thread/resume"), rpc.request("thread/read")]);
    expect(outcome[0]?.status).toBe("fulfilled");
    expect(outcome[1]).toMatchObject({
      status: "rejected", reason: { method: "thread/read", code: -32602, message: "Unknown CLI error" },
    });
  } finally {
    rpc.close();
    await rpc.waitForExit();
  }
});
