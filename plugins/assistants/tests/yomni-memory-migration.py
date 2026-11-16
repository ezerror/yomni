import sqlite3
import sys
import tempfile
from pathlib import Path

runtime = Path(__file__).resolve().parent.parent / "runtime"
sys.path.insert(0, str(runtime))
sys.path.insert(0, str(runtime / "vendor"))
from octop_memory.storage.backends.sqlite import SqliteMemoryBackend
from yomni_migration import migrate_database

with tempfile.TemporaryDirectory(prefix="yomni-memory-upgrade-") as directory:
    database = Path(directory) / "memory.sqlite"
    original = SqliteMemoryBackend("pal_1234567890", database)
    original.close()
    with sqlite3.connect(database) as connection:
        connection.execute("CREATE TABLE pal_sources (atom_id TEXT PRIMARY KEY, kind TEXT, source TEXT)")
        connection.execute("INSERT INTO pal_sources VALUES ('a', 'note', ?)", ('{"text":"pal.user text 中文"}',))
        connection.execute("CREATE TABLE pal_extracted_events (namespace TEXT, session_id TEXT, event_id TEXT)")
        connection.execute("INSERT INTO pal_extracted_events VALUES ('pal_1234567890', 'session', 'event')")
        before = connection.execute("SELECT COUNT(*) FROM pal_1234567890_meta").fetchone()[0]
    connection.close()
    migrate_database(database, "yomni_1234567890")
    migrate_database(database, "yomni_1234567890")
    with sqlite3.connect(database) as connection:
        assert connection.execute("SELECT COUNT(*) FROM yomni_1234567890_meta").fetchone()[0] == before
        assert connection.execute("SELECT source FROM yomni_sources").fetchone()[0] == '{"text":"pal.user text 中文"}'
        assert connection.execute("SELECT namespace FROM yomni_extracted_events").fetchone()[0] == "yomni_1234567890"
        assert connection.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        assert not connection.execute("SELECT name FROM sqlite_master WHERE name LIKE 'pal_%'").fetchall()
    connection.close()
    assert len(list(database.parent.glob("memory.sqlite.before-yomni-*"))) == 1
print("Yomni SQLite namespace migration passed")
