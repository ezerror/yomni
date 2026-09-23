import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { StdioRpc } from "../apps/desktop/src/main/connections/transport/stdio-rpc";
import { resolveLaunch } from "../apps/desktop/src/main/connections/transport/launch";

it("performs stdio RPC against a real child and rejects disconnected requests", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-rpc-"));
  let rpc: StdioRpc | undefined;
  try {
    const path = join(root, "fixture.cjs");
    await writeFile(
      path,
      `require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.method==='quit')process.exit(0);else process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{version:m.jsonrpc,value:m.params.value}})+'\\n')})`,
    );
    rpc = new StdioRpc(process.execPath, [path]);
    expect(await rpc.request("echo", { value: "hello" })).toEqual({
      version: "2.0",
      value: "hello",
    });
    await expect(rpc.request("quit")).rejects.toThrow("disconnected");
  } finally {
    rpc?.close();
    await rm(root, { recursive: true, force: true });
  }
});
it("resolves npm wrappers without executing a shell", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-shim-"));
  try {
    const script = join(root, "entry.js");
    const shim = join(root, "cli.cmd");
    await writeFile(script, "");
    await writeFile(shim, '@"node" "%dp0%\\entry.js" %*');
    const launch = resolveLaunch(shim);
    expect(launch.args).toEqual([script]);
    expect(launch.env.ELECTRON_RUN_AS_NODE).toBe("1");
    await writeFile(shim, "@echo unexpected wrapper");
    expect(() => resolveLaunch(shim)).toThrow("Unsupported CLI wrapper");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
