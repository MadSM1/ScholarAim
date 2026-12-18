"""Phase 4 API routes: College Planner, 4-Year Matrix, Course Requests, Extracurriculars & Gemini AI Tips."""

from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Cookie, HTTPException
from pydantic import BaseModel

from .ai_service import (
    _is_false_missing_language_tip,
    _is_world_lang_course,
    analyze_world_language_credits,
    generate_college_fit_tips,
    search_colleges_with_google,
)
from .database import db_session
from .fisd_catalog import lookup_course, search_catalog
from .hac_sync import compute_gpa_summary
from .main import _require_user

router = APIRouter(prefix="/api/college", tags=["college-planner"])


class CollegePlanUpdate(BaseModel):
    target_college: str | None = None
    endorsement: str | None = None


class CourseRequestAdd(BaseModel):
    subject_area: str
    course_name: str
    course_code: str = ""
    tier: str = "AP"
    grade_level: int = 11
    credits: float = 1.0


class ActivityAdd(BaseModel):
    name: str
    role: str = ""
    category: str = "Club"
    hours_per_week: float = 3.0
    days: list[str] = ["M", "W"]
    color: str = "indigo"


class WeeklyScheduleAdd(BaseModel):
    day_of_week: str = "Monday"
    title: str
    time_str: str = "4:00 PM"
    category: str = "Commitment"


# ---------- Endpoints ----------

