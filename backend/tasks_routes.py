"""Phase 3 API routes: Tasks, Canvas Sync, 7-Day Agenda & This Week."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

import httpx
from fastapi import APIRouter, Cookie, HTTPException
from pydantic import BaseModel

from .database import db_session
from .main import _require_user

router = APIRouter(prefix="/api/tasks", tags=["tasks-and-agenda"])


class TaskCreate(BaseModel):
    title: str
    class_id: int | None = None
    due_date: str = ""
    category: str = "Homework"
    total_points: float = 100.0


class TaskStatusUpdate(BaseModel):
    completed: bool


# ---------- Endpoints ----------

def _norm_date_iso(raw: str | None) -> str:
    """Normalize MM/DD/YYYY or YYYY-MM-DD to YYYY-MM-DD for accurate sorting and comparison."""
    if not raw:
        return ""
    text = raw.strip().split(" ")[0]
    for fmt in ("%Y-%m-%d", "%m/%d/%Y", "%m/%d/%y"):
        try:
            return datetime.strptime(text, fmt).strftime("%Y-%m-%d")
        except ValueError:
            continue
    return text


def _norm_title(title: str | None) -> str:
    """Normalize assignment title for cross-checking Canvas tasks against graded HAC items."""
    t = (title or "").lower().replace("*", "")
    return "".join(ch for ch in t if ch.isalnum() or ch.isspace()).strip()


@router.get("")
def get_tasks_overview(scholaraim_session: str | None = Cookie(default=None)) -> dict:
    """Return upcoming tasks checklist, 7-day agenda, and This Week feed."""
    user = _require_user(scholaraim_session)
    uid = user["id"]

    with db_session() as conn:
        classes = [dict(r) for r in conn.execute("SELECT * FROM classes WHERE user_id = ? AND LOWER(name) NOT LIKE '%advisory%'", (uid,)).fetchall()]
        assignments = [dict(r) for r in conn.execute("SELECT * FROM assignments WHERE user_id = ? ORDER BY due_date ASC, id DESC", (uid,)).fetchall()]

    class_lookup = {c["id"]: c for c in classes}
    today_str = datetime.now().strftime("%Y-%m-%d")

    # Build lookup of graded HAC assignments to cross-check Canvas/ungraded items
    graded_hac_titles: set[str] = set()
    for a in assignments:
        if a.get("source") == "hac" and a.get("score") is not None:
            nt = _norm_title(a.get("title"))
            if nt:
                graded_hac_titles.add(nt)

    # Normalize dates, cross-check HAC grades, and flag overdue items accurately
    for a in assignments:
        a["class_name"] = class_lookup.get(a["class_id"], {}).get("name", "General")
        iso_due = _norm_date_iso(a.get("due_date"))
        a["due_date_iso"] = iso_due

        has_hac_grade = a.get("score") is not None
        if not has_hac_grade and a.get("source") != "hac":
            nt = _norm_title(a.get("title"))
            if nt and any(nt == ht or nt in ht or ht in nt for ht in graded_hac_titles if len(ht) >= 5):
                has_hac_grade = True

        if has_hac_grade:
            a["completed"] = 1
            a["is_missing"] = 0
            a["is_overdue"] = False
        elif bool(a.get("is_missing")):
            # Explicitly marked Late (L) or Missing (M/MSG) in HAC
            a["completed"] = 0
            a["is_overdue"] = True
        elif iso_due and iso_due < today_str:
            # Past due date with no 'L'/'M' in HAC -> assume completed, do not show as late
            a["completed"] = 1
            a["is_overdue"] = False
        else:
            a["is_overdue"] = False

    # 7-Day Mon-Sun Agenda
    today = datetime.now()
    monday = today - timedelta(days=today.weekday())
    agenda_days = []
    days_labels = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

    for i in range(7):
        day_date = monday + timedelta(days=i)
        day_str = day_date.strftime("%Y-%m-%d")
        day_formatted = day_date.strftime("%b %d")

        day_tasks = [a for a in assignments if a["due_date_iso"] == day_str]
        agenda_days.append({
            "day_name": days_labels[i],
            "date_str": day_str,
            "display": f"{days_labels[i]} {day_formatted}",
            "is_today": day_str == today_str,
            "tasks": day_tasks,
        })

    # This Week feed: strictly Monday–Friday of the current week (resets weekly)
    this_week_start = monday.strftime("%Y-%m-%d")
    this_week_end = (monday + timedelta(days=4)).strftime("%Y-%m-%d")
    this_week_feed = [
        a for a in assignments
        if a["due_date_iso"] and this_week_start <= a["due_date_iso"] <= this_week_end
    ]

    return {
        "upcoming_tasks": [a for a in assignments if not a["completed"]],
        "completed_tasks": [a for a in assignments if a["completed"]],
        "all_tasks": assignments,
        "agenda": agenda_days,
        "this_week": this_week_feed,
        "classes": classes,
        "canvas_connected": bool(user["canvas_connected"]),
        "last_synced_at": user["last_synced_at"],
    }


@router.post("")
def create_custom_task(payload: TaskCreate, scholaraim_session: str | None = Cookie(default=None)) -> dict:
    """Create a manual homework task or study item."""
    user = _require_user(scholaraim_session)
    title = payload.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="Task title is required.")

    with db_session() as conn:
        cur = conn.execute(
            """
            INSERT INTO assignments (
                user_id, class_id, title, category, due_date, completed, source, total_points, posted_at
            ) VALUES (?, ?, ?, ?, ?, 0, 'manual', ?, 'Today')
            """,
            (user["id"], payload.class_id, title, payload.category, payload.due_date, payload.total_points),
        )
        task_id = cur.lastrowid
    return {"id": task_id, "title": title}


@router.patch("/{task_id}/toggle")
def toggle_task_completion(task_id: int, payload: TaskStatusUpdate, scholaraim_session: str | None = Cookie(default=None)) -> dict:
    user = _require_user(scholaraim_session)
    with db_session() as conn:
        row = conn.execute("SELECT id FROM assignments WHERE id = ? AND user_id = ?", (task_id, user["id"])).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Task not found.")
        conn.execute("UPDATE assignments SET completed = ? WHERE id = ?", (1 if payload.completed else 0, task_id))
    return {"ok": True, "completed": payload.completed}


@router.post("/canvas/sync")
def sync_canvas_assignments(scholaraim_session: str | None = Cookie(default=None)) -> dict:
    """Sync live upcoming assignments from Canvas LMS API (or generate demo canvas tasks in Demo mode)."""
    user = _require_user(scholaraim_session)
    uid = user["id"]

    if user["is_demo"] or not user["canvas_token"]:
        # Simulated demo sync of 2 new Canvas assignments
        now_str = datetime.now().strftime("%Y-%m-%d")
        due_tomorrow = (datetime.now() + timedelta(days=1)).strftime("%Y-%m-%d")
        with db_session() as conn:
            conn.execute(
                """
                INSERT INTO assignments (user_id, title, category, due_date, completed, source, total_points, posted_at)
                VALUES (?, 'Canvas Quiz 4: Biomolecules Review', 'Progress', ?, 0, 'canvas', 100, 'Synced from Canvas')
                """,
                (uid, due_tomorrow),
            )
        return {"synced": 1, "message": "Demo Canvas sync complete (added upcoming Canvas quiz)."}

    # Real Canvas LMS sync
    canvas_url = user["canvas_url"].rstrip("/")
    token = user["canvas_token"]
    synced_count = 0

    try:
        resp = httpx.get(
            f"{canvas_url}/api/v1/users/self/upcoming_events",
            headers={"Authorization": f"Bearer {token}"},
            timeout=10.0,
        )
        if resp.is_success:
            events = resp.json()
            with db_session() as conn:
                for ev in events:
                    title = ev.get("title") or "Canvas Assignment"
                    due_at = (ev.get("start_at") or "")[:10]
                    # Avoid duplicates
                    exists = conn.execute("SELECT id FROM assignments WHERE user_id = ? AND title = ?", (uid, title)).fetchone()
                    if not exists:
                        conn.execute(
                            """
                            INSERT INTO assignments (user_id, title, category, due_date, completed, source, total_points, posted_at)
                            VALUES (?, ?, 'Assessments', ?, 0, 'canvas', 100, 'Synced from Canvas')
                            """,
                            (uid, title, due_at),
                        )
                        synced_count += 1
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Canvas sync failed: {exc}")

    return {"synced": synced_count, "message": f"Synced {synced_count} assignments from Canvas."}
