import { parentPort, workerData } from "node:worker_threads";
import Database from "better-sqlite3";

const { path, sql, params, limit, write } = workerData;
let db: Database.Database | undefined;
try {
  db = new Database(path, {
    readonly: !write,
    fileMustExist: true,
    timeout: 3000,
  });
  db.pragma("trusted_schema = OFF");
  db.pragma("foreign_keys = ON");
  db.defaultSafeIntegers(true);
  if (!write) db.pragma("query_only = ON");
  const statement = db.prepare(sql);
  if (write) {
    const result = db.transaction(() => statement.run(...params))();
    parentPort!.postMessage({
      result: {
        changes: result.changes,
        lastInsertRowid: String(result.lastInsertRowid),
      },
    });
  } else {
    if (!statement.readonly || !statement.reader)
      throw new Error("A read-only query is required");
    const rows: unknown[] = [];
    let truncated = false;
    let bytes = 0;
    for (const row of statement.iterate(...params)) {
      const value = JSON.parse(
        JSON.stringify(row, (_, item) =>
          typeof item === "bigint"
            ? item.toString()
            : Buffer.isBuffer(item)
              ? { type: "blob", bytes: item.length }
              : item,
        ),
      );
      bytes += Buffer.byteLength(JSON.stringify(value));
      if (rows.length >= limit || bytes > 1_000_000) {
        truncated = true;
        break;
      }
      rows.push(value);
    }
    parentPort!.postMessage({
      result: {
        columns: statement.columns().map((column) => column.name),
        rows,
        truncated,
      },
    });
  }
} catch (error) {
  parentPort!.postMessage({
    error: error instanceof Error ? error.message : String(error),
  });
} finally {
  db?.close();
  parentPort!.close();
}
