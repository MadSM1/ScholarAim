"""Phase 2 API routes: Dashboard, Grades, Inline Assignment Edits, GPA Calculator, Trends & School Records."""

from __future__ import annotations

import json
from datetime import date, datetime, timedelta
from typing import Any

from fastapi import APIRouter, Cookie, HTTPException
from pydantic import BaseModel

from .config import DEFAULT_SETTINGS, TIER_MAX_POINTS, letter_from_percent
from .database import db_session
from .gpa_client import (
    _clamp_grade,
    _round_half_up_int,
    compute_course_semester_averages,
    compute_exact_quarter_gpa,
    compute_transcript_final,
    solve_target_gpa_exact,
)
from .hac_sync import compute_gpa_summary
from .main import _require_user

router = APIRouter(prefix="/api", tags=["grades-and-records"])


# ---------- Request Schemas ----------

class AssignmentScoreUpdate(BaseModel):
    score: float | None = None
    total_points: float | None = None
    title: str | None = None
    category: str | None = None


class AssignmentCreate(BaseModel):
    title: str
    category: str = "Progress"
    score: float
    total_points: float = 100.0


class ClassGpaEdit(BaseModel):
    q1: float | None = None
    q2: float | None = None
    q3: float | None = None
    q4: float | None = None
    tier: str | None = None
    is_included: bool | None = None


class TranscriptGpaEdit(BaseModel):
    sem1: float | None = None
    sem2: float | None = None
    final_grade: float | None = None
    tier: str | None = None
    is_included: bool | None = None


class CustomCourseCreate(BaseModel):
    name: str
    tier: str = "Adv"
    credits: float = 1.0
    grade: float = 95.0


class ScenarioCreate(BaseModel):
    name: str
    overrides: dict[str, Any]


class TargetGpaSolveRequest(BaseModel):
    target_gpa: float
    planned_credits: float
    scale_mode: str = "weighted"  # weighted (6.0) | unweighted (4.0)
    expected_future_gpa: float | None = None
    current_gpa: float | None = None
    current_gpa_credits: float | None = None


class AttendanceLogCreate(BaseModel):
    event_date: str
    category: str = "Absence"  # Absence | Tardy | Early Dismissal | School Activity
    periods: str = "all"
    details: str = ""


# ---------- Helpers ----------

def _recalculate_class_average(conn, class_id: int, quarter: str = "q2") -> dict:
    """Recompute a class's numeric percent and letter grade from its graded assignments."""
    rows = conn.execute(
        "SELECT score, total_points, category FROM assignments WHERE class_id = ? AND score IS NOT NULL",
        (class_id,),
    ).fetchall()

    if not rows:
        cls = dict(conn.execute("SELECT * FROM classes WHERE id = ?", (class_id,)).fetchone())
        return cls

    # Simple weighted average: Assessments 60%, Progress 40% if both exist, else mean percentage
    assess = [r["score"] / (r["total_points"] or 100.0) * 100.0 for r in rows if r["category"] == "Assessments"]
    prog = [r["score"] / (r["total_points"] or 100.0) * 100.0 for r in rows if r["category"] != "Assessments"]

    if assess and prog:
        avg = (sum(assess) / len(assess)) * 0.6 + (sum(prog) / len(prog)) * 0.4
    else:
        all_pcts = assess + prog
        avg = sum(all_pcts) / len(all_pcts)

    avg = round(avg, 2)
    letter = letter_from_percent(avg)
    q_col = quarter if quarter in ("q1", "q2", "q3", "q4") else "q2"
    conn.execute(
        f"UPDATE classes SET percent = ?, letter_grade = ?, {q_col} = ? WHERE id = ?",
        (avg, letter, avg, class_id),
    )
    return dict(conn.execute("SELECT * FROM classes WHERE id = ?", (class_id,)).fetchone())


def _gpa_points_for_grade(pct: float | None, tier: str) -> tuple[float | None, float | None]:
    if pct is None or tier not in TIER_MAX_POINTS:
        return None, None
    rounded = int(pct + 0.5)
    uw = 4.0 if rounded >= 90 else 3.0 if rounded >= 80 else 2.0 if rounded >= 70 else 0.0
    w = 0.0 if rounded < 70 else round(TIER_MAX_POINTS[tier] - (100.0 - float(rounded)) * 0.1, 3)
    return uw, w


def _parse_short_date(raw: str | None) -> date | None:
    """Parse MM/DD/YYYY or YYYY-MM-DD date strings into a date object."""
    if not raw:
        return None
    text = raw.strip().split(" ")[0]
    for fmt in ("%m/%d/%Y", "%m/%d/%y", "%Y-%m-%d"):
        try:
            return datetime.strptime(text, fmt).date()
        except ValueError:
            continue
    return None


