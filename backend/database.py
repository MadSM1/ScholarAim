"""Database layer for ScholarAim supporting Supabase Postgres (DATABASE_URL) and local SQLite."""

from __future__ import annotations

import json
import queue
import re
import shutil
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

from .config import DATABASE_URL, DB_PATH, GCS_BACKUP_DB_PATH

_backup_lock = threading.Lock()
_pg_pool: queue.LifoQueue[Any] = queue.LifoQueue(maxsize=6)


def is_postgres() -> bool:
    return DATABASE_URL.startswith(("postgres://", "postgresql://"))


class PgRow(dict):
    """Row dictionary compatible with both sqlite3.Row integer indexing and dict/key access."""

    def __init__(self, columns: list[str], values: tuple[Any, ...]) -> None:
        super().__init__(zip(columns, values))
        self._values = values

    def __getitem__(self, key: Any) -> Any:
        if isinstance(key, int):
            return self._values[key]
        return super().__getitem__(key)


def _translate_sqlite_to_pg(sql: str) -> tuple[str, bool]:
    """Translate SQLite '?' placeholders and literal '%' for psycopg, appending RETURNING id on inserts."""
    out: list[str] = []
    in_quote = False
    i = 0
    n = len(sql)
    while i < n:
        ch = sql[i]
        if ch == "'":
            out.append(ch)
            if in_quote and i + 1 < n and sql[i + 1] == "'":
                out.append("'")
                i += 2
                continue
            in_quote = not in_quote
        elif ch == "%" and in_quote:
            out.append("%%")
        elif ch == "%" and not in_quote:
            out.append("%%")
        elif ch == "?" and not in_quote:
            out.append("%s")
        else:
            out.append(ch)
        i += 1

    translated = "".join(out).strip().rstrip(";")
    needs_returning = False
    m = re.match(r"^INSERT\s+INTO\s+(?:public\.)?([a-zA-Z0-9_]+)\b", translated, re.IGNORECASE)
    if m:
        tbl = m.group(1).lower()
        if tbl != "sessions" and not re.search(r"\bRETURNING\b", translated, re.IGNORECASE):
            translated = f"{translated} RETURNING id"
            needs_returning = True
    return translated, needs_returning


class PgCursorWrapper:
    def __init__(self, cur: Any, lastrowid: int | None = None) -> None:
        self._cur = cur
        self.lastrowid = lastrowid

    def _wrap(self, raw_row: tuple[Any, ...] | None) -> PgRow | None:
        if raw_row is None or not self._cur.description:
            return None
        cols = [col.name for col in self._cur.description]
        return PgRow(cols, raw_row)

    def fetchone(self) -> PgRow | None:
        return self._wrap(self._cur.fetchone())

    def fetchall(self) -> list[PgRow]:
        if not self._cur.description:
            return []
        cols = [col.name for col in self._cur.description]
        return [PgRow(cols, r) for r in self._cur.fetchall()]


class PgConnectionWrapper:
    def __init__(self, raw_conn: Any) -> None:
        self._conn = raw_conn

    def execute(self, sql: str, params: tuple[Any, ...] | list[Any] = ()) -> PgCursorWrapper:
        pg_sql, needs_returning = _translate_sqlite_to_pg(sql)
        cur = self._conn.cursor()
        cur.execute(pg_sql, tuple(params) if params else None)
        last_id: int | None = None
        if needs_returning:
            row = cur.fetchone()
            if row is not None:
                last_id = int(row[0])
        return PgCursorWrapper(cur, lastrowid=last_id)

    def commit(self) -> None:
        self._conn.commit()

    def rollback(self) -> None:
        self._conn.rollback()


def _acquire_pg_conn() -> Any:
    import psycopg

    while not _pg_pool.empty():
        try:
            cand = _pg_pool.get_nowait()
        except queue.Empty:
            break
        try:
            if not cand.closed:
                cand.execute("SELECT 1")
                cand.rollback()
                return cand
        except Exception:
            try:
                cand.close()
            except Exception:
                pass
    return psycopg.connect(DATABASE_URL, connect_timeout=10, prepare_threshold=None)


def _release_pg_conn(raw_conn: Any) -> None:
    if raw_conn is None or getattr(raw_conn, "closed", True):
        return
    try:
        _pg_pool.put_nowait(raw_conn)
    except queue.Full:
        raw_conn.close()


def restore_db_from_backup() -> None:
    """On Cloud Run boot, hydrate local /tmp SQLite DB from mounted Cloud Storage volume if present."""
    if not GCS_BACKUP_DB_PATH:
        return
    backup_path = Path(GCS_BACKUP_DB_PATH)
    try:
        if backup_path.exists() and backup_path.stat().st_size > 0:
            if not DB_PATH.exists() or DB_PATH.stat().st_size == 0:
                DB_PATH.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(backup_path, DB_PATH)
                print(f"[DB] Restored SQLite database from {backup_path} ({DB_PATH.stat().st_size} bytes)")
    except Exception as exc:
        print(f"[DB Warning] Could not restore backup from {backup_path}: {exc}")


