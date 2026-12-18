"""Official Frisco ISD 2026-2027 & 2027-2028 Course Catalog lookup & search.

Data is sourced from Frisco ISD's official Course Catalog v2 API
(https://resources.friscoisd.org/api/v2/CourseCatalog) and bundled locally in
`backend/data/fisd_catalog.json` for zero-latency deterministic GPA tier
classification, 4-year course planning, and grounded AI College Fit advice.
"""

from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any

CATALOG_PATH = Path(__file__).resolve().parent / "data" / "fisd_catalog.json"


def _norm_code(raw: str | None) -> str:
    if not raw:
        return ""
    head = str(raw).split("-")[0].strip().upper()
    c = re.sub(r"[^A-Z0-9]", "", head)
    c = re.sub(r"(?:HY|YM|SM|SY|Y12|Y22)$", "", c)
    if len(c) > 8 and c[-1] in ("Y", "S", "A", "B"):
        c = c[:-1]
    return c


def _norm_name(raw: str | None) -> str:
    s = str(raw or "").upper()
    s = re.sub(r"\bS[12]\b", " ", s)
    s = re.sub(r"@VL\b|@CTEC\b|@CC\b|@CE\b", " ", s)
    s = re.sub(r"\bII\b", "2", s)
    s = re.sub(r"\bIII\b", "3", s)
    s = re.sub(r"\bIV\b", "4", s)
    s = re.sub(r"\bI\b", "1", s)
    s = re.sub(r"\bADV\b", "ADVANCED", s)
    s = re.sub(r"\bALG\b", "ALGEBRA", s)
    s = re.sub(r"\bGEOM\b", "GEOMETRY", s)
    s = re.sub(r"\bPRIN\b", "PRINCIPLES", s)
    s = re.sub(r"[^A-Z0-9]+", " ", s).strip()
    return s


@lru_cache(maxsize=1)
def _load_catalog_index() -> dict[str, Any]:
    if not CATALOG_PATH.is_file():
        return {"courses": [], "by_code": {}, "by_base": {}, "by_name": {}, "meta": {}}
    raw = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    courses: list[dict[str, Any]] = raw.get("courses") or []
    by_code: dict[str, dict[str, Any]] = {}
    by_base: dict[str, list[dict[str, Any]]] = {}
    by_name: dict[str, list[dict[str, Any]]] = {}

    for c in courses:
        code_u = str(c.get("course_code") or "").strip().upper()
        if code_u:
            by_code[code_u] = c
        bc = str(c.get("base_code") or _norm_code(code_u))
        if bc:
            by_base.setdefault(bc, []).append(c)
        nn = _norm_name(c.get("name"))
        if nn:
            by_name.setdefault(nn, []).append(c)
        sd = _norm_name(c.get("short_description"))
        if sd and sd != nn:
            by_name.setdefault(sd, []).append(c)

    return {
        "courses": courses,
        "by_code": by_code,
        "by_base": by_base,
        "by_name": by_name,
        "meta": {
            "source": raw.get("source"),
            "catalog_page": raw.get("catalog_page"),
            "years": raw.get("years") or [],
            "total_courses": len(courses),
        },
    }


def _pick_best_candidate(candidates: list[dict[str, Any]], grade_int: int | None) -> dict[str, Any]:
    if len(candidates) == 1:
        return candidates[0]
    if grade_int is not None:
        grade_matches = [c for c in candidates if grade_int in (c.get("grades") or [])]
        if grade_matches:
            # Prefer non-@VL main campus listing
            non_vl = [c for c in grade_matches if "@VL" not in str(c.get("name") or "").upper()]
            return non_vl[0] if non_vl else grade_matches[0]
    non_vl = [c for c in candidates if "@VL" not in str(c.get("name") or "").upper()]
    return non_vl[0] if non_vl else candidates[0]


def lookup_course(
    course_name: str = "",
    course_code: str = "",
    grade_level: str | int = "",
) -> dict[str, Any] | None:
    """Look up an official Frisco ISD 2026-28 course by code or title (with grade disambiguation)."""
    idx = _load_catalog_index()
    if not idx["courses"]:
        return None

    gl_str = str(grade_level or "").strip().lstrip("0")
    grade_int = int(gl_str) if gl_str.isdigit() else None

    # 1. Exact course_code match
    raw_code = str(course_code or "").split("-")[0].strip().upper()
    if raw_code and raw_code in idx["by_code"]:
        return idx["by_code"][raw_code]

    # 2. Special middle-school (7th/8th grade) TEA/HAC math mapping:
    # In Frisco ISD, 7th/8th grade HS-credit Algebra I & Geometry are ALWAYS Adv (MTH11100HY / MTH23200HY)
    nn = _norm_name(course_name)
    if grade_int in (7, 8):
        if raw_code == "03100500" or nn == "ALGEBRA 1":
            return idx["by_code"].get("MTH11100HY")
        if raw_code == "03100700" or nn == "GEOMETRY":
            return idx["by_code"].get("MTH23200HY")

    # 3. Base course code match (e.g., SCI13300A -> SCI13300 -> SCI13300Y)
    bc = _norm_code(course_code)
    if bc and bc in idx["by_base"]:
        return _pick_best_candidate(idx["by_base"][bc], grade_int)

    # 4. Exact normalized title match
    if nn and nn in idx["by_name"]:
        return _pick_best_candidate(idx["by_name"][nn], grade_int)

    return None