@router.get("")
def get_college_planner(scholaraim_session: str | None = Cookie(default=None)) -> dict:
    user = _require_user(scholaraim_session)
    uid = user["id"]

    with db_session() as conn:
        plan_row = conn.execute("SELECT * FROM college_plans WHERE user_id = ?", (uid,)).fetchone()
        if not plan_row:
            cur = conn.execute("INSERT INTO college_plans (user_id) VALUES (?)", (uid,))
            plan_id = cur.lastrowid
            plan = {"id": plan_id, "user_id": uid, "target_college": "UT Austin", "endorsement": "STEM & Multidisciplinary"}
        else:
            plan = dict(plan_row)
            plan_id = plan["id"]

        courses = [dict(r) for r in conn.execute("SELECT * FROM college_courses WHERE plan_id = ? ORDER BY grade_level ASC, subject_area ASC", (plan_id,)).fetchall()]
        for c in courses:
            if c.get("subject_area") == "Electives":
                is_wl, _ = _is_world_lang_course(c.get("course_code"), c.get("course_name"), c.get("subject_area"))
                if is_wl:
                    c["subject_area"] = "World Languages"
                    conn.execute("UPDATE college_courses SET subject_area = 'World Languages' WHERE id = ?", (c["id"],))
        transcript = [dict(r) for r in conn.execute("SELECT * FROM transcript_courses WHERE user_id = ?", (uid,)).fetchall()]
        active_classes = [dict(r) for r in conn.execute("SELECT * FROM classes WHERE user_id = ? AND LOWER(name) NOT LIKE '%advisory%'", (uid,)).fetchall()]
        activities = [dict(r) for r in conn.execute("SELECT * FROM activities WHERE plan_id = ?", (plan_id,)).fetchall()]
        weekly_schedule = [dict(r) for r in conn.execute("SELECT * FROM weekly_schedule WHERE plan_id = ? ORDER BY id ASC", (plan_id,)).fetchall()]
        tip_row = conn.execute("SELECT * FROM college_tips WHERE plan_id = ? ORDER BY id DESC LIMIT 1", (plan_id,)).fetchone()

    for a in activities:
        try:
            a["days"] = json.loads(a["days_json"])
        except Exception:
            a["days"] = ["M", "W"]

    # Subject areas matrix breakdown for Grades 8, 9, 10, 11, 12
    subject_areas = ["Mathematics", "Science", "Language Arts", "Social Studies", "World Languages", "Technology", "Fine Arts", "Electives"]
    matrix = {}
    for subj in subject_areas:
        matrix[subj] = {
            "8": [c for c in courses if c["subject_area"] == subj and c["grade_level"] == 8],
            "9": [c for c in courses if c["subject_area"] == subj and c["grade_level"] == 9],
            "10": [c for c in courses if c["subject_area"] == subj and c["grade_level"] == 10],
            "11": [c for c in courses if c["subject_area"] == subj and c["grade_level"] == 11],
            "12": [c for c in courses if c["subject_area"] == subj and c["grade_level"] == 12],
        }

    # Calculate summary stats accurately from official transcript + current grade + next-year requests
    cur_grade = int(user.get("grade_level") or 9)
    next_grade = min(12, cur_grade + 1)

    def _is_transcript_earned(t: dict) -> bool:
        cr = float(t.get("credits") or 0.0)
        if cr <= 0:
            return False
        grades = [g for g in (t.get("final_grade"), t.get("sem1"), t.get("sem2")) if g is not None]
        # Pass/Fail or CBE courses on transcript have no numeric grade (or passing >= 70) with awarded credit > 0
        if not grades:
            return True
        return any(float(g) >= 70.0 for g in grades)

    def _norm_course_key(code: str | None, name: str | None) -> str:
        raw = (code or name or "").split("-")[0].strip().upper()
        return "".join(ch for ch in raw if ch.isalnum())

    earned_from_transcript = 0.0
    transcript_keys: set[str] = set()
    for t in transcript:
        if _is_transcript_earned(t):
            earned_from_transcript += float(t.get("credits") or 0.0)
            k_code = _norm_course_key(t.get("course_code"), None)
            k_name = _norm_course_key(None, t.get("name"))
            if k_code:
                transcript_keys.add(k_code)
            if k_name:
                transcript_keys.add(k_name)

    if transcript:
        # Include any manually added completed courses not already counted on the official transcript
        manual_completed = 0.0
        for c in courses:
            if c.get("status") != "completed" or c.get("source") == "hac":
                continue
            kc = _norm_course_key(c.get("course_code"), None)
            kn = _norm_course_key(None, c.get("course_name"))
            if (kc and kc in transcript_keys) or (kn and kn in transcript_keys):
                continue
            manual_completed += float(c.get("credits") or 0.0)
        credits_earned = earned_from_transcript + manual_completed
    else:
        credits_earned = sum(float(c.get("credits") or 0.0) for c in courses if c.get("status") == "completed")

    in_prog_courses = [c for c in courses if c.get("status") == "in_progress" and c.get("grade_level") == cur_grade]
    if not in_prog_courses:
        in_prog_courses = [c for c in courses if c.get("status") == "in_progress"]
    if in_prog_courses:
        credits_in_progress = sum(float(c.get("credits") or 0.0) for c in in_prog_courses)
    else:
        credits_in_progress = sum(float(c.get("credits") or 0.0) for c in active_classes)

    next_year_credits = sum(
        float(c.get("credits") or 0.0)
        for c in courses
        if c.get("status") in ("requested", "planned") and c.get("grade_level") == next_grade
    )
    endorsement_text = (plan.get("endorsement") or "").lower()
    credits_needed = 22.0 if "foundation only" in endorsement_text else 26.0

    ap_count = sum(1 for c in courses if c.get("tier") == "AP")
    adv_count = sum(1 for c in courses if c.get("tier") == "Adv")

    tips_data = {"do": [], "skip": []}
    wl_info = analyze_world_language_credits(courses, active_classes)
    if tip_row:
        try:
            raw_do = json.loads(tip_row["do_tips_json"])
            raw_skip = json.loads(tip_row["skip_tips_json"])
            if wl_info["has_advanced_lang"]:
                raw_do = [t for t in raw_do if not _is_false_missing_language_tip(t)]
                raw_skip = [t for t in raw_skip if not _is_false_missing_language_tip(t)]
            tips_data = {"do": raw_do, "skip": raw_skip}
        except Exception:
            pass

    return {
        "plan": plan,
        "courses": courses,
        "matrix": matrix,
        "activities": activities,
        "weekly_schedule": weekly_schedule,
        "tips": tips_data,
        "stats": {
            "credits_earned": round(credits_earned, 2),
            "credits_in_progress": round(credits_in_progress, 2),
            "projected_credits": round(credits_earned + credits_in_progress, 2),
            "credits_needed": credits_needed,
            "current_grade": cur_grade,
            "next_grade": next_grade,
            "next_year_credits": round(next_year_credits, 2),
            "rigor_summary": f"{ap_count} AP · {adv_count} Adv",
        }
    }


