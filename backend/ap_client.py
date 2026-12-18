"""Client connecting ScholarAim to the live AP Question Generator API (ap-question-api)."""

from __future__ import annotations

from typing import Any

import httpx

from .config import AP_API_KEY, AP_API_URL

_AP_SUBJECT_MAP: list[tuple[tuple[str, ...], tuple[str, str]]] = [
    (("AP BIO", "BIOLOGY"), ("ap-bio", "AP Biology")),
    (("AP HUMAN", "HUMAN GEO", "HUG", "APHG"), ("ap-hug", "AP Human Geography")),
    (("COMPUTER SCIENCE PRIN", "AP CSP", "CSP"), ("ap-csp", "AP Computer Science Principles")),
    (("COMPUTER SCIENCE A", "AP CSA", "CSA"), ("ap-csa", "AP Computer Science A")),
    (("AP PHYSICS 1", "PHYSICS 1"), ("ap-physics-1", "AP Physics 1")),
    (("AP PHYSICS 2", "PHYSICS 2"), ("ap-physics-2", "AP Physics 2")),
    (("AP PHYSICS C", "PHYSICS C"), ("ap-physics-c-mech", "AP Physics C: Mechanics")),
    (("AP CHEM", "CHEMISTRY"), ("ap-chem", "AP Chemistry")),
    (("AP WORLD", "WORLD HIST", "WHAP"), ("ap-world", "AP World History: Modern")),
    (("AP US HIST", "APUSH", "U.S. HIST"), ("apush", "AP US History")),
    (("AP EURO", "EUROPEAN HIST"), ("ap-euro", "AP European History")),
    (("AP PSYCH", "PSYCHOLOGY"), ("ap-psych", "AP Psychology")),
    (("AP GOV", "GOVERNMENT"), ("ap-gov", "AP US Government and Politics")),
    (("AP MACRO", "MACROECONOMICS"), ("ap-macro", "AP Macroeconomics")),
    (("AP MICRO", "MICROECONOMICS"), ("ap-micro", "AP Microeconomics")),
    (("CALCULUS BC", "CALC BC"), ("ap-calc-bc", "AP Calculus BC")),
    (("CALCULUS AB", "CALC AB", "AP CALC"), ("ap-calc-ab", "AP Calculus AB")),
    (("AP STAT", "STATISTICS"), ("ap-stats", "AP Statistics")),
    (("AP PRECALC", "PRECALCULUS"), ("ap-precalc", "AP Precalculus")),
    (("AP LANG", "ENGLISH LANG"), ("ap-lang", "AP English Language and Composition")),
    (("AP LIT", "ENGLISH LIT"), ("ap-lit", "AP English Literature and Composition")),
    (("AP ENVIRON", "APES", "ENVIRONMENTAL SCI"), ("ap-env", "AP Environmental Science")),
]


def resolve_ap_subject(course_name: str, topic: str = "") -> tuple[str, str] | None:
    """Return (slug, canonical_name) if the course/topic is an AP subject supported by ap-question-api."""
    combined = f"{course_name or ''} {topic or ''}".upper()
    is_ap = "AP " in combined or combined.startswith("AP") or "APUSH" in combined or "WHAP" in combined or "APES" in combined
    if not is_ap:
        return None
    for keywords, target in _AP_SUBJECT_MAP:
        if any(k in combined for k in keywords):
            return target
    return None


def is_ap_api_configured() -> bool:
    return bool(AP_API_URL)


def _headers() -> dict[str, str]:
    hdrs = {"Content-Type": "application/json"}
    if AP_API_KEY:
        hdrs["Authorization"] = f"Bearer {AP_API_KEY}"
    return hdrs


def _difficulty_map(intensity: str) -> str:
    low = (intensity or "standard").strip().lower()
    if low in ("chill", "easy", "foundational"):
        return "easy"
    if low in ("ap exam", "exam", "hard", "intense", "challenging"):
        return "hard"
    return "medium"


