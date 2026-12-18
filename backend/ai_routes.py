"""Phase 5 API routes: AI Homework Helper (Step-by-step guidance, hints, check my work, pick homework)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Cookie, File, Form, HTTPException, UploadFile
from pydantic import BaseModel

from .ai_service import DEFAULT_AI_MODEL, generate_practice_quiz, tutor_problem_step
from .ap_client import (
    fetch_ap_frq,
    fetch_ap_mcqs,
    fetch_ap_stimulus_set,
    grade_ap_frq_attempt,
    resolve_ap_subject,
    search_ap_ced_sources,
    submit_ap_mcq_attempt,
)
from .config import GOOGLE_DRIVE_CLIENT_ID
from .database import db_session
from .main import _require_user
from .sources_ingest import (
    MAX_SOURCE_CHARS,
    extract_uploaded_file,
    extract_url_source,
    identify_thread_topic,
    import_google_drive_file,
    list_google_drive_files,
)

router = APIRouter(prefix="/api/ai", tags=["ai-homework-helper"])


class StudyThreadCreate(BaseModel):
    title: str
    assignment_id: int | None = None


class StudyThreadUpdate(BaseModel):
    title: str


class TutorChatRequest(BaseModel):
    message: str
    thread_id: int | None = None
    assignment_id: int | None = None
    assignment_context: str = ""
    action_type: str = "ask"  # ask | hint | check | solve
    image_base64: str | None = None
    image_mime: str = "image/png"


class PracticeQuizRequest(BaseModel):
    course_name: str
    topic: str = ""
    difficulty: str = "Standard"
    question_count: int = 5
    model: str = DEFAULT_AI_MODEL
    mode: str = "mcq"  # mcq | set | frq


class QuizSubmitRequest(BaseModel):
    question_id: str
    selected_label: str


class FRQGradeProxyRequest(BaseModel):
    question_id: str | None = None
    frq: dict[str, Any] | None = None
    student_answers: dict[str, str]


class TutorSourceCreate(BaseModel):
    title: str
    content: str
    source_type: str = "notes"  # notes | pdf | docx | slides | youtube | web | gdrive | video | audio | file
    thread_id: int | None = None
    assignment_id: int | None = None
    source_url: str = ""


class UrlSourceCreate(BaseModel):
    url: str
    title: str | None = None
    thread_id: int | None = None


class DriveListRequest(BaseModel):
    access_token: str
    query: str = ""


class DriveImportRequest(BaseModel):
    access_token: str
    file_id: str
    thread_id: int | None = None


def _get_student_classes(conn: Any, user_id: int) -> list[dict[str, Any]]:
    return [
        dict(r)
        for r in conn.execute(
            "SELECT id, name, tier FROM classes WHERE user_id = ? AND is_included = 1 AND LOWER(name) NOT LIKE '%advisory%' ORDER BY name",
            (user_id,),
        ).fetchall()
    ]


@router.get("/threads")
def list_study_threads(scholaraim_session: str | None = Cookie(default=None)) -> dict:
    user = _require_user(scholaraim_session)
    with db_session() as conn:
        rows = [
            dict(r)
            for r in conn.execute(
                "SELECT id, title, detected_subject, detected_unit, ap_slug, assignment_id, created_at FROM study_threads WHERE user_id = ? ORDER BY id DESC",
                (user["id"],),
            ).fetchall()
        ]
    return {"threads": rows}


@router.post("/threads")
def create_study_thread(payload: StudyThreadCreate, scholaraim_session: str | None = Cookie(default=None)) -> dict:
    """Create a named study thread and automatically identify its subject, unit/topic, and AP bank slug."""
    user = _require_user(scholaraim_session)
    title = payload.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="Please enter a name for your study thread.")
    with db_session() as conn:
        student_classes = _get_student_classes(conn, user["id"])
        ident = identify_thread_topic(title, student_classes)
        cur = conn.execute(
            """
            INSERT INTO study_threads (user_id, title, detected_subject, detected_unit, ap_slug, assignment_id)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                user["id"],
                title[:120],
                ident["detected_subject"],
                ident["detected_unit"],
                ident["ap_slug"],
                payload.assignment_id,
            ),
        )
        row = dict(
            conn.execute(
                "SELECT id, title, detected_subject, detected_unit, ap_slug, assignment_id, created_at FROM study_threads WHERE id = ?",
                (cur.lastrowid,),
            ).fetchone()
        )
    return {"thread": row}