@router.patch("/plan")
def update_college_plan(payload: CollegePlanUpdate, scholaraim_session: str | None = Cookie(default=None)) -> dict:
    user = _require_user(scholaraim_session)
    with db_session() as conn:
        plan = conn.execute("SELECT id FROM college_plans WHERE user_id = ?", (user["id"],)).fetchone()
        if not plan:
            raise HTTPException(status_code=404, detail="Plan not found.")
        plan_id = plan["id"]
        if payload.target_college is not None:
            conn.execute("UPDATE college_plans SET target_college = ? WHERE id = ?", (payload.target_college.strip(), plan_id))
        if payload.endorsement is not None:
            conn.execute("UPDATE college_plans SET endorsement = ? WHERE id = ?", (payload.endorsement.strip(), plan_id))
    return {"ok": True}


@router.get("/search")
def search_target_colleges(
    q: str = "",
    limit: int = 8,
    scholaraim_session: str | None = Cookie(default=None),
) -> dict:
    """Search real colleges via Google Search grounding (with higher-ed directory fallback) and location disambiguation."""
    _require_user(scholaraim_session)
    return search_colleges_with_google(q, limit=max(1, min(12, limit)))


@router.get("/catalog")
def search_fisd_course_catalog(
    q: str = "",
    subject_area: str = "",
    grade_level: int | None = None,
    tier: str = "",
    year: str = "",
    limit: int = 30,
    scholaraim_session: str | None = Cookie(default=None),
) -> dict:
    """Search Frisco ISD's official 2026-27 & 2027-28 Course Catalog."""
    _require_user(scholaraim_session)
    return search_catalog(
        q=q,
        subject_area=subject_area,
        grade_level=grade_level,
        tier=tier,
        year=year,
        high_school_only=True,
        limit=limit,
    )


@router.post("/courses")
def add_course_request(payload: CourseRequestAdd, scholaraim_session: str | None = Cookie(default=None)) -> dict:
    user = _require_user(scholaraim_session)
    # Cross-reference Frisco ISD's official 2026-28 Course Catalog for accurate code, tier, and credits
    hit = lookup_course(
        course_name=payload.course_name,
        course_code=payload.course_code,
        grade_level=payload.grade_level,
    )
    resolved_code = (payload.course_code or (hit.get("course_code") if hit else "") or "").strip()
    resolved_tier = (hit.get("tier") if hit else None) or payload.tier
    resolved_credits = float(hit.get("credits")) if (hit and float(hit.get("credits") or 0) > 0) else payload.credits
    resolved_subject = payload.subject_area or (hit.get("subject_area") if hit else "Electives")
    with db_session() as conn:
        plan = conn.execute("SELECT id FROM college_plans WHERE user_id = ?", (user["id"],)).fetchone()
        if not plan:
            raise HTTPException(status_code=404, detail="Plan not found.")
        cur = conn.execute(
            """
            INSERT INTO college_courses (
                plan_id, subject_area, grade_level, course_code, course_name, tier, credits, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'requested')
            """,
            (plan["id"], resolved_subject, payload.grade_level, resolved_code, payload.course_name.strip(), resolved_tier, resolved_credits),
        )
    return {
        "id": cur.lastrowid,
        "course_name": payload.course_name.strip(),
        "course_code": resolved_code,
        "tier": resolved_tier,
        "credits": resolved_credits,
        "catalog_verified": bool(hit),
    }


@router.delete("/courses/{course_id}")
def drop_course_request(course_id: int, scholaraim_session: str | None = Cookie(default=None)) -> dict:
    user = _require_user(scholaraim_session)
    with db_session() as conn:
        conn.execute("DELETE FROM college_courses WHERE id = ?", (course_id,))
    return {"ok": True}