def _normalize_mcq_item(raw: dict[str, Any]) -> dict[str, Any]:
    choices = raw.get("choices") or []
    options = [str(c.get("text") or "").strip() for c in choices]
    rationales = [str(c.get("rationale") or "").strip() for c in choices]
    labels = [str(c.get("label") or chr(65 + i)).upper() for i, c in enumerate(choices)]
    correct_label = str(raw.get("correct_label") or "").upper()
    correct_idx = labels.index(correct_label) if correct_label in labels else 0
    stim = raw.get("stimulus") or {}
    stim_obj = None
    if stim and (stim.get("content") or stim.get("body") or stim.get("image_url")):
        stim_obj = {
            "content": stim.get("content") or stim.get("body") or "",
            "image_url": stim.get("image_url") or "",
            "caption": stim.get("caption") or stim.get("title") or "",
            "creator": stim.get("creator") or "",
            "date": stim.get("date") or "",
        }
    return {
        "question_id": raw.get("id") or "",
        "question": raw.get("stem") or raw.get("question") or "",
        "stimulus": stim_obj,
        "options": options,
        "rationales": rationales,
        "labels": labels,
        "correct_index": correct_idx,
        "correct_label": correct_label,
        "explanation": raw.get("explanation") or "",
        "unit": raw.get("unit") or "",
        "difficulty": raw.get("difficulty") or "",
        "source": "ap_question_api",
    }


def fetch_ap_mcqs(
    subject_slug: str,
    topic: str = "",
    count: int = 5,
    difficulty: str = "Standard",
    use_bank: bool = True,
) -> dict[str, Any] | None:
    if not is_ap_api_configured():
        return None
    payload: dict[str, Any] = {
        "subject": subject_slug,
        "count": max(1, min(15, int(count))),
        "difficulty": _difficulty_map(difficulty),
        "use_bank": use_bank,
        "save_to_bank": True,
    }
    if topic:
        payload["topic"] = topic
    try:
        with httpx.Client(timeout=45.0) as client:
            resp = client.post(f"{AP_API_URL}/v1/mcq", headers=_headers(), json=payload)
            if resp.status_code == 200:
                data = resp.json()
                items = [_normalize_mcq_item(q) for q in (data.get("questions") or [])]
                if items:
                    return {
                        "mode": "mcq",
                        "source": "ap_question_api",
                        "engine": "ap-question-api",
                        "engine_meta": data.get("meta") or {},
                        "course_name": data.get("resolved_subject", subject_slug),
                        "difficulty": difficulty,
                        "title": f"{data.get('resolved_subject', subject_slug)} — {topic or data.get('unit') or 'Verified AP Bank Practice'}",
                        "subject_slug": subject_slug,
                        "questions": items,
                        "live": True,
                        "ap_bank_backed": True,
                    }
            # Fallback to saved verified question bank if live generation is unavailable (e.g., quota/credits)
            bank_resp = client.get(
                f"{AP_API_URL}/v1/questions",
                headers=_headers(),
                params={"subject": subject_slug, "question_type": "mcq", "limit": payload["count"]},
            )
            if bank_resp.status_code == 200:
                rows = bank_resp.json().get("questions") or []
                items = [_normalize_mcq_item(r.get("payload") or r) for r in rows if (r.get("payload") or r)]
                if items:
                    return {
                        "mode": "mcq",
                        "source": "ap_question_api",
                        "engine": "ap-question-api",
                        "engine_meta": {"from_bank": len(items), "fallback": "bank_direct"},
                        "course_name": subject_slug,
                        "difficulty": difficulty,
                        "title": f"{subject_slug} — {topic or 'Verified AP Question Bank'}",
                        "subject_slug": subject_slug,
                        "questions": items,
                        "live": True,
                        "ap_bank_backed": True,
                    }
        return None
    except Exception:
        return None


def fetch_ap_stimulus_set(
    subject_slug: str,
    topic: str = "",
    set_size: int = 3,
    difficulty: str = "Standard",
) -> dict[str, Any] | None:
    if not is_ap_api_configured():
        return None
    payload: dict[str, Any] = {
        "subject": subject_slug,
        "set_size": max(2, min(5, int(set_size))),
        "difficulty": _difficulty_map(difficulty),
        "save_to_bank": True,
    }
    if topic:
        payload["topic"] = topic
    try:
        with httpx.Client(timeout=55.0) as client:
            resp = client.post(f"{AP_API_URL}/v1/sets", headers=_headers(), json=payload)
        if resp.status_code != 200:
            return None
        data = resp.json()
        s = data.get("set") or {}
        stim = s.get("stimulus") or {}
        items = []
        for q in s.get("questions") or []:
            if not q.get("stimulus"):
                q = dict(q, stimulus=stim)
            items.append(_normalize_mcq_item(q))
        if not items:
            return None
        return {
            "mode": "set",
            "source": "ap_question_api",
            "engine": "ap-question-api",
            "engine_meta": data.get("meta") or {},
            "course_name": data.get("resolved_subject", subject_slug),
            "difficulty": difficulty,
            "title": f"{data.get('resolved_subject', subject_slug)} Stimulus Set — {topic or data.get('unit') or 'AP Exam Set'}",
            "subject_slug": subject_slug,
            "stimulus": stim,
            "questions": items,
            "live": True,
            "ap_bank_backed": True,
        }
    except Exception:
        return None


