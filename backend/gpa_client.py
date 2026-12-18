"""Exact Frisco ISD 2026-2027 GPA client powered by the GradePoint Cloud Run API.

Calls GradePoint's deterministic BigInt rational engine (`/api/v1/gpa/calculate`
and `/api/v1/gpa/target`) with an exact zero-float-drift Python `Fraction`
fallback if the remote service is temporarily unreachable.
"""

from __future__ import annotations

from decimal import Decimal, ROUND_HALF_UP
from fractions import Fraction
from typing import Any

import httpx

from .config import GPA_API_URL

_http_client: httpx.Client | None = None

_TIER_TO_LEVEL: dict[str, str] = {
    "AP": "ap",
    "Adv": "honors",
    "Reg": "regular",
}

_LEVEL_MAX_WEIGHTED: dict[str, Fraction] = {
    "ap": Fraction(6, 1),
    "ib": Fraction(6, 1),
    "honors": Fraction(11, 2),
    "dual_enrollment": Fraction(11, 2),
    "regular": Fraction(5, 1),
}


def _get_client() -> httpx.Client:
    global _http_client
    if _http_client is None:
        _http_client = httpx.Client(timeout=8.0)
    return _http_client


def _round_half_up_str(frac: Fraction, places: int) -> str:
    # Convert Fraction to high-precision Decimal then round half_up cleanly.
    scale = 10 ** (places + 10)
    scaled = (frac.numerator * scale) // frac.denominator
    dec = Decimal(scaled) / Decimal(scale)
    quant = Decimal("1") if places == 0 else Decimal("1." + "0" * places)
    return str(dec.quantize(quant, rounding=ROUND_HALF_UP))