def _period_sort_key(cls: dict) -> tuple[int, int, str, str]:
    """Sort classes numerically by period (1, 2, 3, 4...) then non-numeric (ADV, EXT)."""
    p = str(cls.get("period") or "").strip()
    digits = ""
    for ch in p:
        if ch.isdigit():
            digits += ch
        else:
            break
    if digits:
        return (0, int(digits), p, cls.get("name") or "")
    return (1, 999, p, cls.get("name") or "")


def _filter_non_advisory_classes(classes: list[dict]) -> list[dict]:
    """Filter out non-graded Advisory classes."""
    return [
        c for c in classes
        if "advisory" not in (c.get("name") or "").lower()
        and "advisory" not in (c.get("course_code") or "").lower()
    ]


def _adjust_frisco_summary(
    frisco_summary: dict[str, Any] | None,
    user: dict[str, Any],
    classes: list[dict[str, Any]],
    transcript: list[dict[str, Any]],
) -> dict[str, Any] | None:
    """Ensure grade classification reflects the student's actual grade level and lettering counts only HS (9–12) semesters."""
    if not frisco_summary:
        return frisco_summary
    fs = dict(frisco_summary)

    # 1. Use the student's actual enrolled grade level (middle-school HS credits shouldn't mislabel a 9th grader as Sophomore)
    grade_map = {
        9: "Freshman (9th)",
        10: "Sophomore (10th)",
        11: "Junior (11th)",
        12: "Senior (12th)",
    }
    try:
        gl = int(user.get("grade_level") or 0)
    except (TypeError, ValueError):
        gl = 0
    if gl in grade_map:
        fs["gradeLevelClassification"] = grade_map[gl]

    # 2. Count only high school (grades 9-12) semesters toward FISD's 5-semester Academic Lettering requirement
    hs_terms: set[str] = set()
    for t in transcript:
        if not t.get("is_included", 1) or t.get("is_ea"):
            continue
        raw_gl = str(t.get("grade_level") or "").strip().lstrip("0")
        try:
            t_gl = int(raw_gl) if raw_gl else 0
        except ValueError:
            t_gl = 0
        if t_gl < 9:
            continue
        yr = (t.get("school_year") or "HS").strip()
        if t.get("sem1") is not None:
            hs_terms.add(f"{yr}-S1")
        if t.get("sem2") is not None:
            hs_terms.add(f"{yr}-S2")
        if t.get("sem1") is None and t.get("sem2") is None and t.get("final_grade") is not None:
            hs_terms.add(f"{yr}-F")

    has_cur_s1 = any(c.get("is_included", 1) and (c.get("q1") is not None or c.get("q2") is not None) for c in classes)
    has_cur_s2 = any(c.get("is_included", 1) and (c.get("q3") is not None or c.get("q4") is not None) for c in classes)
    if has_cur_s1:
        hs_terms.add("CURRENT-S1")
    if has_cur_s2:
        hs_terms.add("CURRENT-S2")

    lettering = dict(fs.get("academicLettering") or {})
    if lettering:
        min_sems = int(lettering.get("minSemestersRequired") or 5)
        hs_count = len(hs_terms)
        gpa_met = bool(lettering.get("weightedGpaMet"))
        min_gpa = str(lettering.get("minWeightedGpaRequired") or "4.50")
        lettering["semestersCompleted"] = hs_count
        lettering["eligible"] = gpa_met and hs_count >= min_sems
        if lettering["eligible"]:
            lettering["statusText"] = f"Academic Lettering Eligible ({hs_count} HS semesters · ≥ {min_gpa})"
        elif gpa_met:
            lettering["statusText"] = f"GPA met (≥ {min_gpa}) · {hs_count} of {min_sems} HS semesters"
        else:
            lettering["statusText"] = f"Need ≥ {min_gpa} GPA · {hs_count} of {min_sems} HS semesters"
        fs["academicLettering"] = lettering

    return fs


# ---------- Dashboard ----------