def fetch_ap_frq(
    subject_slug: str,
    topic: str = "",
    difficulty: str = "Standard",
) -> dict[str, Any] | None:
    if not is_ap_api_configured():
        return None
    payload: dict[str, Any] = {
        "subject": subject_slug,
        "count": 1,
        "difficulty": _difficulty_map(difficulty),
        "save_to_bank": True,
    }
    if topic:
        payload["topic"] = topic
    try:
        with httpx.Client(timeout=55.0) as client:
            resp = client.post(f"{AP_API_URL}/v1/frq", headers=_headers(), json=payload)
            if resp.status_code == 200:
                data = resp.json()
                frqs = data.get("questions") or []
                if frqs:
                    frq = frqs[0]
                    return {
                        "mode": "frq",
                        "source": "ap_question_api",
                        "engine": "ap-question-api",
                        "engine_meta": data.get("meta") or {},
                        "course_name": data.get("resolved_subject", subject_slug),
                        "difficulty": difficulty,
                        "title": f"{data.get('resolved_subject', subject_slug)} FRQ — {topic or data.get('unit') or 'Free Response'}",
                        "subject_slug": subject_slug,
                        "frq": frq,
                        "questions": [],
                        "live": True,
                        "ap_bank_backed": True,
                    }
            bank_resp = client.get(
                f"{AP_API_URL}/v1/questions",
                headers=_headers(),
                params={"subject": subject_slug, "question_type": "frq", "limit": 1},
            )
            if bank_resp.status_code == 200:
                rows = bank_resp.json().get("questions") or []
                if rows:
                    frq = rows[0].get("payload") or rows[0]
                    return {
                        "mode": "frq",
                        "source": "ap_question_api",
                        "engine": "ap-question-api",
                        "engine_meta": {"from_bank": 1, "fallback": "bank_direct"},
                        "course_name": subject_slug,
                        "difficulty": difficulty,
                        "title": f"{subject_slug} FRQ — {topic or 'Verified AP Bank Free Response'}",
                        "subject_slug": subject_slug,
                        "frq": frq,
                        "questions": [],
                        "live": True,
                        "ap_bank_backed": True,
                    }
        return None
    except Exception:
        return None


def submit_ap_mcq_attempt(question_id: str, selected_label: str, student_id: str) -> dict[str, Any] | None:
    if not is_ap_api_configured() or not question_id:
        return None
    try:
        with httpx.Client(timeout=15.0) as client:
            resp = client.post(
                f"{AP_API_URL}/v1/questions/{question_id}/submit",
                headers=_headers(),
                json={"selected_label": selected_label, "student_id": student_id},
            )
        if resp.status_code == 200:
            return resp.json()
    except Exception:
        pass
    return None


def grade_ap_frq_attempt(
    *,
    question_id: str | None,
    frq_item: dict[str, Any] | None,
    student_answers: dict[str, str],
    student_id: str,
) -> dict[str, Any] | None:
    if not is_ap_api_configured():
        return None
    payload: dict[str, Any] = {
        "student_answers": student_answers,
        "student_id": student_id,
    }
    if question_id:
        payload["question_id"] = question_id
    elif frq_item:
        payload["frq"] = frq_item
    else:
        return None
    try:
        with httpx.Client(timeout=55.0) as client:
            resp = client.post(f"{AP_API_URL}/v1/frq/grade", headers=_headers(), json=payload)
        if resp.status_code == 200:
            return resp.json()
    except Exception:
        pass
    return None


def search_ap_ced_sources(subject_slug: str, query: str = "", limit: int = 3) -> list[dict[str, Any]]:
    """Fetch verified AP CED / rubric reference sources from ap-question-api to ground tutor responses."""
    if not is_ap_api_configured() or not subject_slug:
        return []
    params: dict[str, Any] = {"subject": subject_slug, "limit": limit}
    if query:
        params["q"] = query[:120]
    try:
        with httpx.Client(timeout=10.0) as client:
            resp = client.get(f"{AP_API_URL}/v1/sources", headers=_headers(), params=params)
        if resp.status_code == 200:
            return list((resp.json() or {}).get("sources") or [])
    except Exception:
        pass
    return []
