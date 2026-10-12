import { it, expect } from "vitest";
import { mkdtemp, writeFile, readFile, rm, access } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { prepareBundledPackages } from "../tools/distribution/bundled-packages.mjs";

async function fixture(extra = {}) {
  const root = await mkdtemp(join(tmpdir(), "modera-bundled-"));
  const manifest = {
    apiVersion: 1,
    id: "test.example",
    name: "Example",
    version: "0.1.0",
    activationScope: "scoped",
    main: "dist/index.cjs",
    permissions: [],
    tools: [],
  };
  const bytes = gzipSync(
    JSON.stringify({
      format: 1,
      compatibility: {
        minHostVersion: "0.1.0",
        maxHostVersion: "0.2.0",
        platforms: ["any"],
      },
      files: {
        "plugin.json": Buffer.from(JSON.stringify(manifest)).toString("base64"),
        "dist/index.cjs": Buffer.from(
          "exports.activate = async () => ({});",
        ).toString("base64"),
        ...extra,
      },
    }),
  );
  const entry = {
    id: manifest.id,
    version: manifest.version,
    directory: "example",
    repository: "modera-ai/plugin-example",
    tag: "v0.1.0",
    asset: "example.moderax",
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.length,
  };
  await writeFile(join(root, entry.asset), bytes);
  await writeFile(
    join(root, "lock.json"),
    JSON.stringify({ format: 1, plugins: [entry] }),
  );
  return { root, entry, bytes };
}

it("extracts locked prebuilt plugins without a source checkout", async () => {
  const { root } = await fixture();
  try {
    const destination = await prepareBundledPackages(
      join(root, "lock.json"),
      join(root, "plugins"),
      { packageDirectory: root },
    );
    expect(
      JSON.parse(
        await readFile(join(destination, "example/plugin.json"), "utf8"),
      ).id,
    ).toBe("test.example");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("rejects corrupted artifacts without publishing a partial plugin directory", async () => {
  const { root, bytes, entry } = await fixture();
  try {
    bytes[0] ^= 1;
    await writeFile(join(root, entry.asset), bytes);
    await expect(
      prepareBundledPackages(join(root, "lock.json"), join(root, "plugins"), {
        packageDirectory: root,
      }),
    ).rejects.toThrow("checksum");
    await expect(access(join(root, "plugins"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("uses the runtime decoder to reject archive traversal even with a matching hash", async () => {
  const { root } = await fixture({
    "../escape": Buffer.from("bad").toString("base64"),
  });
  try {
    await expect(
      prepareBundledPackages(join(root, "lock.json"), join(root, "plugins"), {
        packageDirectory: root,
      }),
    ).rejects.toThrow("Unsafe package path");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("refuses a locked package that is incompatible with the host release", async () => {
  const { root } = await fixture();
  try {
    await expect(
      prepareBundledPackages(join(root, "lock.json"), join(root, "plugins"), {
        packageDirectory: root,
        hostVersion: "0.2.0",
      }),
    ).rejects.toThrow("host version incompatible");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("downloads public packages anonymously and refreshes an existing development directory", async () => {
  const { root, bytes } = await fixture();
  try {
    let requests = 0;
    const destination = join(root, "plugins");
    const options = {
      gh: "missing-gh-command",
      request: async () => {
        requests++;
        return new Response(bytes);
      },
    };
    await prepareBundledPackages(join(root, "lock.json"), destination, options);
    await prepareBundledPackages(join(root, "lock.json"), destination, options);
    expect(requests).toBe(2);
    const entry = join(destination, "example/dist/index.cjs");
    const before = await readFile(entry, "utf8");
    await expect(
      prepareBundledPackages(join(root, "lock.json"), destination, {
        ...options,
        request: async () => new Response("unavailable", { status: 503 }),
      }),
    ).rejects.toThrow("503");
    expect(await readFile(entry, "utf8")).toBe(before);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("reuses verified cached archives offline and redownloads corrupt cache", async () => {
  const { root, bytes, entry } = await fixture();
  try {
    let requests = 0;
    const options = {
      cacheDirectory: join(root, "cache"),
      request: async () => {
        requests++;
        return new Response(bytes);
      },
    };
    const lock = join(root, "lock.json"),
      target = join(root, "plugins");
    await prepareBundledPackages(lock, target, options);
    await prepareBundledPackages(lock, target, {
      ...options,
      request: async () => {
        throw new Error("offline");
      },
    });
    expect(requests).toBe(1);
    await writeFile(
      join(root, "cache", `${entry.sha256}.moderax`),
      Buffer.alloc(bytes.length),
    );
    await prepareBundledPackages(lock, target, options);
    expect(requests).toBe(2);
    expect(
      JSON.parse(await readFile(join(target, "example/plugin.json"), "utf8"))
        .id,
    ).toBe(entry.id);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