@router.get("/dashboard")
def get_dashboard(scholaraim_session: str | None = Cookie(default=None)) -> dict:
    user = _require_user(scholaraim_session)
    settings = {**DEFAULT_SETTINGS, **(user.get("settings") or {})}
    uid = user["id"]

    with db_session() as conn:
        classes = _filter_non_advisory_classes([dict(r) for r in conn.execute("SELECT * FROM classes WHERE user_id = ? ORDER BY name", (uid,)).fetchall()])
        transcript = [dict(r) for r in conn.execute("SELECT * FROM transcript_courses WHERE user_id = ?", (uid,)).fetchall()]
        assignments = [dict(r) for r in conn.execute("SELECT * FROM assignments WHERE user_id = ? AND COALESCE(source, '') != 'whatif'", (uid,)).fetchall()]

    gpa = compute_gpa_summary(classes, transcript, count_ea=bool(settings.get("count_ea_courses")))
    frisco_summary = _adjust_frisco_summary(gpa.get("frisco_summary"), user, classes, transcript)

    class_lookup = {c["id"]: c for c in classes}
    assign_counts: dict[int, int] = {}
    for a in assignments:
        if a["class_id"]:
            assign_counts[a["class_id"]] = assign_counts.get(a["class_id"], 0) + 1

    today = datetime.now().date()
    week_ago = today - timedelta(days=7)
    recent_candidates: list[tuple[date, int, dict]] = []
    for a in assignments:
        if a["score"] is None:
            continue
        item_date = _parse_short_date(a.get("posted_at")) or _parse_short_date(a.get("due_date"))
        if item_date is None:
            continue
        if week_ago <= item_date <= today:
            recent_candidates.append((item_date, a["id"], a))

    recent_candidates.sort(key=lambda x: (x[0], x[1]), reverse=True)
    recently_posted = [
        {
            "id": a["id"],
            "title": a["title"],
            "class_name": class_lookup.get(a["class_id"], {}).get("name", "Class"),
            "score": a["score"],
            "total_points": a["total_points"],
            "posted_at": a.get("posted_at") or a.get("due_date") or "",
        }
        for _, _, a in recent_candidates[:8]
    ]

    missing_work = [
        {
            "id": a["id"],
            "title": a["title"],
            "class_name": class_lookup.get(a["class_id"], {}).get("name", "Class"),
            "due_date": a["due_date"],
        }
        for a in assignments
        if a["is_missing"] and not a["completed"]
    ]

    upcoming_work = [
        {
            "id": a["id"],
            "title": a["title"],
            "class_name": class_lookup.get(a["class_id"], {}).get("name", "Class"),
            "due_date": a["due_date"],
        }
        for a in assignments
        if not a["completed"]
    ]

    for c in classes:
        c["assignment_count"] = assign_counts.get(c["id"], 0)

    return {
        "weighted_gpa": gpa["weighted"],
        "unweighted_gpa": gpa["unweighted"],
        "weighted_gpa_5dp": gpa.get("weighted_5dp"),
        "unweighted_gpa_3dp": gpa.get("unweighted_3dp"),
        "frisco_summary": frisco_summary,
        "gpa_engine": gpa.get("engine"),
        "official_gpa": user.get("official_gpa"),
        "class_rank": user.get("class_rank") or "N/A",
        "recently_posted": recently_posted,
        "missing_work": missing_work,
        "upcoming_work": upcoming_work,
        "classes": classes,
        "last_synced_at": user["last_synced_at"],
    }


# ---------- Grades & Inline Assignment Editing ----------

@router.get("/grades")
def get_grades(quarter: str = "q2", scholaraim_session: str | None = Cookie(default=None)) -> dict:
    user = _require_user(scholaraim_session)
    uid = user["id"]
    q = quarter.lower() if quarter.lower() in ("q1", "q2", "q3", "q4") else "q2"

    with db_session() as conn:
        classes = _filter_non_advisory_classes([dict(r) for r in conn.execute("SELECT * FROM classes WHERE user_id = ? ORDER BY name", (uid,)).fetchall()])
        assignments = [dict(r) for r in conn.execute("SELECT * FROM assignments WHERE user_id = ? AND COALESCE(source, '') != 'whatif' ORDER BY id DESC", (uid,)).fetchall()]

    by_class: dict[int, list[dict]] = {}
    for a in assignments:
        if a["class_id"]:
            by_class.setdefault(a["class_id"], []).append(a)

    for c in classes:
        q_val = c.get(q)
        c["active_percent"] = q_val
        c["active_letter"] = letter_from_percent(q_val)
        c_items = by_class.get(c["id"], [])
        c["assignments"] = c_items
        c["assignment_count"] = len(c_items)

        assess = [a["score"] / (a["total_points"] or 100.0) * 100.0 for a in c_items if a["score"] is not None and a["category"] == "Assessments"]
        prog = [a["score"] / (a["total_points"] or 100.0) * 100.0 for a in c_items if a["score"] is not None and a["category"] != "Assessments"]
        c["assessments_avg"] = round(sum(assess) / len(assess), 1) if assess else None
        c["progress_avg"] = round(sum(prog) / len(prog), 1) if prog else None

    q_gpa = compute_exact_quarter_gpa(classes, quarter=q)

    return {
        "quarter": q,
        "quarter_weighted_gpa": q_gpa["weighted"],
        "quarter_unweighted_gpa": round(q_gpa["unweighted"], 2),
        "quarter_weighted_5dp": q_gpa.get("weighted_5dp"),
        "quarter_unweighted_3dp": q_gpa.get("unweighted_3dp"),
        "gpa_engine": q_gpa.get("engine"),
        "classes": classes,
        "last_synced_at": user["last_synced_at"],
    }


