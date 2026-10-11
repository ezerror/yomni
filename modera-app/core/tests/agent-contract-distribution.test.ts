import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, relative, isAbsolute } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

it("typechecks a replacement Agent using only the distributed contracts outside the workspace", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-agent-contract-"));
  try {
    const target = join(root, "node_modules/@modera/contracts");
    await mkdir(target, { recursive: true });
    await cp(resolve("core/packages/contracts/dist"), join(target, "dist"), {
      recursive: true,
    });
    await cp(
      resolve("core/packages/contracts/package.json"),
      join(target, "package.json"),
    );
    const file = join(root, "consumer.mts");
    await writeFile(
      file,
      `
      import type { AgentRuntimeFactory, AgentRuntime, ModelRequest, AgentEvent } from "@modera/contracts";
      const create: AgentRuntimeFactory = dependencies => ({
        async *run(request: ModelRequest): AsyncIterable<AgentEvent> {
          request.signal.throwIfAborted();
          yield* dependencies.model.stream(request);
        }
      });
      const runtime: AgentRuntime = create({ model: { async *stream() { yield { type: "completed" }; } } });
      export { runtime };
    `,
    );
    const program = ts.createProgram([file], {
      strict: true,
      exactOptionalPropertyTypes: true,
      noEmit: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      types: [],
    });
    expect(
      ts
        .getPreEmitDiagnostics(program)
        .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")),
    ).toEqual([]);
    const dependencies = program
      .getSourceFiles()
      .filter((f) => !program.isSourceFileDefaultLibrary(f));
    expect(
      dependencies.some((f) => f.fileName.endsWith("agent-runtime.d.ts")),
    ).toBe(true);
    for (const dependency of dependencies) {
      const path = relative(
        ts.sys.realpath?.(root) ?? root,
        ts.sys.realpath?.(dependency.fileName) ?? dependency.fileName,
      );
      expect(
        path.startsWith("..") || isAbsolute(path),
        dependency.fileName,
      ).toBe(false);
      expect(dependency.fileName).not.toContain("kernel");
    }
  } finally {
    // mkdtemp creates this test-owned directory; verify its scope before removal.
    const path = relative(tmpdir(), root);
    if (
      path.startsWith("modera-agent-contract-") &&
      !path.includes("/") &&
      !path.includes("\\") &&
      !isAbsolute(path)
    ) {
      await rm(root, { recursive: true, force: true });
    }
  }
});
