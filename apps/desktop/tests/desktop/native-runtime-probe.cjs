const assert = require("node:assert/strict");
const { join } = require("node:path");
const { writeFileSync, mkdirSync } = require("node:fs");
const { app } = require("electron");
const Database = require("better-sqlite3");
const artifacts = process.argv[2];
const { HistoryIndexClient } = require(join(artifacts, "history-client.cjs"));
const { startProcess } = require(join(artifacts, "process-adapter.cjs"));
const profile = join(artifacts, "profile");
mkdirSync(profile, { recursive: true });
app.setPath("userData", profile);
const result = {
  passed: false,
  versions: {
    electron: process.versions.electron,
    node: process.versions.node,
    modules: process.versions.modules,
    napi: process.versions.napi,
  },
  ptyPids: [],
  ptyCommands: [],
  errors: [],
};
const handles = new Set();
let index;
const bounded = (work, label) => {
  let timer;
  return Promise.race([
    work,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out`)), 15000);
    }),
  ]).finally(() => clearTimeout(timer));
};
async function terminal(command, marker) {
  let output = "",
    ready,
    exited;
  const seen = new Promise((done) => (ready = done));
  const closed = new Promise((done) => (exited = done));
  const record = { marker: String(marker), output: "" };
  result.ptyCommands.push(record);
  const handle = await startProcess(
    {
      mode: "pty",
      executable: process.env.ComSpec || "C:\\Windows\\System32\\cmd.exe",
      args: ["/d", "/q", "/c", command],
      cwd: profile,
      cols: 100,
      rows: 30,
    },
    {
      output(_stream, text) {
        output += text;
        record.output = output;
        if (
          typeof marker === "string"
            ? output.includes(marker)
            : marker.test(output)
        )
          ready();
      },
      exit(code, signal) {
        exited({ code, signal });
      },
    },
  );
  handles.add(handle);
  result.ptyPids.push(handle.pid);
  await bounded(seen, "PTY output");
  return {
    handle,
    output: () => output,
    closed: closed.then((exit) => {
      handles.delete(handle);
      return { ...exit, output };
    }),
  };
}
app.on("quit", (_event, code) => {
  result.quitCode = code;
  writeFileSync(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
});
process.on("uncaughtException", (error) => {
  result.errors.push(error.stack);
  result.passed = false;
  app.exit(1);
});
app.whenReady().then(async () => {
  try {
    assert.equal(
      process.versions.electron,
      process.env.YOMNI_NATIVE_EXPECTED_ELECTRON ??
        process.env.YOMNI_NATIVE_EXPECTED_ELECTRON,
    );
    assert.equal(
      process.versions.node,
      process.env.YOMNI_NATIVE_EXPECTED_NODE ??
        process.env.YOMNI_NATIVE_EXPECTED_NODE,
    );
    const path = join(profile, "native.sqlite");
    let database = new Database(path);
    database.exec("CREATE TABLE items (value TEXT NOT NULL)");
    database.transaction(() => {
      database.prepare("INSERT INTO items VALUES (?)").run("Yomni SQLite 中文");
    })();
    database.close();
    database = new Database(path);
    assert.equal(
      database.prepare("SELECT value FROM items").get().value,
      "Yomni SQLite 中文",
    );
    assert.throws(
      database.transaction(() => {
        database.prepare("INSERT INTO items VALUES (?)").run("rollback");
        throw new Error("rollback");
      }),
    );
    assert.equal(
      database.prepare("SELECT COUNT(*) AS n FROM items").get().n,
      1,
    );
    database.close();
    result.sqlite = { persisted: true, rollback: true };

    const worker = join(artifacts, "history-worker.cjs");
    const indexPath = join(profile, "history.sqlite");
    const document = {
      id: "11111111-1111-4111-8111-111111111111",
      projectId: "native-project",
      updatedAt: "first",
      messages: [
        { id: "m1", role: "user", content: "原生索引 config/runtime.toml" },
      ],
    };
    index = new HistoryIndexClient(worker, indexPath);
    await index.update(document);
    const first = await index.search("native-project", "config/runtime", 0);
    assert.deepEqual(first.hits, [{ sessionId: document.id, messageId: "m1" }]);
    await index.close();
    index = new HistoryIndexClient(worker, indexPath);
    assert.equal(
      (await index.search("native-project", "原生索引", 0)).generation,
      first.generation,
    );
    await index.update({
      ...document,
      updatedAt: "second",
      messages: [
        ...document.messages,
        { id: "m2", role: "assistant", content: "Native appended text" },
      ],
    });
    assert.deepEqual(
      (await index.search("native-project", "appended", 0)).hits,
      [{ sessionId: document.id, messageId: "m2" }],
    );
    await index.remove(document.id);
    assert.deepEqual(
      (await index.search("native-project", "原生索引", 0)).hits,
      [],
    );
    await index.close();
    index = undefined;
    result.historyWorker = {
      persisted: true,
      incremented: true,
      removed: true,
      closed: true,
    };

    const completed = await terminal(
      "echo YOMNI_NATIVE_PTY_READY",
      "YOMNI_NATIVE_PTY_READY",
    );
    assert.equal((await bounded(completed.closed, "PTY completion")).code, 0);
    const cancelled = await terminal(
      "echo YOMNI_NATIVE_PTY_WAITING & set /p YOMNI_NATIVE_INPUT=",
      "YOMNI_NATIVE_PTY_WAITING",
    );
    cancelled.handle.resize(120, 40);
    cancelled.handle.stop();
    await bounded(cancelled.closed, "PTY cancellation");
    const encoded = Buffer.from(
      "[Console]::WriteLine('YOMNI_NATIVE_DESCENDANT:' + $PID); while ($true) { Start-Sleep -Seconds 1 }",
      "utf16le",
    ).toString("base64");
    const descendant = await terminal(
      `powershell.exe -NoProfile -EncodedCommand ${encoded}`,
      /YOMNI_NATIVE_DESCENDANT:\d+/,
    );
    const descendantPid = /YOMNI_NATIVE_DESCENDANT:(\d+)/.exec(
      descendant.output(),
    );
    assert.ok(descendantPid, "PTY descendant process reports its PID");
    result.ptyPids.push(Number(descendantPid[1]));
    descendant.handle.stop();
    await bounded(descendant.closed, "PTY descendant cancellation");
    result.pty = {
      output: true,
      completed: true,
      resized: true,
      cancelled: true,
      descendantCancelled: true,
    };
    result.passed = true;
  } catch (error) {
    result.errors.push(error.stack);
  } finally {
    for (const handle of handles) handle.stop();
    await index?.close().catch((error) => result.errors.push(error.stack));
    if (result.errors.length) result.passed = false;
    process.exitCode = result.passed ? 0 : 1;
    app.quit();
  }
});