@router.patch("/threads/{thread_id}")
def rename_study_thread(
    thread_id: int,
    payload: StudyThreadUpdate,
    scholaraim_session: str | None = Cookie(default=None),
) -> dict:
    user = _require_user(scholaraim_session)
    title = payload.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="Thread name cannot be empty.")
    with db_session() as conn:
        existing = conn.execute(
            "SELECT id FROM study_threads WHERE id = ? AND user_id = ?",
            (thread_id, user["id"]),
        ).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Study thread not found.")
        student_classes = _get_student_classes(conn, user["id"])
        ident = identify_thread_topic(title, student_classes)
        conn.execute(
            """
            UPDATE study_threads
            SET title = ?, detected_subject = ?, detected_unit = ?, ap_slug = ?
            WHERE id = ? AND user_id = ?
            """,
            (title[:120], ident["detected_subject"], ident["detected_unit"], ident["ap_slug"], thread_id, user["id"]),
        )
        row = dict(
            conn.execute(
                "SELECT id, title, detected_subject, detected_unit, ap_slug, assignment_id, created_at FROM study_threads WHERE id = ?",
                (thread_id,),
            ).fetchone()
        )
    return {"thread": row}


@router.delete("/threads/{thread_id}")
def delete_study_thread(thread_id: int, scholaraim_session: str | None = Cookie(default=None)) -> dict:
    user = _require_user(scholaraim_session)
    with db_session() as conn:
        conn.execute("DELETE FROM tutor_messages WHERE user_id = ? AND thread_id = ?", (user["id"], thread_id))
        conn.execute("DELETE FROM tutor_sources WHERE user_id = ? AND thread_id = ?", (user["id"], thread_id))
        conn.execute("DELETE FROM study_threads WHERE id = ? AND user_id = ?", (thread_id, user["id"]))
    return {"ok": True}


@router.get("/history")
def get_tutor_history(
    thread_id: int | None = None,
    assignment_id: int | None = None,
    scholaraim_session: str | None = Cookie(default=None),
) -> dict:
    user = _require_user(scholaraim_session)
    uid = user["id"]
    with db_session() as conn:
        threads = [
            dict(r)
            for r in conn.execute(
                "SELECT id, title, detected_subject, detected_unit, ap_slug, assignment_id, created_at FROM study_threads WHERE user_id = ? ORDER BY id DESC",
                (uid,),
            ).fetchall()
        ]
        active_thread: dict[str, Any] | None = None
        if thread_id is not None:
            active_thread = next((t for t in threads if int(t["id"]) == int(thread_id)), None)
        elif threads and assignment_id is None:
            active_thread = threads[0]

        if active_thread is not None:
            tid = int(active_thread["id"])
            messages = [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM tutor_messages WHERE user_id = ? AND thread_id = ? ORDER BY id ASC",
                    (uid, tid),
                ).fetchall()
            ]
            sources = [
                dict(r)
                for r in conn.execute(
                    "SELECT id, thread_id, assignment_id, title, source_type, source_url, mime_type, content, created_at FROM tutor_sources WHERE user_id = ? AND thread_id = ? ORDER BY id DESC",
                    (uid, tid),
                ).fetchall()
            ]
        elif assignment_id is not None:
            messages = [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM tutor_messages WHERE user_id = ? AND assignment_id = ? ORDER BY id ASC",
                    (uid, assignment_id),
                ).fetchall()
            ]
            sources = [
                dict(r)
                for r in conn.execute(
                    "SELECT id, thread_id, assignment_id, title, source_type, source_url, mime_type, content, created_at FROM tutor_sources WHERE user_id = ? AND assignment_id = ? ORDER BY id DESC",
                    (uid, assignment_id),
                ).fetchall()
            ]
        else:
            messages = []
            sources = []

        assignments = [
            dict(r)
            for r in conn.execute(
                "SELECT id, class_id, title, category, due_date, score FROM assignments WHERE user_id = ? ORDER BY id DESC",
                (uid,),
            ).fetchall()
        ]
        classes = _get_student_classes(conn, uid)

    # Preview matching verified Supabase AP sources for the active thread
    supabase_sources_preview: list[dict[str, str]] = []
    if active_thread and active_thread.get("ap_slug"):
        try:
            ap_hits = search_ap_ced_sources(
                active_thread["ap_slug"],
                query=active_thread.get("detected_unit") or active_thread.get("title") or "",
                limit=4,
            )
            supabase_sources_preview = [
                {"title": str(s.get("title") or active_thread["detected_subject"]), "source_type": "supabase_ap"}
                for s in ap_hits
            ]
        except Exception:
            supabase_sources_preview = []

    return {
        "threads": threads,
        "active_thread": active_thread,
        "messages": messages,
        "sources": sources,
        "supabase_sources": supabase_sources_preview,
        "assignments": assignments,
        "classes": classes,
        "google_drive_client_id": GOOGLE_DRIVE_CLIENT_ID,
    }


