import { fork } from "node:child_process";
import { createServer } from "node:http";
import {
  mkdtemp,
  mkdir,
  symlink,
  writeFile,
  readFile,
  rm,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";

it("watches source, preserves the last successful deployment and restores SDK packages on stop", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-dev-client-"));
  const host = join(root, "host"),
    plugin = join(root, "plugin");
  await mkdir(join(host, "modera-app/core"), { recursive: true });
  await symlink(
    resolve("core/packages"),
    join(host, "modera-app/core/packages"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await mkdir(join(host, "modera-app/artifacts/dev-bridge"), {
    recursive: true,
  });
  await writeFile(join(host, "modera-app/artifacts/devkit-state.json"), "1");
  await mkdir(join(plugin, "src"), { recursive: true });
  for (const name of ["contracts", "plugin-sdk", "plugin-build"]) {
    await mkdir(join(plugin, "node_modules/@modera", name), {
      recursive: true,
    });
    await writeFile(
      join(plugin, "node_modules/@modera", name, "original"),
      name,
    );
  }
  const dependency = join(root, "plugin-dependency");
  await mkdir(join(dependency, "src"), { recursive: true });
  await mkdir(join(dependency, "node_modules"));
  await writeFile(
    join(dependency, "plugin.json"),
    JSON.stringify({
      apiVersion: 1,
      id: "modera.dependency",
      name: "Dependency",
      version: "1.0.0",
      main: "dist/index.cjs",
      permissions: [],
    }),
  );
  await writeFile(
    join(dependency, "package.json"),
    JSON.stringify({ name: "dependency-fixture", type: "module" }),
  );
  await writeFile(
    join(dependency, "src/index.ts"),
    "export const activate = () => ({});",
  );
  await writeFile(
    join(plugin, "plugin.json"),
    JSON.stringify({
      apiVersion: 1,
      id: "example.development",
      name: "Development",
      version: "1.0.0",
      main: "dist/index.cjs",
      permissions: [],
      dependencies: [
        { id: "modera.dependency", version: "1.0.0" },
        { id: "modera.optional", version: "1.0.0", optional: true },
      ],
    }),
  );
  await writeFile(
    join(plugin, "package.json"),
    JSON.stringify({ name: "fixture", type: "module" }),
  );
  const source = join(plugin, "src/index.ts");
  await writeFile(
    source,
    'export const activate = () => ({ marker: "first-marker" });',
  );
  const deployments = [];
  let detached = false,
    output = "";
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    if (request.url === "/deploy")
      deployments.push(JSON.parse(body).directories);
    if (request.url === "/detach") detached = true;
    response.setHeader("Content-Type", "application/json");
    response.end(
      request.url === "/status" ? JSON.stringify({ plugins: [] }) : "{}",
    );
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  await writeFile(
    join(host, "modera-app/artifacts/dev-bridge/session.json"),
    JSON.stringify({
      url: `http://127.0.0.1:${server.address().port}`,
      token: "test",
      sessionId: "fixture",
    }),
  );
  const child = fork(
    resolve("core/packages/plugin-build/dist/dev-live.mjs"),
    [plugin, "--host", host],
    { silent: true },
  );
  child.stdout.on("data", (data) => (output += data));
  child.stderr.on("data", (data) => (output += data));
  async function until(predicate) {
    const deadline = Date.now() + 15000;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error(output);
      await new Promise((ok) => setTimeout(ok, 100));
    }
  }
  try {
    await until(() => deployments.length === 1);
    expect(deployments[0]).toHaveLength(2);
    expect(
      JSON.parse(await readFile(join(deployments[0][0], "plugin.json"), "utf8"))
        .id,
    ).toBe("modera.dependency");
    expect(
      await readFile(join(deployments[0][1], "dist/index.cjs"), "utf8"),
    ).toContain("first-marker");
    await writeFile(
      source,
      'export const activate = () => ({ marker: "second-marker" });',
    );
    await until(() => deployments.length === 2);
    expect(
      await readFile(join(deployments[1][1], "dist/index.cjs"), "utf8"),
    ).toContain("second-marker");
    await writeFile(source, "export const activate = !!!");
    await until(() => output.includes("保留上一版"));
    expect(deployments).toHaveLength(2);
    await writeFile(
      source,
      'export const activate = () => ({ marker: "third-marker" });',
    );
    await until(() => deployments.length === 3);
    await writeFile(join(host, "modera-app/artifacts/devkit-state.json"), "2");
    await until(() => deployments.length === 4);
    const connection = JSON.parse(
      await readFile(
        join(host, "modera-app/artifacts/dev-bridge/session.json"),
        "utf8",
      ),
    );
    connection.sessionId = "restarted-host";
    await writeFile(
      join(host, "modera-app/artifacts/dev-bridge/session.json"),
      JSON.stringify(connection),
    );
    await until(() => deployments.length === 5);
    expect(
      await readFile(join(deployments[4][1], "dist/index.cjs"), "utf8"),
    ).toContain("third-marker");
    child.send({ type: "modera-dev-stop" });
    await new Promise((ok, fail) => {
      child.once("exit", (code) =>
        code === 0 ? ok() : fail(new Error(output)),
      );
    });
    expect(detached).toBe(true);
    for (const name of ["contracts", "plugin-sdk", "plugin-build"])
      expect(
        await readFile(
          join(plugin, "node_modules/@modera", name, "original"),
          "utf8",
        ),
      ).toBe(name);
  } finally {
    if (child.exitCode === null) child.kill();
    await new Promise((ok) => server.close(ok));
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
