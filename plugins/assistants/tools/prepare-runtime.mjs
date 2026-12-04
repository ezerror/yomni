import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdir, access, cp } from "node:fs/promises";
import { dirname, join, resolve, toNamespacedPath } from "node:path";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const source = resolve(dirname(fileURLToPath(import.meta.url)), "../runtime");

/** Plugin build preparation only; activation always uses the installed local bundle. */
export async function prepareMemoryRuntime(destination) {
  const lock = JSON.parse(
    await readFile(join(source, "runtime-lock.json"), "utf8"),
  );
  const target = lock.python.targets[`${process.platform}-${process.arch}`];
  if (!target)
    throw new Error("The memory runtime is not packaged for this platform");
  const directory = join(source, "python");
  const executable = join(directory, target.executable);
  if (
    !(await access(executable).then(
      () => true,
      () => false,
    ))
  ) {
    const cache = resolve(source, "../.tmp/runtime-cache");
    await mkdir(cache, { recursive: true });
    const archive = join(
      cache,
      `python-${lock.python.version}-${process.platform}-${process.arch}.tar.gz`,
    );
    let bytes = await readFile(archive).catch(() => undefined);
    if (
      !bytes ||
      createHash("sha256").update(bytes).digest("hex") !== target.sha256
    ) {
      const response = await fetch(target.url);
      if (!response.ok)
        throw new Error(`Python runtime download failed (${response.status})`);
      bytes = Buffer.from(await response.arrayBuffer());
      if (createHash("sha256").update(bytes).digest("hex") !== target.sha256)
        throw new Error(
          "Python runtime checksum does not match the pinned release",
        );
      await writeFile(archive, bytes);
    }
    await mkdir(directory, { recursive: true });
    await exec("tar", ["-xzf", archive, "-C", directory], {
      windowsHide: true,
    });
  }
  let verifiedExecutable = executable;
  if (destination) {
    const shipped = resolve(destination);
    const python = join(shipped, "python", dirname(target.executable));
    await mkdir(python, { recursive: true });
    for (const name of [
      "worker.py",
      "runtime-lock.json",
      "THIRD_PARTY_NOTICES",
      "vendor",
    ])
      await cp(join(source, name), join(shipped, name), {
        recursive: true,
        filter: (path) =>
          !path.endsWith("__pycache__") && !path.endsWith(".pyc"),
      });
    await exec(
      toNamespacedPath(executable),
      [
        "-I",
        "-B",
        join(source, "../tools/package-memory-python.py"),
        toNamespacedPath(python),
      ],
      { windowsHide: true },
    );
    verifiedExecutable = join(shipped, "python", target.executable);
  }
  const probe = await exec(
    toNamespacedPath(verifiedExecutable),
    [
      "-I",
      "-B",
      "-c",
      "import sqlite3,sys; c=sqlite3.connect(':memory:'); c.execute('CREATE VIRTUAL TABLE f USING fts5(text)'); print(sys.version.split()[0])",
    ],
    { windowsHide: true },
  );
  if (probe.stdout.trim() !== lock.python.version)
    throw new Error("Bundled Python version mismatch");
  return {
    executable,
    version: lock.python.version,
    engine: lock.octopMemory.version,
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  console.log(JSON.stringify(await prepareMemoryRuntime(process.argv[2])));
}