def classify_tier_from_catalog(
    course_name: str = "",
    course_code: str = "",
    grade_level: str | int = "",
) -> str | None:
    """Return official FISD GPA tier ('AP', 'Adv', 'Reg') if the course is found in the catalog."""
    hit = lookup_course(course_name=course_name, course_code=course_code, grade_level=grade_level)
    if hit and hit.get("tier") in ("AP", "Adv", "Reg"):
        return str(hit["tier"])
    return None


def search_catalog(
    *,
    q: str = "",
    subject_area: str = "",
    grade_level: int | None = None,
    tier: str = "",
    year: str = "",
    high_school_only: bool = True,
    limit: int = 30,
) -> dict[str, Any]:
    """Search official Frisco ISD 2026-27 & 2027-28 courses for the 4-Year Planner & Course Requests."""
    idx = _load_catalog_index()
    query_terms = [t for t in re.split(r"\s+", (q or "").strip().lower()) if t]
    subj_low = (subject_area or "").strip().lower()
    tier_norm = (tier or "").strip()
    year_norm = (year or "").strip()

    results: list[tuple[int, dict[str, Any]]] = []
    for c in idx["courses"]:
        grades = c.get("grades") or []
        if high_school_only and grades and not any(g >= 9 for g in grades):
            continue
        if grade_level is not None and grades and grade_level not in grades:
            continue
        if subj_low and str(c.get("subject_area") or "").lower() != subj_low:
            continue
        if tier_norm and str(c.get("tier") or "") != tier_norm:
            continue
        if year_norm and year_norm not in (c.get("years") or []):
            continue

        # Skip duplicate @VL online variants unless explicitly searched for "@vl" / "virtual"
        name_low = str(c.get("name") or "").lower()
        if "@vl" in name_low and not any(k in (q or "").lower() for k in ("@vl", "virtual", "online")):
            continue

        score = 0
        if query_terms:
            haystack = " ".join([
                name_low,
                str(c.get("course_code") or "").lower(),
                str(c.get("department") or "").lower(),
                str(c.get("pathway") or "").lower(),
                str(c.get("prerequisites") or "").lower(),
            ])
            if not all(t in haystack for t in query_terms):
                continue
            if all(t in name_low for t in query_terms):
                score += 20
            if name_low.startswith(query_terms[0]):
                score += 10
        if c.get("tier") == "AP":
            score += 3
        elif c.get("tier") == "Adv":
            score += 2
        results.append((score, c))

    results.sort(key=lambda item: (-item[0], item[1]["name"]))
    capped = [c for _, c in results[: max(1, min(100, int(limit)))]]
    return {
        "meta": idx["meta"],
        "total_matches": len(results),
        "courses": capped,
    }


def build_catalog_prompt_context(grade_level: int = 9, endorsement: str = "") -> str:
    """Build a compact grounded list of real Frisco ISD 2026-28 AP/Adv courses for Gemini College Fit tips."""
    idx = _load_catalog_index()
    if not idx["courses"]:
        return ""
    next_grades = {g for g in range(max(9, int(grade_level)), 13)}
    by_subj: dict[str, list[str]] = {}
    for c in idx["courses"]:
        if c.get("tier") not in ("AP", "Adv"):
            continue
        name = str(c.get("name") or "")
        if "@VL" in name.upper() or "IB " in name.upper():
            continue
        grades = set(c.get("grades") or [])
        if grades and not (grades & next_grades):
            continue
        subj = str(c.get("subject_area") or "Electives")
        tier_lbl = "6.0 AP" if c["tier"] == "AP" else "5.5 Adv"
        entry = f"{name} [{c['course_code']}, {tier_lbl}, {c['credits']:g} cr]"
        lst = by_subj.setdefault(subj, [])
        if len(lst) < 12 and entry not in lst:
            lst.append(entry)

    lines = [
        "OFFICIAL FRISCO ISD 2026-2027 & 2027-2028 COURSE CATALOG (GROUND COURSE RECOMMENDATIONS HERE):"
    ]
    for subj in ("Mathematics", "Science", "Technology", "Language Arts", "Social Studies", "Electives"):
        items = by_subj.get(subj)
        if items:
            lines.append(f"- {subj}: " + "; ".join(items))
    return "\n".join(lines)
