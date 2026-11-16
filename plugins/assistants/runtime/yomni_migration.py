"""One-time SQLite namespace upgrade. Stored prose and record identities are unchanged."""
from __future__ import annotations

import os
import sqlite3
import time
import uuid
from contextlib import closing
from pathlib import Path


def migrate_database(database: Path, namespace: str) -> None:
    if not database.exists() or not namespace.startswith("yomni_"):
        return
    legacy = "pal_" + namespace[len("yomni_"):]
    lock = database.with_suffix(".yomni-migration.lock")
    deadline = time.monotonic() + 120
    while True:
        try:
            handle = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            os.write(handle, str(os.getpid()).encode("ascii"))
            os.close(handle)
            break
        except FileExistsError:
            if time.monotonic() > deadline:
                raise RuntimeError("Another memory worker is upgrading this database; restart Yomni after it finishes")
            time.sleep(0.1)
    try:
        with closing(sqlite3.connect(database, timeout=30)) as source:
            tables = {row[1] for row in source.execute("PRAGMA table_list") if row[0] == "main" and row[2] == "table" and not row[1].startswith("sqlite_")}
            if not any(name.startswith(legacy + "_") for name in tables):
                return
            if any(name.startswith(namespace + "_") for name in tables):
                raise RuntimeError("Both memory namespaces contain data; the original database was preserved for review")
            backup = database.with_name(database.name + ".before-yomni-" + str(uuid.uuid4()))
            with closing(sqlite3.connect(backup)) as saved:
                source.backup(saved)
            staging = database.with_name(database.name + ".yomni-" + str(uuid.uuid4()))
            from octop_memory.storage.backends.sqlite import SqliteMemoryBackend
            from octop_memory.storage.backends.fts_text import register_fts_functions
            initialized = SqliteMemoryBackend(namespace, staging)
            initialized.close()
            quoted = lambda value: '"' + value.replace('"', '""') + '"'
            translate = lambda name: name.replace(legacy + "_", namespace + "_", 1) if name.startswith(legacy + "_") else ("yomni_" + name[4:] if name.startswith("pal_") else name)
            with closing(sqlite3.connect(backup)) as original, closing(sqlite3.connect(staging)) as destination:
                register_fts_functions(destination)
                destination.execute("PRAGMA foreign_keys=OFF")
                for name in sorted(tables):
                    target = translate(name)
                    if destination.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (target,)).fetchone() is None:
                        sql = original.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone()[0]
                        destination.execute(sql.replace(name, target))
                    columns = [row[1] for row in original.execute("PRAGMA table_info(" + quoted(name) + ")")]
                    statement = "INSERT OR REPLACE INTO " + quoted(target) + " (" + ",".join(map(quoted, columns)) + ") VALUES (" + ",".join("?" for _ in columns) + ")"
                    for row in original.execute("SELECT " + ",".join(map(quoted, columns)) + " FROM " + quoted(name)):
                        values = [namespace if column == "namespace" and item == legacy else "yomni" if column == "host" and item == "pal" else item for column, item in zip(columns, row)]
                        destination.execute(statement, values)
                    if original.execute("SELECT COUNT(*) FROM " + quoted(name)).fetchone()[0] != destination.execute("SELECT COUNT(*) FROM " + quoted(target)).fetchone()[0]:
                        raise RuntimeError("Memory migration row count mismatch; the original database was preserved")
                if list(destination.execute("PRAGMA foreign_key_check")):
                    raise RuntimeError("Memory migration reference mismatch; the original database was preserved")
                destination.commit()
                if destination.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                    raise RuntimeError("Memory migration integrity check failed")
                destination.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            if source.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()[0] != 0:
                raise RuntimeError("Memory database is still in use; restart Yomni to finish the upgrade")
        os.replace(staging, database)
    finally:
        lock.unlink(missing_ok=True)