@router.post("/sources")
def add_tutor_source(payload: TutorSourceCreate, scholaraim_session: str | None = Cookie(default=None)) -> dict:
    """Attach pasted teacher notes, study guide text, or rubric to a study thread."""
    user = _require_user(scholaraim_session)
    title = payload.title.strip() or "Teacher Notes"
    content = payload.content.strip()
    if not content:
        raise HTTPException(status_code=400, detail="Please paste or upload some study notes content.")
    content = content[:MAX_SOURCE_CHARS]
    with db_session() as conn:
        cur = conn.execute(
            """
            INSERT INTO tutor_sources (user_id, thread_id, assignment_id, title, source_type, source_url, mime_type, content)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                user["id"],
                payload.thread_id,
                payload.assignment_id,
                title[:120],
                payload.source_type or "notes",
                (payload.source_url or "")[:500],
                "text/plain",
                content,
            ),
        )
        row = dict(
            conn.execute(
                "SELECT id, thread_id, assignment_id, title, source_type, source_url, mime_type, content, created_at FROM tutor_sources WHERE id = ?",
                (cur.lastrowid,),
            ).fetchone()
        )
    return {"source": row}


@router.post("/sources/upload")
async def upload_tutor_source_file(
    file: UploadFile = File(...),
    thread_id: int | None = Form(default=None),
    title: str | None = Form(default=None),
    scholaraim_session: str | None = Cookie(default=None),
) -> dict:
    """NotebookLM-style file upload: PDF, DOCX, PPTX, TXT, MD, CSV, HTML, MP4/MP3/WAV."""
    user = _require_user(scholaraim_session)
    raw_bytes = await file.read()
    try:
        parsed = extract_uploaded_file(file.filename or "Uploaded File", raw_bytes, file.content_type or "")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Could not parse uploaded file: {exc}")

    final_title = (title or "").strip() or parsed["title"]
    with db_session() as conn:
        cur = conn.execute(
            """
            INSERT INTO tutor_sources (user_id, thread_id, title, source_type, source_url, mime_type, content)
            VALUES (?, ?, ?, ?, '', ?, ?)
            """,
            (
                user["id"],
                thread_id,
                final_title[:120],
                parsed["source_type"],
                parsed.get("mime_type", ""),
                parsed["content"][:MAX_SOURCE_CHARS],
            ),
        )
        row = dict(
            conn.execute(
                "SELECT id, thread_id, assignment_id, title, source_type, source_url, mime_type, content, created_at FROM tutor_sources WHERE id = ?",
                (cur.lastrowid,),
            ).fetchone()
        )
    return {"source": row}


@router.post("/sources/url")
def add_tutor_source_url(payload: UrlSourceCreate, scholaraim_session: str | None = Cookie(default=None)) -> dict:
    """NotebookLM-style YouTube video or website link source importer."""
    user = _require_user(scholaraim_session)
    try:
        parsed = extract_url_source(payload.url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Could not load URL source: {exc}")

    final_title = (payload.title or "").strip() or parsed["title"]
    with db_session() as conn:
        cur = conn.execute(
            """
            INSERT INTO tutor_sources (user_id, thread_id, title, source_type, source_url, mime_type, content)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                user["id"],
                payload.thread_id,
                final_title[:120],
                parsed["source_type"],
                parsed.get("source_url", payload.url)[:500],
                parsed.get("mime_type", ""),
                parsed["content"][:MAX_SOURCE_CHARS],
            ),
        )
        row = dict(
            conn.execute(
                "SELECT id, thread_id, assignment_id, title, source_type, source_url, mime_type, content, created_at FROM tutor_sources WHERE id = ?",
                (cur.lastrowid,),
            ).fetchone()
        )
    return {"source": row}


