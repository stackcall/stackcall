import importlib.util
import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path


spec = importlib.util.spec_from_file_location(
    "sqlite_backup", Path(__file__).resolve().parents[1] / "sqlite-backup.py"
)
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)


class SqliteBackupTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.source = self.root / "volume" / "stackcall.sqlite3"
        self.source.parent.mkdir()
        self.snapshots = self.root / "backups"
        self.erasures = self.root / "exclusoes" / "exclusoes.jsonl"
        self.erasures.parent.mkdir(mode=0o700)
        self.erasures.touch(mode=0o600)
        self.writer = sqlite3.connect(self.source)
        self.addCleanup(self.writer.close)
        self.writer.executescript("""
            PRAGMA journal_mode = WAL;
            PRAGMA user_version = 14;
            CREATE TABLE usuarios (id INTEGER PRIMARY KEY, nome TEXT);
            CREATE TABLE sessoes (id TEXT);
            CREATE TABLE logins_aparelho (id TEXT);
            CREATE TABLE codigos_aparelho (id TEXT);
            CREATE TABLE recuperacoes (id TEXT);
            INSERT INTO usuarios VALUES (1, 'Antes');
            INSERT INTO sessoes VALUES ('fixture');
            INSERT INTO logins_aparelho VALUES ('fixture');
            INSERT INTO codigos_aparelho VALUES ('fixture');
            INSERT INTO recuperacoes VALUES ('fixture');
        """)

    def test_copies_wal_and_restores_after_invalidating_live_access(self):
        self.writer.execute("UPDATE usuarios SET nome = 'Gravado no WAL'")
        self.writer.commit()
        snapshot = backup.backup(self.source, self.snapshots)
        self.assertEqual(snapshot.parent, self.snapshots)
        self.assertTrue(self.source.with_name(self.source.name + '-wal').is_file())
        if os.name != "nt":
            self.assertEqual(snapshot.stat().st_mode & 0o777, 0o600)
            self.assertEqual(self.snapshots.stat().st_mode & 0o777, 0o700)

        dest = self.root / "restaurado.sqlite3"
        backup.restore(snapshot, dest, self.snapshots)
        with closing(sqlite3.connect(dest)) as restored:
            self.assertEqual(restored.execute("SELECT nome FROM usuarios").fetchone(), ("Gravado no WAL",))
            self.assertEqual(restored.execute("PRAGMA integrity_check").fetchone(), ("ok",))
            for table in ("sessoes", "logins_aparelho", "codigos_aparelho", "recuperacoes"):
                self.assertEqual(restored.execute(f"SELECT count(*) FROM {table}").fetchone(), (0,))

    def test_retains_fourteen_days_and_rejects_backups_inside_active_volume(self):
        self.snapshots.mkdir(mode=0o700)
        old = self.snapshots / "porteiro-20200101T000000Z.sqlite3"
        old.touch()
        recent = self.snapshots / "porteiro-20200114T000000Z.sqlite3"
        recent.touch()
        unrelated = self.snapshots / "outro.sqlite3"
        unrelated.touch()
        backup.backup(self.source, self.snapshots, datetime(2020, 1, 16, tzinfo=timezone.utc))
        self.assertFalse(old.exists())
        self.assertTrue(recent.exists())
        self.assertTrue(unrelated.exists())
        with self.assertRaises(ValueError):
            backup.backup(self.source, self.source.parent / "incorreto")

    def test_another_writer_of_backups_cannot_enter_during_restore(self):
        with backup.locked(self.snapshots):
            with self.assertRaises(OSError):
                backup.backup(self.source, self.snapshots)

    def test_restore_requires_the_separate_deletion_log(self):
        snapshot = backup.backup(self.source, self.snapshots)
        self.erasures.unlink()
        dest = self.root / "restaurado.sqlite3"
        with self.assertRaises(ValueError):
            backup.restore(snapshot, dest, self.snapshots)
        self.assertFalse(dest.exists())

    def test_restore_requires_explicit_replacement_and_preserves_current_database_on_failure(self):
        snapshot = backup.backup(self.source, self.snapshots)
        dest = self.root / "restaurado.sqlite3"
        backup.restore(snapshot, dest, self.snapshots)
        with closing(sqlite3.connect(dest)) as current:
            current.execute("UPDATE usuarios SET nome = 'Atual'")
            current.commit()
        with self.assertRaises(ValueError):
            backup.restore(snapshot, dest, self.snapshots)

        corrupt = self.snapshots / "invalido.sqlite3"
        corrupt.write_bytes(b"not sqlite")
        with self.assertRaises(sqlite3.DatabaseError):
            backup.restore(corrupt, dest, self.snapshots, replace=True)
        with closing(sqlite3.connect(dest)) as current:
            self.assertEqual(current.execute("SELECT nome FROM usuarios").fetchone(), ("Atual",))

        emergency = backup.restore(snapshot, dest, self.snapshots, replace=True)
        backup.restore(emergency, dest, self.snapshots, replace=True)
        with closing(sqlite3.connect(dest)) as current:
            self.assertEqual(current.execute("SELECT nome FROM usuarios").fetchone(), ("Atual",))


if __name__ == "__main__":
    unittest.main()