def _round_half_up_int(val: Fraction | Decimal | float | int | str) -> int:
    if isinstance(val, Fraction):
        if val >= 0:
            return (val.numerator * 2 + val.denominator) // (2 * val.denominator)
        return -((-val.numerator * 2 + val.denominator) // (2 * val.denominator))
    d = Decimal(str(val))
    return int(d.quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def compute_course_semester_averages(course: dict[str, Any]) -> dict[str, Any]:
    """Compute exact FISD whole-number Semester 1 & Semester 2 averages from Q1-Q4."""
    q1 = _clamp_grade(course.get("q1"))
    q2 = _clamp_grade(course.get("q2"))
    q3 = _clamp_grade(course.get("q3"))
    q4 = _clamp_grade(course.get("q4"))

    s1_avg: int | None = None
    if q1 is not None and q2 is not None:
        s1_avg = _round_half_up_int(Fraction(_round_half_up_int(q1) + _round_half_up_int(q2), 2))
    elif q1 is not None:
        s1_avg = _round_half_up_int(q1)
    elif q2 is not None:
        s1_avg = _round_half_up_int(q2)

    s2_avg: int | None = None
    if q3 is not None and q4 is not None:
        s2_avg = _round_half_up_int(Fraction(_round_half_up_int(q3) + _round_half_up_int(q4), 2))
    elif q3 is not None:
        s2_avg = _round_half_up_int(q3)
    elif q4 is not None:
        s2_avg = _round_half_up_int(q4)

    if s1_avg is not None and s2_avg is not None:
        sem_avg: int | None = _round_half_up_int(Fraction(s1_avg + s2_avg, 2))
        display = f"{s1_avg} / {s2_avg}"
    elif s1_avg is not None:
        sem_avg = s1_avg
        display = str(s1_avg)
    elif s2_avg is not None:
        sem_avg = s2_avg
        display = str(s2_avg)
    else:
        pct = _clamp_grade(course.get("percent"))
        sem_avg = _round_half_up_int(pct) if pct is not None else None
        display = str(sem_avg) if sem_avg is not None else "—"

    return {
        "s1_avg": s1_avg,
        "s2_avg": s2_avg,
        "sem_avg": sem_avg,
        "sem_avg_display": display,
    }


def compute_transcript_final(transcript_row: dict[str, Any]) -> int | None:
    """Compute exact FISD whole-number final average from Sem 1 / Sem 2 / stored final_grade."""
    s1 = _clamp_grade(transcript_row.get("sem1"))
    s2 = _clamp_grade(transcript_row.get("sem2"))
    fin = _clamp_grade(transcript_row.get("final_grade"))
    if s1 is not None and s2 is not None:
        return _round_half_up_int(Fraction(_round_half_up_int(s1) + _round_half_up_int(s2), 2))
    if s1 is not None:
        return _round_half_up_int(s1)
    if s2 is not None:
        return _round_half_up_int(s2)
    if fin is not None:
        return _round_half_up_int(fin)
    return None


def _clamp_grade(val: Any) -> float | None:
    if val is None or val == "":
        return None
    try:
        num = float(val)
    except (TypeError, ValueError):
        return None
    if num != num:  # NaN
        return None
    clamped = min(100.0, max(0.0, num))
    return round(clamped, 4)


def _tier_to_level(tier: str | None) -> str | None:
    return _TIER_TO_LEVEL.get((tier or "").strip())


def build_semester_courses_payload(
    classes: list[dict[str, Any]],
    transcript: list[dict[str, Any]],
    *,
    count_ea: bool = False,
) -> list[dict[str, Any]]:
    """Build a Frisco ISD semester-mode CourseInput list for GradePoint."""
    courses: list[dict[str, Any]] = []

    for idx, c in enumerate(classes):
        if not c.get("is_included", 1):
            continue
        level = _tier_to_level(c.get("tier"))
        if not level:
            continue
        name = (c.get("name") or "Course").strip()
        if "advisory" in name.lower():
            continue

        base_code = (c.get("course_code") or f"CLS-{c.get('id', idx)}").strip()
        total_cr = float(c.get("credits") or 1.0)
        if total_cr <= 0:
            continue

        q1 = _clamp_grade(c.get("q1"))
        q2 = _clamp_grade(c.get("q2"))
        q3 = _clamp_grade(c.get("q3"))
        q4 = _clamp_grade(c.get("q4"))

        has_s1 = q1 is not None or q2 is not None
        has_s2 = q3 is not None or q4 is not None

        if has_s1 or has_s2:
            sem_cr = 0.5 if total_cr > 0.5 else total_cr
            if has_s1:
                entry: dict[str, Any] = {
                    "id": f"class_{c.get('id', idx)}_s1",
                    "courseCode": f"{base_code}-S1",
                    "name": f"{name} (S1)",
                    "term": "Current S1",
                    "credits": sem_cr,
                    "level": level,
                }
                if q1 is not None:
                    entry["q1Grade"] = q1
                if q2 is not None:
                    entry["q2Grade"] = q2
                courses.append(entry)
            if has_s2:
                entry = {
                    "id": f"class_{c.get('id', idx)}_s2",
                    "courseCode": f"{base_code}-S2",
                    "name": f"{name} (S2)",
                    "term": "Current S2",
                    "credits": sem_cr,
                    "level": level,
                }
                if q3 is not None:
                    entry["q1Grade"] = q3
                if q4 is not None:
                    entry["q2Grade"] = q4
                courses.append(entry)
        else:
            pct = _clamp_grade(c.get("percent"))
            if pct is not None:
                courses.append(
                    {
                        "id": f"class_{c.get('id', idx)}",
                        "courseCode": f"{base_code}-CUR",
                        "name": name,
                        "term": "Current S1",
                        "credits": total_cr,
                        "grade": pct,
                        "level": level,
                    }
                )

    for idx, t in enumerate(transcript):
        if not t.get("is_included", 1):
            continue
        if t.get("is_ea") and not count_ea:
            continue
        level = _tier_to_level(t.get("tier"))
        if not level:
            continue
        cr = float(t.get("credits") or 1.0)
        if cr <= 0:
            continue

        name = (t.get("name") or "Transcript Course").strip()
        year_label = (t.get("school_year") or "Transcript").strip()
        base_code = (t.get("course_code") or f"TR-{t.get('id', idx)}").strip()
        s1 = _clamp_grade(t.get("sem1"))
        s2 = _clamp_grade(t.get("sem2"))
        fin = _clamp_grade(t.get("final_grade"))

        if s1 is not None and s2 is not None:
            sem_cr = round(cr / 2.0, 4) if cr > 0.5 else cr
            courses.append(
                {
                    "id": f"tr_{t.get('id', idx)}_s1",
                    "courseCode": f"{base_code}-{year_label}-S1",
                    "name": f"{name} (S1)",
                    "term": f"{year_label} S1",
                    "credits": sem_cr,
                    "grade": s1,
                    "level": level,
                }
            )
            courses.append(
                {
                    "id": f"tr_{t.get('id', idx)}_s2",
                    "courseCode": f"{base_code}-{year_label}-S2",
                    "name": f"{name} (S2)",
                    "term": f"{year_label} S2",
                    "credits": sem_cr,
                    "grade": s2,
                    "level": level,
                }
            )
        elif s1 is not None or s2 is not None:
            sem_cr = 0.5 if cr > 0.5 else cr
            val = s1 if s1 is not None else s2
            sem_tag = "S1" if s1 is not None else "S2"
            courses.append(
                {
                    "id": f"tr_{t.get('id', idx)}_{sem_tag.lower()}",
                    "courseCode": f"{base_code}-{year_label}-{sem_tag}",
                    "name": f"{name} ({sem_tag})",
                    "term": f"{year_label} {sem_tag}",
                    "credits": sem_cr,
                    "grade": val,
                    "level": level,
                }
            )
        elif fin is not None:
            courses.append(
                {
                    "id": f"tr_{t.get('id', idx)}",
                    "courseCode": f"{base_code}-{year_label}",
                    "name": name,
                    "term": year_label,
                    "credits": cr,
                    "grade": fin,
                    "level": level,
                }
            )

    return courses


def build_quarter_courses_payload(classes: list[dict[str, Any]], quarter: str) -> list[dict[str, Any]]:
    """Build a standalone 9-week quarter snapshot CourseInput list for GradePoint."""
    q = quarter.lower() if quarter.lower() in ("q1", "q2", "q3", "q4") else "q2"
    courses: list[dict[str, Any]] = []
    for idx, c in enumerate(classes):
        if not c.get("is_included", 1):
            continue
        level = _tier_to_level(c.get("tier"))
        if not level:
            continue
        name = (c.get("name") or "Course").strip()
        if "advisory" in name.lower():
            continue
        val = _clamp_grade(c.get(q))
        cr = float(c.get("credits") or 1.0)
        if val is None or cr <= 0:
            continue
        base_code = (c.get("course_code") or f"CLS-{c.get('id', idx)}").strip()
        courses.append(
            {
                "id": f"class_{c.get('id', idx)}_{q}",
                "courseCode": f"{base_code}-{q.upper()}",
                "name": name,
                "term": q.upper(),
                "credits": cr,
                "grade": val,
                "level": level,
            }
        )
    return courses


def _local_exact_rational_calculate(
    courses: list[dict[str, Any]],
    *,
    calculation_mode: str = "semester",
) -> dict[str, Any]:
    """Zero-float-drift Python Fraction fallback mirroring GradePoint Frisco ISD 2026-2027 rules."""
    w_qp = Fraction(0)
    uw_qp = Fraction(0)
    total_cr = Fraction(0)
    audit: list[dict[str, Any]] = []

    for idx, c in enumerate(courses):
        cr = Fraction(str(c["credits"]))
        level = c.get("level") or "regular"
        tier_max = _LEVEL_MAX_WEIGHTED.get(level, Fraction(5, 1))

        if "grade" in c and c["grade"] is not None:
            whole = _round_half_up_int(c["grade"])
            input_label = str(c["grade"])
            q_info = None
        else:
            q1 = c.get("q1Grade")
            q2 = c.get("q2Grade")
            if q1 is not None and q2 is not None:
                q1_w = _round_half_up_int(q1)
                q2_w = _round_half_up_int(q2)
                whole = _round_half_up_int(Fraction(q1_w + q2_w, 2))
                input_label = str(whole)
                q_info = {"q1": str(q1_w), "q2": str(q2_w), "derivedSemester": str(whole)}
            elif q1 is not None or q2 is not None:
                only = _round_half_up_int(q1 if q1 is not None else q2)
                whole = only
                input_label = str(whole)
                q_info = {
                    "q1": str(only) if q1 is not None else None,
                    "q2": str(only) if q2 is not None else None,
                    "derivedSemester": str(whole),
                }
            else:
                continue

        uw_pts = Fraction(4) if whole >= 90 else Fraction(3) if whole >= 80 else Fraction(2) if whole >= 70 else Fraction(0)
        w_pts = Fraction(0) if whole < 70 else tier_max - Fraction(100 - whole, 10)
        w_qp += w_pts * cr
        uw_qp += uw_pts * cr
        total_cr += cr
        audit.append(
            {
                "index": idx,
                "id": c.get("id") or f"course_{idx + 1}",
                "courseCode": c.get("courseCode"),
                "name": c.get("name") or "Course",
                "term": c.get("term") or "Current",
                "inputGrade": input_label,
                "quarterGrades": q_info,
                "resolvedLetter": f"{whole} ({'A' if whole >= 90 else 'B' if whole >= 80 else 'C' if whole >= 70 else 'F'})",
                "level": level,
                "credits": _round_half_up_str(cr, 2),
                "status": "included",
                "statusReason": "Counted in GPA (exact rational fallback)",
                "unweightedPoints": _round_half_up_str(uw_pts, 1),
                "weightedPoints": _round_half_up_str(w_pts, 1),
            }
        )

    if total_cr == 0:
        return {
            "weighted": 0.0,
            "unweighted": 0.0,
            "credits": 0.0,
            "weighted_5dp": "0.00000",
            "unweighted_3dp": "0.000",
            "frisco_summary": None,
            "terms": [],
            "audit": [],
            "engine": "local-exact-rational",
        }

    w_ratio = w_qp / total_cr
    uw_ratio = uw_qp / total_cr
    w_5dp = _round_half_up_str(w_ratio, 5)
    uw_3dp = _round_half_up_str(uw_ratio, 3)
    w_4dp = float(_round_half_up_str(w_ratio, 4))
    uw_4dp = float(_round_half_up_str(uw_ratio, 4))
    cr_2dp = float(_round_half_up_str(total_cr, 2))
    return {
        "weighted": w_4dp,
        "unweighted": uw_4dp,
        "credits": cr_2dp,
        "weighted_5dp": w_5dp,
        "unweighted_3dp": uw_3dp,
        "frisco_summary": None,
        "terms": [],
        "audit": audit,
        "engine": "local-exact-rational",
    }


def calculate_gpa_exact(
    courses: list[dict[str, Any]],
    *,
    calculation_mode: str = "semester",
    precision: int = 5,
) -> dict[str, Any]:
    """Calculate exact Frisco ISD GPA via GradePoint Cloud Run API (with exact rational fallback)."""
    if not courses:
        return {
            "weighted": 0.0,
            "unweighted": 0.0,
            "credits": 0.0,
            "weighted_5dp": "0.00000",
            "unweighted_3dp": "0.000",
            "frisco_summary": None,
            "terms": [],
            "audit": [],
            "engine": "gradepoint-api" if GPA_API_URL else "local-exact-rational",
        }

    if GPA_API_URL:
        try:
            resp = _get_client().post(
                f"{GPA_API_URL}/api/v1/gpa/calculate",
                json={
                    "scale": "frisco_isd_2026",
                    "calculationMode": calculation_mode,
                    "rounding": "half_up",
                    "precision": precision,
                    "repeatPolicy": "first_passing",
                    "courses": courses,
                },
            )
            resp.raise_for_status()
            data = resp.json()
            cum = data.get("summary", {}).get("cumulative", {})
            w_metric = cum.get("weighted", {})
            uw_metric = cum.get("unweighted", {})
            cr_info = data.get("summary", {}).get("credits", {})
            fs = data.get("friscoSummary") or {}

            w_str = w_metric.get("formatted")
            uw_str = uw_metric.get("formatted")
            cr_str = cr_info.get("gpa") or w_metric.get("gpaCredits") or "0"

            w_val = round(float(w_str), 4) if w_str is not None else 0.0
            uw_val = round(float(uw_str), 4) if uw_str is not None else 0.0
            cr_val = round(float(cr_str), 2) if cr_str is not None else 0.0

            return {
                "weighted": w_val,
                "unweighted": uw_val,
                "credits": cr_val,
                "weighted_5dp": fs.get("weightedGpa5dp") or (f"{float(w_str):.5f}" if w_str is not None else "0.00000"),
                "unweighted_3dp": fs.get("unweightedGpa3dp") or (f"{float(uw_str):.3f}" if uw_str is not None else "0.000"),
                "exact_weighted_fraction": w_metric.get("exactFraction"),
                "exact_unweighted_fraction": uw_metric.get("exactFraction"),
                "weighted_quality_points": w_metric.get("qualityPoints"),
                "unweighted_quality_points": uw_metric.get("qualityPoints"),
                "frisco_summary": fs,
                "terms": data.get("terms") or [],
                "audit": data.get("audit") or [],
                "engine": "gradepoint-api",
            }
        except Exception as exc:
            print(f"[GradePoint GPA API Notice] Using exact rational fallback: {exc}")

    return _local_exact_rational_calculate(courses, calculation_mode=calculation_mode)


def compute_exact_gpa_summary(
    classes: list[dict[str, Any]],
    transcript: list[dict[str, Any]],
    *,
    count_ea: bool = False,
) -> dict[str, Any]:
    """Drop-in replacement for compute_gpa_summary using GradePoint semester mode."""
    courses = build_semester_courses_payload(classes, transcript, count_ea=count_ea)
    return calculate_gpa_exact(courses, calculation_mode="semester", precision=5)


def compute_exact_quarter_gpa(
    classes: list[dict[str, Any]],
    quarter: str = "q2",
) -> dict[str, Any]:
    """Compute a single 9-week quarter snapshot via GradePoint quarter mode."""
    courses = build_quarter_courses_payload(classes, quarter)
    return calculate_gpa_exact(courses, calculation_mode="quarter", precision=5)


def solve_target_gpa_exact(
    *,
    current_gpa: float | str,
    current_gpa_credits: float | str,
    target_gpa: float | str,
    planned_credits: float | str,
    scale_max: float | str = 6.0,
    expected_future_gpa: float | str | None = None,
    precision: int = 5,
) -> dict[str, Any]:
    """Solve required future GPA via GradePoint `/api/v1/gpa/target` (with exact rational fallback)."""
    payload: dict[str, Any] = {
        "currentGpa": str(current_gpa),
        "currentGpaCredits": str(current_gpa_credits),
        "targetGpa": str(target_gpa),
        "plannedCredits": str(planned_credits),
        "scaleMax": str(scale_max),
        "rounding": "half_up",
        "precision": precision,
    }
    if expected_future_gpa is not None and str(expected_future_gpa).strip() != "":
        payload["expectedFutureGpa"] = str(expected_future_gpa)

    if GPA_API_URL:
        try:
            resp = _get_client().post(f"{GPA_API_URL}/api/v1/gpa/target", json=payload)
            if resp.status_code == 200:
                out = resp.json()
                out["engine"] = "gradepoint-api"
                return out
            err_body = resp.json() if resp.headers.get("content-type", "").startswith("application/json") else {}
            return {
                "ok": False,
                "error": err_body.get("error") or f"GradePoint API returned HTTP {resp.status_code}",
                "issues": err_body.get("issues") or [],
                "engine": "gradepoint-api",
            }
        except Exception as exc:
            print(f"[GradePoint Target API Notice] Using exact rational fallback: {exc}")

    # Exact Fraction fallback
    cur_g = Fraction(str(current_gpa))
    cur_c = Fraction(str(current_gpa_credits))
    tgt_g = Fraction(str(target_gpa))
    plan_c = Fraction(str(planned_credits))
    s_max = Fraction(str(scale_max))
    if plan_c <= 0:
        return {"ok": False, "error": "Planned credits must be greater than 0.", "issues": [], "engine": "local-exact-rational"}

    total_c = cur_c + plan_c
    req_qp = tgt_g * total_c - cur_g * cur_c
    req_g = req_qp / plan_c
    max_pos = (cur_g * cur_c + s_max * plan_c) / total_c
    achievable = req_g <= s_max
    already = req_g <= Fraction(0)
    verdict = (
        "Target is already mathematically locked in."
        if already
        else f"Achievable — average {_round_half_up_str(req_g, 4)} over your next {float(plan_c):g} credits."
        if achievable
        else f"Not achievable within {float(plan_c):g} credits (max possible is {_round_half_up_str(max_pos, 4)})."
    )
    return {
        "ok": True,
        "engine": "local-exact-rational",
        "result": {
            "requiredGpa": _round_half_up_str(req_g, precision),
            "achievable": achievable,
            "alreadyAchieved": already,
            "verdict": verdict,
            "totalCreditsAfterPlan": _round_half_up_str(total_c, 2),
            "maxPossibleGpaWithPlan": _round_half_up_str(max_pos, precision),
            "minCreditsNeededAtExpectedGpa": None,
        },
        "scenarios": [],
    }
