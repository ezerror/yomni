import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ output: "" }));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const execFile = vi.fn();
  Object.defineProperty(execFile, Symbol.for("nodejs.util.promisify.custom"), {
    value: async () => ({ stdout: state.output, stderr: "" }),
  });
  return { ...actual, execFile };
});
import { SshService } from "../apps/desktop/src/main/ssh/ssh-service";
let directory: string | undefined;
afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});
it("selects the first readable identity instead of falling back to agent after one missing key", async () => {
  directory = await mkdtemp(join(tmpdir(), "ssh-config-"));
  const identity = join(directory, "key with spaces");
  await writeFile(identity, "test key");
  state.output = `hostname internal\nuser developer\nport 2222\nidentityfile ${join(directory, "missing")}\nidentityfile "${identity}"\nproxyjump gateway\n`;
  const service = new SshService(
    join(directory, "config.json"),
    { encrypt: (x) => x, decrypt: (x) => x },
    async () => true,
  );
  expect(await service.importConfig("development")).toMatchObject({
    host: "internal",
    username: "developer",
    port: 2222,
    authMethod: "privateKey",
    privateKeyPath: identity,
    jumpHost: "gateway",
  });
  service.dispose();
});
it("rejects unsupported ProxyCommand instead of silently connecting directly", async () => {
  state.output =
    "hostname internal\nuser developer\nproxycommand custom-proxy %h %p\n";
  const service = new SshService(
    "unused",
    { encrypt: (x) => x, decrypt: (x) => x },
    async () => true,
  );
  await expect(service.importConfig("development")).rejects.toThrow(
    "ProxyCommand",
  );
  service.dispose();
});