@router.post("/activities")
def add_extracurricular(payload: ActivityAdd, scholaraim_session: str | None = Cookie(default=None)) -> dict:
    user = _require_user(scholaraim_session)
    with db_session() as conn:
        plan = conn.execute("SELECT id FROM college_plans WHERE user_id = ?", (user["id"],)).fetchone()
        if not plan:
            raise HTTPException(status_code=404, detail="Plan not found.")
        cur = conn.execute(
            "INSERT INTO activities (plan_id, name, role, category, hours_per_week, days_json, color) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (plan["id"], payload.name.strip(), payload.role.strip(), payload.category.strip() or "Club", payload.hours_per_week, json.dumps(payload.days), payload.color),
        )
    return {"id": cur.lastrowid}


@router.delete("/activities/{activity_id}")
def delete_extracurricular(activity_id: int, scholaraim_session: str | None = Cookie(default=None)) -> dict:
    _require_user(scholaraim_session)
    with db_session() as conn:
        conn.execute("DELETE FROM activities WHERE id = ?", (activity_id,))
    return {"ok": True}


@router.post("/schedule")
def add_weekly_schedule_item(payload: WeeklyScheduleAdd, scholaraim_session: str | None = Cookie(default=None)) -> dict:
    user = _require_user(scholaraim_session)
    with db_session() as conn:
        plan = conn.execute("SELECT id FROM college_plans WHERE user_id = ?", (user["id"],)).fetchone()
        if not plan:
            raise HTTPException(status_code=404, detail="Plan not found.")
        cur = conn.execute(
            "INSERT INTO weekly_schedule (plan_id, day_of_week, title, time_str, category) VALUES (?, ?, ?, ?, ?)",
            (plan["id"], payload.day_of_week.strip(), payload.title.strip(), payload.time_str.strip() or "4:00 PM", payload.category.strip() or "Commitment"),
        )
    return {"id": cur.lastrowid}


@router.delete("/schedule/{item_id}")
def delete_weekly_schedule_item(item_id: int, scholaraim_session: str | None = Cookie(default=None)) -> dict:
    _require_user(scholaraim_session)
    with db_session() as conn:
        conn.execute("DELETE FROM weekly_schedule WHERE id = ?", (item_id,))
    return {"ok": True}


@router.post("/tips/refresh")
def refresh_college_fit_tips(scholaraim_session: str | None = Cookie(default=None)) -> dict:
    """Generate fresh personalized 'Do' and 'Skip' tips using target college gap analysis."""
    user = _require_user(scholaraim_session)
    uid = user["id"]
    with db_session() as conn:
        plan = conn.execute("SELECT * FROM college_plans WHERE user_id = ?", (uid,)).fetchone()
        if not plan:
            raise HTTPException(status_code=404, detail="Plan not found.")
        plan_id = plan["id"]
        courses = [dict(r) for r in conn.execute("SELECT * FROM college_courses WHERE plan_id = ?", (plan_id,)).fetchall()]
        activities = [dict(r) for r in conn.execute("SELECT * FROM activities WHERE plan_id = ?", (plan_id,)).fetchall()]
        classes = [dict(r) for r in conn.execute("SELECT * FROM classes WHERE user_id = ? AND LOWER(name) NOT LIKE '%advisory%'", (uid,)).fetchall()]
        transcript = [dict(r) for r in conn.execute("SELECT * FROM transcript_courses WHERE user_id = ?", (uid,)).fetchall()]

    gpa = compute_gpa_summary(classes, transcript)

    tips = generate_college_fit_tips(
        target_college=plan["target_college"] or "Top University",
        endorsement=plan["endorsement"] or "STEM",
        courses=courses,
        activities=activities,
        current_classes=classes,
        weighted_gpa=gpa.get("weighted"),
    )

    with db_session() as conn:
        conn.execute(
            "INSERT INTO college_tips (plan_id, do_tips_json, skip_tips_json) VALUES (?, ?, ?)",
            (plan_id, json.dumps(tips["do"]), json.dumps(tips["skip"])),
        )

    return {"tips": tips}
