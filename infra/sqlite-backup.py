#!/usr/bin/env python3
import argparse
import os
import re
import sqlite3
import sys
import tempfile
import time
from contextlib import closing, contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path


STAMP = "%Y%m%dT%H%M%SZ"
SNAPSHOT = re.compile(r"porteiro-(?:resgate-)?(\d{8}T\d{6}Z)(?:-\d+)?\.sqlite3")
ACCESS_TABLES = ("sessoes", "logins_aparelho", "codigos_aparelho", "recuperacoes")


@contextmanager
def locked(directory):
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if os.name != "nt" and directory.stat().st_mode & 0o077:
        raise ValueError("O diretório de backup precisa ter modo 0700.")
    fd = os.open(directory / ".lock", os.O_CREAT | os.O_RDWR, 0o600)
    with os.fdopen(fd, "r+b") as lock:
        if os.name == "nt":
            import msvcrt

            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def database(path):
    return sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=5)


def validate(conn, full=False):
    check = "integrity_check" if full else "quick_check"
    if conn.execute(f"PRAGMA {check}").fetchall() != [("ok",)]:
        raise ValueError("O SQLite reprovou na verificação de integridade.")
    if conn.execute("PRAGMA foreign_key_check").fetchone() is not None:
        raise ValueError("O SQLite contém referências inválidas.")
    version = conn.execute("PRAGMA user_version").fetchone()[0]
    if version < 1 or conn.execute(
        "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'usuarios'"
    ).fetchone() is None:
        raise ValueError("O arquivo não é um banco versionado do porteiro.")
    return version


def copy_pages(source, dest):
    deadline = time.monotonic() + 120

    def progress(_status, _remaining, _total):
        if time.monotonic() >= deadline:
            raise TimeoutError("Prazo de cópia do SQLite excedido.")

    with closing(database(source)) as live, closing(sqlite3.connect(dest, timeout=5)) as copy:
        live.backup(copy, pages=128, progress=progress, sleep=0.05)


def standalone(path, full=False):
    with closing(sqlite3.connect(path)) as conn:
        conn.execute("PRAGMA journal_mode = DELETE")
        return validate(conn, full)


def outside_volume(db, directory):
    if directory == db.parent or db.parent in directory.parents:
        raise ValueError("Escolha um diretório de backup fora do volume ativo.")


def next_snapshot(directory, now, emergency=False):
    label = "porteiro-resgate" if emergency else "porteiro"
    stem = f"{label}-{now.strftime(STAMP)}"
    dest = directory / f"{stem}.sqlite3"
    counter = 1
    while dest.exists():
        dest = directory / f"{stem}-{counter}.sqlite3"
        counter += 1
    return dest


def sync_dir(path):
    if os.name != "nt":
        fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def publish(source, dest):
    with tempfile.TemporaryDirectory(prefix=".copia-", dir=dest.parent) as temp:
        staged = Path(temp) / "snapshot.sqlite3"
        copy_pages(source, staged)
        standalone(staged)
        staged.chmod(0o600)
        with staged.open("rb+") as file:
            os.fsync(file.fileno())
        staged.replace(dest)
        sync_dir(dest.parent)


def prune(directory, now):
    cutoff = now - timedelta(days=14)
    for path in directory.iterdir():
        match = SNAPSHOT.fullmatch(path.name)
        if match and path.is_file() and not path.is_symlink():
            created = datetime.strptime(match[1], STAMP).replace(tzinfo=timezone.utc)
            if created < cutoff:
                path.unlink()


def backup(db, directory, now=None):
    db, directory = db.resolve(), directory.resolve()
    outside_volume(db, directory)
    now = now or datetime.now(timezone.utc)
    with locked(directory):
        dest = next_snapshot(directory, now)
        try:
            publish(db, dest)
        finally:
            prune(directory, now)
    return dest


def restore(snapshot, db, directory, replace=False):
    snapshot, db, directory = snapshot.resolve(strict=True), db.resolve(), directory.resolve()
    if snapshot == db or snapshot.parent != directory:
        raise ValueError("Escolha uma cópia do diretório de backup e um destino distinto.")
    if db.exists() and not replace:
        raise ValueError("Para substituir um banco existente, pare o porteiro e passe --replace.")
    erasures = directory.parent / "exclusoes" / "exclusoes.jsonl"
    if not erasures.is_file():
        raise ValueError("O registro de exclusões ao lado do backup é obrigatório para restaurar.")

    with locked(directory), tempfile.TemporaryDirectory(prefix=".restauro-", dir=directory) as temp:
        staged = Path(temp) / "restaurado.sqlite3"
        copy_pages(snapshot, staged)
        version = standalone(staged, full=True)
        with closing(sqlite3.connect(staged)) as conn, conn:
            conn.execute("PRAGMA foreign_keys = ON")
            for table in ACCESS_TABLES:
                if conn.execute("SELECT 1 FROM sqlite_schema WHERE name = ?", (table,)).fetchone():
                    conn.execute(f"DELETE FROM {table}")
            validate(conn)

        emergency = None
        if db.exists():
            with closing(database(db)) as current:
                if version > validate(current):
                    raise ValueError("A cópia tem uma versão mais nova que o banco de destino.")
            emergency = next_snapshot(directory, datetime.now(timezone.utc), emergency=True)
            publish(db, emergency)
        copy_pages(staged, db)
        db.chmod(0o600)
        with closing(database(db)) as restored:
            validate(restored, full=True)
        return emergency


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description="Backup e restauração do SQLite do porteiro")
    commands = parser.add_subparsers(dest="command", required=True)
    snapshot = commands.add_parser("backup")
    restorer = commands.add_parser("restore")
    restorer.add_argument("--snapshot", required=True, type=Path)
    restorer.add_argument("--replace", action="store_true")
    for command in (snapshot, restorer):
        command.add_argument("--db", required=True, type=Path)
        command.add_argument("--backup-dir", required=True, type=Path)
    args = parser.parse_args()
    try:
        if args.command == "backup":
            dest = backup(args.db, args.backup_dir)
            print(f"Backup verificado: {dest.name} ({dest.stat().st_size} bytes)")
        else:
            emergency = restore(args.snapshot, args.db, args.backup_dir, args.replace)
            print("Restauração verificada." + (f" Resgate: {emergency.name}" if emergency else ""))
    except (OSError, sqlite3.Error, ValueError) as error:
        print(f"Falha no {args.command}: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