def sync_db_to_backup(source_conn: sqlite3.Connection) -> None:
    """Persist committed SQLite state to mounted Cloud Storage volume via consistent online backup."""
    if not GCS_BACKUP_DB_PATH:
        return
    backup_path = Path(GCS_BACKUP_DB_PATH)
    staging_path = Path(f"{DB_PATH}.bak")
    with _backup_lock:
        try:
            dst_conn = sqlite3.connect(staging_path)
            try:
                source_conn.backup(dst_conn)
            finally:
                dst_conn.close()
            backup_path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(staging_path, backup_path)
        except Exception as exc:
            print(f"[DB Warning] Could not sync SQLite backup to {backup_path}: {exc}")


def get_connection() -> sqlite3.Connection:
    """Open a SQLite connection with row dictionary access enabled."""
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


@contextmanager
def db_session() -> Iterator[Any]:
    """Context manager that uses Supabase Postgres when DATABASE_URL is configured, else SQLite."""
    if is_postgres():
        raw_conn = _acquire_pg_conn()
        wrapper = PgConnectionWrapper(raw_conn)
        try:
            yield wrapper
            wrapper.commit()
        except Exception:
            try:
                wrapper.rollback()
            except Exception:
                pass
            try:
                raw_conn.close()
            except Exception:
                pass
            raise
        else:
            _release_pg_conn(raw_conn)
        return

    conn = get_connection()
    before_changes = conn.total_changes
    try:
        yield conn
        conn.commit()
        if GCS_BACKUP_DB_PATH and conn.total_changes > before_changes:
            sync_db_to_backup(conn)
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    """Verify Supabase Postgres connection (if DATABASE_URL is set) or initialize local SQLite."""
    if is_postgres():
        with db_session() as conn:
            conn.execute("SELECT 1").fetchone()
        return

    restore_db_from_backup()
    with db_session() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT UNIQUE NOT NULL,
                name TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'student',
                grade_level INTEGER NOT NULL DEFAULT 10,
                school_name TEXT DEFAULT 'Frisco ISD',
                is_demo INTEGER NOT NULL DEFAULT 0,
                hac_connected INTEGER NOT NULL DEFAULT 0,
                hac_url TEXT DEFAULT 'https://hac.friscoisd.org',
                canvas_connected INTEGER NOT NULL DEFAULT 0,
                canvas_url TEXT DEFAULT '',
                canvas_token TEXT DEFAULT '',
                class_rank TEXT DEFAULT 'N/A',
                official_gpa TEXT DEFAULT NULL,
                settings_json TEXT NOT NULL DEFAULT '{}',
                last_synced_at TEXT DEFAULT '',
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                remember_me INTEGER NOT NULL DEFAULT 0,
                hac_cred_enc TEXT DEFAULT NULL,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS classes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                course_code TEXT DEFAULT '',
                name TEXT NOT NULL,
                teacher_name TEXT DEFAULT '',
                teacher_email TEXT DEFAULT '',
                room TEXT DEFAULT '',
                period TEXT DEFAULT '',
                day_type TEXT DEFAULT 'A',
                semester TEXT DEFAULT 'S1',
                tier TEXT NOT NULL DEFAULT 'Reg',
                credits REAL NOT NULL DEFAULT 1.0,
                q1 REAL,
                q2 REAL,
                q3 REAL,
                q4 REAL,
                percent REAL,
                letter_grade TEXT DEFAULT 'N/A',
                is_included INTEGER NOT NULL DEFAULT 1,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS assignments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                class_id INTEGER,
                title TEXT NOT NULL,
                category TEXT DEFAULT 'Progress',
                score REAL,
                total_points REAL DEFAULT 100.0,
                due_date TEXT DEFAULT '',
                completed INTEGER NOT NULL DEFAULT 0,
                is_missing INTEGER NOT NULL DEFAULT 0,
                source TEXT DEFAULT 'hac',
                posted_at TEXT DEFAULT '',
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                FOREIGN KEY (class_id) REFERENCES classes(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS transcript_courses (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                school_year TEXT NOT NULL,
                grade_level TEXT NOT NULL,
                course_code TEXT DEFAULT '',
                name TEXT NOT NULL,
                tier TEXT NOT NULL DEFAULT 'Reg',
                sem1 REAL,
                sem2 REAL,
                final_grade REAL,
                credits REAL NOT NULL DEFAULT 1.0,
                is_ea INTEGER NOT NULL DEFAULT 0,
                is_included INTEGER NOT NULL DEFAULT 1,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS interim_progress (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                report_date TEXT NOT NULL,
                period TEXT NOT NULL,
                course_name TEXT NOT NULL,
                teacher_name TEXT DEFAULT '',
                room TEXT DEFAULT '',
                progress_grade TEXT DEFAULT '',
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS attendance_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                event_date TEXT NOT NULL,
                day_label TEXT DEFAULT '',
                details TEXT NOT NULL,
                category TEXT DEFAULT 'Flagged',
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS gpa_scenarios (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                name TEXT NOT NULL,
                overrides_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS college_plans (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL UNIQUE,
                target_college TEXT DEFAULT 'UT Austin',
                endorsement TEXT DEFAULT 'STEM & Multidisciplinary',
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS college_courses (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                plan_id INTEGER NOT NULL,
                subject_area TEXT NOT NULL,
                grade_level INTEGER NOT NULL,
                course_code TEXT DEFAULT '',
                course_name TEXT NOT NULL,
                tier TEXT NOT NULL DEFAULT 'Reg',
                credits REAL NOT NULL DEFAULT 1.0,
                status TEXT NOT NULL DEFAULT 'planned',
                source TEXT NOT NULL DEFAULT 'manual',
                FOREIGN KEY (plan_id) REFERENCES college_plans(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS activities (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                plan_id INTEGER NOT NULL,
                name TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT '',
                category TEXT NOT NULL DEFAULT 'Club',
                hours_per_week REAL NOT NULL DEFAULT 2.0,
                days_json TEXT NOT NULL DEFAULT '["M","W"]',
                color TEXT NOT NULL DEFAULT 'indigo',
                FOREIGN KEY (plan_id) REFERENCES college_plans(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS weekly_schedule (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                plan_id INTEGER NOT NULL,
                day_of_week TEXT NOT NULL,
                title TEXT NOT NULL,
                time_str TEXT NOT NULL DEFAULT '4:00 PM',
                category TEXT NOT NULL DEFAULT 'Commitment',
                FOREIGN KEY (plan_id) REFERENCES college_plans(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS college_tips (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                plan_id INTEGER NOT NULL,
                do_tips_json TEXT NOT NULL DEFAULT '[]',
                skip_tips_json TEXT NOT NULL DEFAULT '[]',
                generated_at TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (plan_id) REFERENCES college_plans(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS tutor_messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                assignment_id INTEGER,
                interaction_id TEXT DEFAULT '',
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS tutor_sources (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                assignment_id INTEGER,
                title TEXT NOT NULL,
                source_type TEXT NOT NULL DEFAULT 'notes',
                content TEXT NOT NULL,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );
            """
        )
        # Safe schema migrations for existing app.db
        cols = {r[1] for r in conn.execute("PRAGMA table_info(users)").fetchall()}
        if "official_gpa" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN official_gpa TEXT DEFAULT NULL")
        cc_cols = {r[1] for r in conn.execute("PRAGMA table_info(college_courses)").fetchall()}
        if "source" not in cc_cols:
            conn.execute("ALTER TABLE college_courses ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'")
        act_cols = {r[1] for r in conn.execute("PRAGMA table_info(activities)").fetchall()}
        if "role" not in act_cols:
            conn.execute("ALTER TABLE activities ADD COLUMN role TEXT NOT NULL DEFAULT ''")
        if "category" not in act_cols:
            conn.execute("ALTER TABLE activities ADD COLUMN category TEXT NOT NULL DEFAULT 'Club'")
        sess_cols = {r[1] for r in conn.execute("PRAGMA table_info(sessions)").fetchall()}
        if "hac_cred_enc" not in sess_cols:
            conn.execute("ALTER TABLE sessions ADD COLUMN hac_cred_enc TEXT DEFAULT NULL")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS study_threads (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                title TEXT NOT NULL,
                detected_subject TEXT NOT NULL DEFAULT '',
                detected_unit TEXT NOT NULL DEFAULT '',
                ap_slug TEXT NOT NULL DEFAULT '',
                assignment_id INTEGER,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
            """
        )
        tm_cols = {r[1] for r in conn.execute("PRAGMA table_info(tutor_messages)").fetchall()}
        if "thread_id" not in tm_cols:
            conn.execute("ALTER TABLE tutor_messages ADD COLUMN thread_id INTEGER DEFAULT NULL")
        ts_cols = {r[1] for r in conn.execute("PRAGMA table_info(tutor_sources)").fetchall()}
        if "thread_id" not in ts_cols:
            conn.execute("ALTER TABLE tutor_sources ADD COLUMN thread_id INTEGER DEFAULT NULL")
        if "source_url" not in ts_cols:
            conn.execute("ALTER TABLE tutor_sources ADD COLUMN source_url TEXT NOT NULL DEFAULT ''")
        if "mime_type" not in ts_cols:
            conn.execute("ALTER TABLE tutor_sources ADD COLUMN mime_type TEXT NOT NULL DEFAULT ''")


def row_to_dict(row: Any) -> dict | None:
    """Convert a sqlite3.Row or PgRow to a plain dictionary."""
    if row is None:
        return None
    d = dict(row)
    if "settings_json" in d and isinstance(d["settings_json"], str):
        try:
            d["settings"] = json.loads(d["settings_json"])
        except json.JSONDecodeError:
            d["settings"] = {}
    return d