@router.patch("/grades/assignments/{assignment_id}")
def update_assignment_score(
    assignment_id: int,
    payload: AssignmentScoreUpdate,
    scholaraim_session: str | None = Cookie(default=None),
) -> dict:
    """Deprecated: What-If score edits are now temporary (browser-only) and never saved to the database."""
    _require_user(scholaraim_session)
    raise HTTPException(
        status_code=410,
        detail="What-If score edits are now temporary. Please refresh the page to load the latest version.",
    )


@router.post("/grades/classes/{class_id}/assignments")
def add_whatif_assignment(
    class_id: int,
    payload: AssignmentCreate,
    scholaraim_session: str | None = Cookie(default=None),
) -> dict:
    """Deprecated: What-If grades are now temporary (browser-only) and never saved to the database."""
    _require_user(scholaraim_session)
    raise HTTPException(
        status_code=410,
        detail="What-If grades are now temporary. Please refresh the page (Cmd+Shift+R) to load the latest version.",
    )
    user = _require_user(scholaraim_session)
    with db_session() as conn:
        cls = conn.execute("SELECT id FROM classes WHERE id = ? AND user_id = ?", (class_id, user["id"])).fetchone()
        if not cls:
            raise HTTPException(status_code=404, detail="Class not found.")
        cur = conn.execute(
            """
            INSERT INTO assignments (
                user_id, class_id, title, category, score, total_points, completed, source, posted_at
            ) VALUES (?, ?, ?, ?, ?, ?, 1, 'whatif', 'What-If')
            """,
            (user["id"], class_id, payload.title.strip() or "What-If Assignment", payload.category, payload.score, payload.total_points),
        )
        updated_class = _recalculate_class_average(conn, class_id)
    return {"id": cur.lastrowid, "class": updated_class}