@router.post("/gdrive/files")
def browse_google_drive_files(payload: DriveListRequest, scholaraim_session: str | None = Cookie(default=None)) -> dict:
    """List the user's Google Drive Docs, Slides, Sheets, and PDFs using their Drive OAuth token."""
    _require_user(scholaraim_session)
    try:
        files = list_google_drive_files(payload.access_token, query=payload.query)
    except PermissionError as exc:
        raise HTTPException(status_code=401, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"files": files}


@router.post("/sources/gdrive")
def import_tutor_source_gdrive(payload: DriveImportRequest, scholaraim_session: str | None = Cookie(default=None)) -> dict:
    """Import a chosen file directly from the user's Google Drive into the active study thread."""
    user = _require_user(scholaraim_session)
    try:
        parsed = import_google_drive_file(payload.access_token, payload.file_id)
    except PermissionError as exc:
        raise HTTPException(status_code=401, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Google Drive import failed: {exc}")

    with db_session() as conn:
        cur = conn.execute(
            """
            INSERT INTO tutor_sources (user_id, thread_id, title, source_type, source_url, mime_type, content)
            VALUES (?, ?, ?, 'gdrive', ?, ?, ?)
            """,
            (
                user["id"],
                payload.thread_id,
                parsed["title"][:120],
                parsed.get("source_url", "")[:500],
                parsed.get("mime_type", ""),
                parsed["content"][:MAX_SOURCE_CHARS],
            ),
        )
        row = dict(
            conn.execute(
                "SELECT id, thread_id, assignment_id, title, source_type, source_url, mime_type, content, created_at FROM tutor_sources WHERE id = ?",
                (cur.lastrowid,),
            ).fetchone()
        )
    return {"source": row}


@router.delete("/sources/{source_id}")
def delete_tutor_source(source_id: int, scholaraim_session: str | None = Cookie(default=None)) -> dict:
    user = _require_user(scholaraim_session)
    with db_session() as conn:
        conn.execute("DELETE FROM tutor_sources WHERE id = ? AND user_id = ?", (source_id, user["id"]))
    return {"ok": True}


@router.post("/chat")
def chat_with_tutor(payload: TutorChatRequest, scholaraim_session: str | None = Cookie(default=None)) -> dict:
    user = _require_user(scholaraim_session)
    msg = payload.message.strip()
    if not msg and not payload.image_base64:
        raise HTTPException(status_code=400, detail="Please enter a question or attach a photo.")
    if not msg:
        msg = "Please check my work in this photo step-by-step."

    tid = payload.thread_id
    aid = payload.assignment_id
    with db_session() as conn:
        student_classes = _get_student_classes(conn, user["id"])
        thread_info: dict[str, Any] | None = None
        if tid is not None:
            trow = conn.execute(
                "SELECT id, title, detected_subject, detected_unit, ap_slug, assignment_id FROM study_threads WHERE id = ? AND user_id = ?",
                (tid, user["id"]),
            ).fetchone()
            if trow:
                thread_info = dict(trow)
                if aid is None and thread_info.get("assignment_id") is not None:
                    aid = int(thread_info["assignment_id"])
        elif aid is None:
            # Auto-create a named thread from the user's first message if none selected yet
            auto_title = msg[:64].strip() or "New Study Thread"
            ident = identify_thread_topic(auto_title, student_classes)
            cur = conn.execute(
                "INSERT INTO study_threads (user_id, title, detected_subject, detected_unit, ap_slug) VALUES (?, ?, ?, ?, ?)",
                (user["id"], auto_title, ident["detected_subject"], ident["detected_unit"], ident["ap_slug"]),
            )
            tid = cur.lastrowid
            thread_info = {
                "id": tid,
                "title": auto_title,
                **ident,
                "assignment_id": None,
            }

        if tid is not None:
            hist_rows = conn.execute(
                "SELECT role, content, interaction_id FROM tutor_messages WHERE user_id = ? AND thread_id = ? ORDER BY id ASC",
                (user["id"], tid),
            ).fetchall()
            src_rows = conn.execute(
                "SELECT id, title, source_type, source_url, content FROM tutor_sources WHERE user_id = ? AND thread_id = ? ORDER BY id DESC",
                (user["id"], tid),
            ).fetchall()
        elif aid is not None:
            hist_rows = conn.execute(
                "SELECT role, content, interaction_id FROM tutor_messages WHERE user_id = ? AND assignment_id = ? ORDER BY id ASC",
                (user["id"], aid),
            ).fetchall()
            src_rows = conn.execute(
                "SELECT id, title, source_type, source_url, content FROM tutor_sources WHERE user_id = ? AND assignment_id = ? ORDER BY id DESC",
                (user["id"], aid),
            ).fetchall()
        else:
            hist_rows = []
            src_rows = []

        selected_assignment = None
        if aid is not None:
            sel_row = conn.execute(
                "SELECT id, class_id, title, category, due_date FROM assignments WHERE id = ? AND user_id = ?",
                (aid, user["id"]),
            ).fetchone()
            selected_assignment = dict(sel_row) if sel_row else None

        student_assignments = [
            dict(r)
            for r in conn.execute(
                "SELECT id, class_id, title, category, due_date FROM assignments WHERE user_id = ? AND COALESCE(source, '') != 'whatif' ORDER BY id DESC LIMIT 40",
                (user["id"],),
            ).fetchall()
        ]
        student_attendance = [
            dict(r)
            for r in conn.execute(
                "SELECT event_date, day_label, category, details FROM attendance_events WHERE user_id = ? ORDER BY event_date DESC",
                (user["id"],),
            ).fetchall()
        ]
        history = [dict(r) for r in hist_rows]
        user_sources = [dict(r) for r in src_rows]

        # Retrieve verified AP CED / rubric / study sources from Supabase APQuestionBank via ap-question-api
        supabase_sources: list[dict[str, Any]] = []
        ap_slug = (thread_info or {}).get("ap_slug") or ""
        ap_name = (thread_info or {}).get("detected_subject") or ""
        if not ap_slug:
            ctx_text = f"{(thread_info or {}).get('title', '')} {payload.assignment_context} {msg}"
            ap_match = resolve_ap_subject(ctx_text)
            if not ap_match:
                for cl in student_classes:
                    if cl.get("name") and cl["name"].lower() in ctx_text.lower():
                        ap_match = resolve_ap_subject(cl["name"])
                        if ap_match:
                            break
            if ap_match:
                ap_slug, ap_name = ap_match
                # Upgrade the thread's auto-detected subject/slug if it was generic
                if tid is not None and thread_info and not thread_info.get("ap_slug"):
                    conn.execute(
                        "UPDATE study_threads SET detected_subject = ?, ap_slug = ? WHERE id = ? AND user_id = ?",
                        (ap_name, ap_slug, tid, user["id"]),
                    )
                    thread_info["detected_subject"] = ap_name
                    thread_info["ap_slug"] = ap_slug

        if ap_slug:
            search_q = f"{(thread_info or {}).get('detected_unit', '')} {msg}".strip()
            ap_sources = search_ap_ced_sources(ap_slug, query=search_q, limit=5)
            for s in ap_sources:
                supabase_sources.append(
                    {
                        "title": str(s.get("title") or ap_name or ap_slug),
                        "source_type": "supabase_ap",
                        "content": str(s.get("content") or "")[:4000],
                    }
                )

        prev_id = next((r["interaction_id"] for r in reversed(history) if r["role"] == "assistant" and r["interaction_id"]), None)

        saved_msg = f"📷 [Photo attached] {msg}" if payload.image_base64 else msg
        conn.execute(
            "INSERT INTO tutor_messages (user_id, thread_id, assignment_id, role, content) VALUES (?, ?, ?, 'user', ?)",
            (user["id"], tid, aid, saved_msg),
        )

    res = tutor_problem_step(
        student_message=msg,
        assignment_context=payload.assignment_context or (thread_info or {}).get("title") or "",
        action_type=payload.action_type,
        history=history,
        previous_interaction_id=prev_id,
        image_base64=payload.image_base64,
        image_mime=payload.image_mime,
        sources=user_sources,
        supabase_sources=supabase_sources,
        thread_info=thread_info,
        student_classes=student_classes,
        student_assignments=student_assignments,
        selected_assignment=selected_assignment,
        student_attendance=student_attendance,
    )
    reply = res["reply"]
    new_id = res.get("interaction_id", "")

    with db_session() as conn:
        conn.execute(
            "INSERT INTO tutor_messages (user_id, thread_id, assignment_id, interaction_id, role, content) VALUES (?, ?, ?, ?, 'assistant', ?)",
            (user["id"], tid, aid, new_id, reply),
        )

    return {
        "reply": reply,
        "thread_id": tid,
        "thread": thread_info,
        "action": res["action"],
        "interaction_id": new_id,
        "live": bool(res.get("live", False)),
        "grounding_mode": res.get("grounding_mode", "strict_sources_only"),
        "sources_used": res.get("sources_used", 0),
        "detected_subject": res.get("detected_subject"),
        "detected_unit": res.get("detected_unit"),
    }


@router.get("/recommendations")
def get_ap_weakness_recommendations(scholaraim_session: str | None = Cookie(default=None)) -> dict:
    """P1: Auto-recommend targeted AP practice sets/FRQs from live HAC/Canvas score dips & upcoming exams."""
    user = _require_user(scholaraim_session)
    uid = user["id"]
    with db_session() as conn:
        classes = [
            dict(r)
            for r in conn.execute(
                "SELECT id, name, tier, percent, q1, q2, q3, q4 FROM classes WHERE user_id = ? AND is_included = 1 AND LOWER(name) NOT LIKE '%advisory%'",
                (uid,),
            ).fetchall()
        ]
        assignments = [
            dict(r)
            for r in conn.execute(
                "SELECT id, class_id, title, category, score, total_points, due_date, completed, is_missing, source FROM assignments WHERE user_id = ? AND COALESCE(source, '') != 'whatif' ORDER BY id DESC",
                (uid,),
            ).fetchall()
        ]

    by_class: dict[int, list[dict]] = {}
    for a in assignments:
        if a.get("class_id") is not None:
            by_class.setdefault(int(a["class_id"]), []).append(a)

    recs: list[dict[str, Any]] = []
    for cl in classes:
        ap_match = resolve_ap_subject(cl.get("name") or "")
        if not ap_match:
            continue
        slug, ap_name = ap_match
        c_items = by_class.get(int(cl["id"]), [])

        # Check assessment / test average dips or low recent scores
        low_item = None
        upcoming_exam = None
        for a in c_items:
            title = (a.get("title") or "").rstrip("*").strip()
            low_t = title.lower()
            cat = (a.get("category") or "").lower()
            score = a.get("score")
            pts = float(a.get("total_points") or 100.0) or 100.0
            pct = (float(score) / pts * 100.0) if (score is not None and pts > 0) else None
            if (not a.get("completed")) and any(w in low_t or w in cat for w in ("test", "exam", "quiz", "unit", "frq", "assessment")):
                if upcoming_exam is None:
                    upcoming_exam = (title, a.get("due_date") or "")
            if pct is not None and pct < 90.0:
                if low_item is None or pct < low_item[1]:
                    low_item = (title, round(pct, 1))

        if upcoming_exam:
            recs.append(
                {
                    "course_name": cl["name"],
                    "ap_slug": slug,
                    "ap_name": ap_name,
                    "topic": upcoming_exam[0],
                    "reason": f"Upcoming exam/assessment ({upcoming_exam[1] or 'soon'})",
                    "recommended_mode": "set",
                    "priority": "high",
                }
            )
        if low_item:
            recs.append(
                {
                    "course_name": cl["name"],
                    "ap_slug": slug,
                    "ap_name": ap_name,
                    "topic": low_item[0],
                    "reason": f"Score dip on '{low_item[0]}' ({low_item[1]}%)",
                    "recommended_mode": "frq" if any(k in low_item[0].lower() for k in ("frq", "essay", "lab", "response")) else "mcq",
                    "priority": "high" if low_item[1] < 85.0 else "medium",
                }
            )
        elif cl.get("percent") is not None and float(cl["percent"]) < 93.0:
            recs.append(
                {
                    "course_name": cl["name"],
                    "ap_slug": slug,
                    "ap_name": ap_name,
                    "topic": "Cumulative AP Unit Review",
                    "reason": f"Current average {float(cl['percent']):.1f}% — boost assessment mastery",
                    "recommended_mode": "mcq",
                    "priority": "medium",
                }
            )

    return {"recommendations": recs[:6]}


@router.post("/quiz")
def create_practice_quiz(payload: PracticeQuizRequest, scholaraim_session: str | None = Cookie(default=None)) -> dict:
    """Generate an interactive practice quiz, routing AP courses to ap-question-api (299 CED sources + bank)."""
    _require_user(scholaraim_session)
    course = payload.course_name.strip()
    topic = payload.topic.strip()
    difficulty = payload.difficulty.strip() or "Standard"
    mode = (payload.mode or "mcq").strip().lower()

    ap_match = resolve_ap_subject(course, topic)
    if ap_match:
        slug, _ = ap_match
        if mode == "frq":
            ap_res = fetch_ap_frq(slug, topic=topic, difficulty=difficulty)
        elif mode == "set":
            ap_res = fetch_ap_stimulus_set(slug, topic=topic, set_size=min(5, max(2, payload.question_count)), difficulty=difficulty)
        else:
            ap_res = fetch_ap_mcqs(slug, topic=topic, count=payload.question_count, difficulty=difficulty, use_bank=True)
        if ap_res:
            return ap_res

    res = generate_practice_quiz(
        course_name=course,
        topic=topic,
        difficulty=difficulty,
        question_count=payload.question_count,
        model=payload.model,
    )
    res["mode"] = "mcq"
    res["source"] = "gemini_direct"
    return res


@router.post("/quiz/submit")
def submit_practice_quiz_answer(payload: QuizSubmitRequest, scholaraim_session: str | None = Cookie(default=None)) -> dict:
    """Submit a student MCQ answer to ap-question-api so student_attempts builds persistent mastery history."""
    user = _require_user(scholaraim_session)
    res = submit_ap_mcq_attempt(
        question_id=payload.question_id.strip(),
        selected_label=payload.selected_label.strip(),
        student_id=str(user.get("username") or user["id"]),
    )
    if res is None:
        return {"recorded": False}
    return {"recorded": True, **res}


@router.post("/frq/grade")
def grade_practice_frq(payload: FRQGradeProxyRequest, scholaraim_session: str | None = Cookie(default=None)) -> dict:
    """Grade an AP FRQ answer against the verified AP rubric via ap-question-api /v1/frq/grade."""
    user = _require_user(scholaraim_session)
    res = grade_ap_frq_attempt(
        question_id=payload.question_id,
        frq_item=payload.frq,
        student_answers=payload.student_answers,
        student_id=str(user.get("username") or user["id"]),
    )
    if res is None:
        raise HTTPException(status_code=502, detail="Could not reach AP FRQ rubric grader right now.")
    return res


@router.delete("/history")
def clear_tutor_history(
    thread_id: int | None = None,
    assignment_id: int | None = None,
    scholaraim_session: str | None = Cookie(default=None),
) -> dict:
    user = _require_user(scholaraim_session)
    with db_session() as conn:
        if thread_id is not None:
            conn.execute("DELETE FROM tutor_messages WHERE user_id = ? AND thread_id = ?", (user["id"], thread_id))
        elif assignment_id is not None:
            conn.execute("DELETE FROM tutor_messages WHERE user_id = ? AND assignment_id = ?", (user["id"], assignment_id))
        else:
            conn.execute("DELETE FROM tutor_messages WHERE user_id = ? AND thread_id IS NULL AND assignment_id IS NULL", (user["id"],))
    return {"ok": True}