@router.delete("/grades/assignments/{assignment_id}")
def delete_whatif_assignment(
    assignment_id: int,
    scholaraim_session: str | None = Cookie(default=None),
) -> dict:
    """Remove a what-if assignment and recalculate its class average."""
    user = _require_user(scholaraim_session)
    with db_session() as conn:
        row = conn.execute(
            "SELECT * FROM assignments WHERE id = ? AND user_id = ?",
            (assignment_id, user["id"]),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Assignment not found.")
        item = dict(row)
        if item.get("source") != "whatif":
            raise HTTPException(status_code=400, detail="Only What-If assignments can be deleted.")
        conn.execute("DELETE FROM assignments WHERE id = ?", (assignment_id,))
        updated_class = _recalculate_class_average(conn, item["class_id"]) if item["class_id"] else None
    return {"ok": True, "class": updated_class}


# ---------- Interactive GPA Calculator ----------

@router.get("/gpa")
def get_gpa_calculator(scholaraim_session: str | None = Cookie(default=None)) -> dict:
    user = _require_user(scholaraim_session)
    settings = {**DEFAULT_SETTINGS, **(user.get("settings") or {})}
    count_ea = bool(settings.get("count_ea_courses"))
    uid = user["id"]

    with db_session() as conn:
        classes = _filter_non_advisory_classes([dict(r) for r in conn.execute("SELECT * FROM classes WHERE user_id = ? ORDER BY name", (uid,)).fetchall()])
        transcript = [dict(r) for r in conn.execute("SELECT * FROM transcript_courses WHERE user_id = ? ORDER BY school_year DESC, name", (uid,)).fetchall()]
        scenarios = [dict(r) for r in conn.execute("SELECT id, name, overrides_json, created_at FROM gpa_scenarios WHERE user_id = ? ORDER BY id DESC", (uid,)).fetchall()]

    for c in classes:
        c.update(compute_course_semester_averages(c))
    for t in transcript:
        t["computed_final"] = compute_transcript_final(t)

    cum = compute_gpa_summary(classes, transcript, count_ea=count_ea)
    sem = compute_gpa_summary(classes, [], count_ea=count_ea)
    frisco_summary = _adjust_frisco_summary(cum.get("frisco_summary"), user, classes, transcript)

    return {
        "cumulative_weighted": cum["weighted"],
        "cumulative_unweighted": cum["unweighted"],
        "cumulative_weighted_5dp": cum.get("weighted_5dp"),
        "cumulative_unweighted_3dp": cum.get("unweighted_3dp"),
        "cumulative_credits": cum["credits"],
        "semester_weighted": sem["weighted"],
        "semester_unweighted": sem["unweighted"],
        "semester_weighted_5dp": sem.get("weighted_5dp"),
        "semester_unweighted_3dp": sem.get("unweighted_3dp"),
        "semester_credits": sem["credits"],
        "grade_level": user.get("grade_level"),
        "frisco_summary": frisco_summary,
        "terms": cum.get("terms") or [],
        "audit": cum.get("audit") or [],
        "gpa_engine": cum.get("engine"),
        "count_ea_courses": count_ea,
        "classes": classes,
        "transcript": transcript,
        "scenarios": scenarios,
    }


@router.post("/gpa/target")
def solve_gpa_target(
    payload: TargetGpaSolveRequest,
    scholaraim_session: str | None = Cookie(default=None),
) -> dict:
    """Solve exact required future Frisco ISD GPA via GradePoint `/api/v1/gpa/target`."""
    user = _require_user(scholaraim_session)
    settings = {**DEFAULT_SETTINGS, **(user.get("settings") or {})}
    count_ea = bool(settings.get("count_ea_courses"))
    uid = user["id"]

    is_unweighted = payload.scale_mode.strip().lower() == "unweighted"
    scale_max = 4.0 if is_unweighted else 6.0

    cur_gpa = payload.current_gpa
    cur_credits = payload.current_gpa_credits
    if cur_gpa is None or cur_credits is None:
        with db_session() as conn:
            classes = _filter_non_advisory_classes([dict(r) for r in conn.execute("SELECT * FROM classes WHERE user_id = ? ORDER BY name", (uid,)).fetchall()])
            transcript = [dict(r) for r in conn.execute("SELECT * FROM transcript_courses WHERE user_id = ?", (uid,)).fetchall()]
        cum = compute_gpa_summary(classes, transcript, count_ea=count_ea)
        if cur_gpa is None:
            cur_gpa = float(cum["unweighted_3dp"] if is_unweighted and cum.get("unweighted_3dp") else cum["weighted_5dp"] if cum.get("weighted_5dp") else (cum["unweighted"] if is_unweighted else cum["weighted"]))
        if cur_credits is None:
            cur_credits = cum["credits"]

    return solve_target_gpa_exact(
        current_gpa=cur_gpa,
        current_gpa_credits=cur_credits,
        target_gpa=payload.target_gpa,
        planned_credits=payload.planned_credits,
        scale_max=scale_max,
        expected_future_gpa=payload.expected_future_gpa,
        precision=5,
    )


@router.patch("/gpa/classes/{class_id}")
def edit_gpa_class(
    class_id: int,
    payload: ClassGpaEdit,
    scholaraim_session: str | None = Cookie(default=None),
) -> dict:
    user = _require_user(scholaraim_session)
    with db_session() as conn:
        row = conn.execute("SELECT * FROM classes WHERE id = ? AND user_id = ?", (class_id, user["id"])).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Class not found.")
        c = dict(row)
        fields = payload.model_fields_set

        def _norm_q(field_name: str, val: float | None, existing: Any) -> float | None:
            if field_name not in fields:
                return existing
            clamped = _clamp_grade(val)
            return float(_round_half_up_int(clamped)) if clamped is not None else None

        q1 = _norm_q("q1", payload.q1, c["q1"])
        q2 = _norm_q("q2", payload.q2, c["q2"])
        q3 = _norm_q("q3", payload.q3, c["q3"])
        q4 = _norm_q("q4", payload.q4, c["q4"])
        tier = payload.tier if ("tier" in fields and payload.tier in ("AP", "Adv", "Reg", "Not Counted")) else c["tier"]
        inc = int(payload.is_included) if ("is_included" in fields and payload.is_included is not None) else c["is_included"]

        # Keep percent synced to the latest populated quarter (preserves live quarter view)
        latest_q = next((v for v in (q4, q3, q2, q1) if v is not None), None)
        pct = latest_q if any(k in fields for k in ("q1", "q2", "q3", "q4")) else c["percent"]
        conn.execute(
            """
            UPDATE classes SET q1 = ?, q2 = ?, q3 = ?, q4 = ?, tier = ?, is_included = ?, percent = ?, letter_grade = ?
            WHERE id = ?
            """,
            (q1, q2, q3, q4, tier, inc, pct, letter_from_percent(pct), class_id),
        )
    return {"ok": True}


@router.patch("/gpa/transcript/{row_id}")
def edit_gpa_transcript(
    row_id: int,
    payload: TranscriptGpaEdit,
    scholaraim_session: str | None = Cookie(default=None),
) -> dict:
    user = _require_user(scholaraim_session)
    with db_session() as conn:
        row = conn.execute("SELECT * FROM transcript_courses WHERE id = ? AND user_id = ?", (row_id, user["id"])).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Transcript course not found.")
        t = dict(row)
        fields = payload.model_fields_set

        def _norm_sem(field_name: str, val: float | None, existing: Any) -> float | None:
            if field_name not in fields:
                return existing
            clamped = _clamp_grade(val)
            return float(_round_half_up_int(clamped)) if clamped is not None else None

        s1 = _norm_sem("sem1", payload.sem1, t["sem1"])
        s2 = _norm_sem("sem2", payload.sem2, t["sem2"])
        if "final_grade" in fields:
            clamped_fin = _clamp_grade(payload.final_grade)
            fin = float(_round_half_up_int(clamped_fin)) if clamped_fin is not None else None
        elif "sem1" in fields or "sem2" in fields:
            computed = compute_transcript_final({"sem1": s1, "sem2": s2, "final_grade": None})
            fin = float(computed) if computed is not None else None
        else:
            fin = t["final_grade"]
        tier = payload.tier if ("tier" in fields and payload.tier in ("AP", "Adv", "Reg", "Not Counted")) else t["tier"]
        inc = int(payload.is_included) if ("is_included" in fields and payload.is_included is not None) else t["is_included"]
        conn.execute(
            "UPDATE transcript_courses SET sem1 = ?, sem2 = ?, final_grade = ?, tier = ?, is_included = ? WHERE id = ?",
            (s1, s2, fin, tier, inc, row_id),
        )
    return {"ok": True}


@router.post("/gpa/courses")
def add_custom_course(
    payload: CustomCourseCreate,
    scholaraim_session: str | None = Cookie(default=None),
) -> dict:
    """Add a summer or custom course to the GPA calculator."""
    user = _require_user(scholaraim_session)
    tier = payload.tier if payload.tier in ("AP", "Adv", "Reg") else "Reg"
    with db_session() as conn:
        cur = conn.execute(
            """
            INSERT INTO classes (
                user_id, course_code, name, period, day_type, semester,
                tier, credits, q1, q2, percent, letter_grade, is_included
            ) VALUES (?, 'CUSTOM', ?, 'EXT', 'A', 'SUM', ?, ?, ?, ?, ?, ?, 1)
            """,
            (
                user["id"],
                payload.name.strip() or "Custom Course",
                tier,
                payload.credits,
                payload.grade,
                payload.grade,
                payload.grade,
                letter_from_percent(payload.grade),
            ),
        )
    return {"id": cur.lastrowid}


@router.post("/gpa/scenarios")
def save_gpa_scenario(
    payload: ScenarioCreate,
    scholaraim_session: str | None = Cookie(default=None),
) -> dict:
    user = _require_user(scholaraim_session)
    with db_session() as conn:
        cur = conn.execute(
            "INSERT INTO gpa_scenarios (user_id, name, overrides_json) VALUES (?, ?, ?)",
            (user["id"], payload.name.strip() or "What-If Scenario", json.dumps(payload.overrides)),
        )
    return {"id": cur.lastrowid}


# ---------- Trends & School Records ----------

@router.get("/trends")
def get_trends(scholaraim_session: str | None = Cookie(default=None)) -> dict:
    user = _require_user(scholaraim_session)
    uid = user["id"]
    with db_session() as conn:
        classes = _filter_non_advisory_classes([dict(r) for r in conn.execute("SELECT * FROM classes WHERE user_id = ? ORDER BY name", (uid,)).fetchall()])
        assignments = [dict(r) for r in conn.execute("SELECT * FROM assignments WHERE user_id = ? AND COALESCE(source, '') != 'whatif'", (uid,)).fetchall()]

    by_class: dict[int, list[dict]] = {}
    for a in assignments:
        if a["class_id"] and a["score"] is not None:
            by_class.setdefault(a["class_id"], []).append(a)

    q1_vals = [c["q1"] for c in classes if c["q1"] is not None]
    q2_vals = [c["q2"] for c in classes if c["q2"] is not None]
    q1_avg = round(sum(q1_vals) / len(q1_vals), 1) if q1_vals else 0.0
    q2_avg = round(sum(q2_vals) / len(q2_vals), 1) if q2_vals else 0.0

    deltas = []
    class_cards = []
    for c in classes:
        q1, q2 = c["q1"], c["q2"]
        delta = round(q2 - q1, 1) if (q1 is not None and q2 is not None) else 0.0
        if q1 is not None and q2 is not None:
            deltas.append((delta, c["name"]))
        items = by_class.get(c["id"], [])
        tests = [a["score"] for a in items if a["category"] == "Assessments"]
        prac = [a["score"] for a in items if a["category"] != "Assessments"]
        class_cards.append({
            "name": c["name"],
            "q1": q1,
            "q2": q2,
            "q3": c["q3"],
            "q4": c["q4"],
            "delta": delta,
            "tests_avg": round(sum(tests) / len(tests), 1) if tests else None,
            "practice_avg": round(sum(prac) / len(prac), 1) if prac else None,
        })

    most_improved = max(deltas, key=lambda x: x[0]) if deltas else (0.0, "—")
    biggest_drop = min(deltas, key=lambda x: x[0]) if deltas else (0.0, "—")
    sem = compute_gpa_summary(classes, [])

    return {
        "semester_gpa": sem["weighted"],
        "q1_avg": q1_avg,
        "q2_avg": q2_avg,
        "avg_delta": round(q2_avg - q1_avg, 1),
        "most_improved": {"name": most_improved[1], "delta": most_improved[0]},
        "biggest_drop": {"name": biggest_drop[1], "delta": biggest_drop[0]},
        "classes": class_cards,
    }


@router.get("/records")
def get_school_records(scholaraim_session: str | None = Cookie(default=None)) -> dict:
    """Return Schedule (A/B Day), Teachers, Interim Progress, Transcript, and Attendance."""
    user = _require_user(scholaraim_session)
    uid = user["id"]
    with db_session() as conn:
        classes = [dict(r) for r in conn.execute("SELECT * FROM classes WHERE user_id = ? ORDER BY period, name", (uid,)).fetchall()]
        interim = [dict(r) for r in conn.execute("SELECT * FROM interim_progress WHERE user_id = ? ORDER BY report_date DESC, period", (uid,)).fetchall()]
        transcript = [dict(r) for r in conn.execute("SELECT * FROM transcript_courses WHERE user_id = ? ORDER BY school_year DESC, name", (uid,)).fetchall()]
        attendance = [dict(r) for r in conn.execute("SELECT * FROM attendance_events WHERE user_id = ? ORDER BY event_date DESC", (uid,)).fetchall()]

    # Build deduplicated Teacher directory from classes
    teacher_map: dict[str, dict] = {}
    for c in classes:
        tname = (c.get("teacher_name") or "").strip()
        if not tname:
            continue
        entry = teacher_map.setdefault(
            tname,
            {
                "name": tname,
                "email": c.get("teacher_email") or "",
                "courses": [],
            },
        )
        entry["courses"].append(f"{c['name']} · Period {c['period']} · {c['day_type']} Day · Room {c['room']}")

    classes.sort(key=_period_sort_key)

    # Compute accurate attendance rate & Texas 90% rule status using exact Frisco ISD instructional calendar
    today = datetime.now().date()
    school_year_start = date(today.year if today.month >= 8 else today.year - 1, 8, 12)
    sem_start = date(today.year, 1, 6) if today.month <= 6 else school_year_start

    # Exact Frisco ISD School Closed dates from official HAC calendar (Fall 2026)
    fisd_closed = {
        date(school_year_start.year, 9, 7),   # Labor Day
        date(school_year_start.year, 9, 8),   # Staff Development / School Closed
        date(school_year_start.year, 10, 9),  # Fall Break
        date(school_year_start.year, 10, 12), # Fall Break
        date(school_year_start.year, 10, 13), # Fall Break
        date(school_year_start.year, 11, 23), # Thanksgiving Break
        date(school_year_start.year, 11, 24),
        date(school_year_start.year, 11, 25),
        date(school_year_start.year, 11, 26),
        date(school_year_start.year, 11, 27),
        *[date(school_year_start.year, 12, d) for d in range(21, 32)],  # Winter Break
    }

    def _count_school_days(start_d: date, end_d: date) -> int:
        if end_d < start_d:
            return 1
        days = 0
        cur = start_d
        while cur <= end_d:
            if cur.weekday() < 5 and cur not in fisd_closed:
                days += 1
            cur += timedelta(days=1)
        return max(1, days)

    school_days_elapsed = _count_school_days(school_year_start, today)
    excused_dates: set[str] = set()
    unexcused_dates: set[str] = set()
    sem_absence_dates: set[str] = set()
    tardies = 0
    early_dismissals = 0
    school_activities = 0

    for a in attendance:
        cat = (a.get("category") or "").strip().lower()
        ed = (a.get("event_date") or "").strip()
        parsed_d = _parse_short_date(ed)
        if "activity" in cat or "field" in cat or "school" in cat or "present" in cat:
            school_activities += 1
        elif "tardy" in cat or "late" in cat or "bus" in cat:
            tardies += 1
        elif "early" in cat or "leaving" in cat or "dismiss" in cat:
            early_dismissals += 1
        elif "unexcused" in cat or "unresolved" in cat or "truant" in cat:
            unexcused_dates.add(ed)
            if parsed_d is None or parsed_d >= sem_start:
                sem_absence_dates.add(ed)
        elif "excused" in cat:
            excused_dates.add(ed)
            if parsed_d is None or parsed_d >= sem_start:
                sem_absence_dates.add(ed)
        else:
            unexcused_dates.add(ed)
            if parsed_d is None or parsed_d >= sem_start:
                sem_absence_dates.add(ed)

    all_absence_dates = excused_dates | unexcused_dates
    absences_count = len(all_absence_dates)
    sem_absences = len(sem_absence_dates)
    present_days = max(0, school_days_elapsed - absences_count)
    attendance_rate = round((present_days / school_days_elapsed) * 100.0, 1)
    texas_max_absences_sem = 8

    return {
        "a_day": [c for c in classes if (c.get("day_type") or "A").strip().upper() in ("A", "AB")],
        "b_day": [c for c in classes if (c.get("day_type") or "").strip().upper() in ("B", "AB")],
        "teachers": list(teacher_map.values()),
        "interim": interim,
        "transcript": transcript,
        "attendance": attendance,
        "school_closed_dates": sorted(d.strftime("%Y-%m-%d") for d in fisd_closed),
        "attendance_summary": {
            "school_days_elapsed": school_days_elapsed,
            "present_days": present_days,
            "absences": absences_count,
            "excused_absences": len(excused_dates),
            "unexcused_absences": len(unexcused_dates),
            "sem_absences": sem_absences,
            "tardies": tardies,
            "early_dismissals": early_dismissals,
            "school_activities": school_activities,
            "attendance_rate": attendance_rate,
            "texas_max_absences_sem": texas_max_absences_sem,
            "texas_on_track": sem_absences <= texas_max_absences_sem,
            "is_demo": bool(user.get("is_demo")),
            "last_synced_at": user.get("last_synced_at") or "",
        },
    }


@router.post("/records/attendance")
def add_manual_attendance_event(
    payload: AttendanceLogCreate,
    scholaraim_session: str | None = Cookie(default=None),
) -> dict:
    """Allow a student to manually log an attendance note (preserved across HAC syncs)."""
    user = _require_user(scholaraim_session)
    ed = payload.event_date.strip()
    try:
        dt = datetime.strptime(ed, "%Y-%m-%d")
    except ValueError:
        raise HTTPException(status_code=400, detail="Date must be YYYY-MM-DD.")
    cat = payload.category.strip() or "Absence"
    periods = payload.periods.strip() or "all"
    color = "red" if cat == "Absence" else ("indigo" if cat == "School Activity" else "amber")
    clean_det = payload.details.strip() or f"{cat} ({'All Periods' if periods == 'all' else 'Period ' + periods})"
    full_det = f"{clean_det} [periods:{periods},color:{color},source:manual]"

    with db_session() as conn:
        cur = conn.execute(
            """
            INSERT INTO attendance_events (user_id, event_date, day_label, details, category)
            VALUES (?, ?, ?, ?, ?)
            """,
            (user["id"], ed, dt.strftime("%a"), full_det, cat),
        )
    return {"id": cur.lastrowid}


@router.delete("/records/attendance/{event_id}")
def delete_attendance_event(
    event_id: int,
    scholaraim_session: str | None = Cookie(default=None),
) -> dict:
    user = _require_user(scholaraim_session)
    with db_session() as conn:
        conn.execute("DELETE FROM attendance_events WHERE id = ? AND user_id = ?", (event_id, user["id"]))
    return {"ok": True}
