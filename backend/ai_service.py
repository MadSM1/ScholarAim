"""Server-side Gemini AI service using official google-genai SDK.

Keeps GEMINI_API_KEY secure on the server (never exposed to client).
Supports:
1. College Planner Do / Skip Suggestions (labeled as suggestions, not guarantees)
2. Homework Helper: Step-by-step guidance, hints before full answers, Check My Work.
"""

from __future__ import annotations

import base64
import json
import os
import re
from typing import Any

import httpx
from google import genai
from google.genai import types

from .config import AP_QUESTION_API_KEY, AP_QUESTION_API_URL, GEMINI_API_KEY

_client: genai.Client | None = None
_client_key: str = ""

ALLOWED_MODELS = {
    "gemini-4-hydrogen": {"label": "Gemini 4 Hydrogen (Free Tier)", "thinking": "medium"},
    "gemini-4-neon": {"label": "Gemini 4 Neon (Paid Tier)", "thinking": "high"},
    "gemini-4-carbon": {"label": "Gemini 4 Carbon (Paid Tier)", "thinking": "high"},
}
DEFAULT_AI_MODEL = "gemini-4-hydrogen"


def is_vertex_express_key(key: str | None = None) -> bool:
    """Only route to Vertex AI when explicitly enabled via USE_VERTEX_AI=1.
    Since May 2026, Google AI Studio auth keys also start with 'AQ.' and work on the AI Studio Free Tier.
    """
    return os.getenv("USE_VERTEX_AI", "").strip().lower() in ("1", "true", "yes")


def normalize_model(model: str | None) -> str:
    m = (model or "").strip().lower()
    return m if m in ALLOWED_MODELS else DEFAULT_AI_MODEL


def get_genai_client() -> genai.Client:
    global _client, _client_key
    key = GEMINI_API_KEY.strip()
    if not key:
        raise RuntimeError("GEMINI_API_KEY is not set in environment or .env file.")
    if _client is None or _client_key != key:
        http_opts = types.HttpOptions(
            timeout=25_000,
            retry_options=types.HttpRetryOptions(attempts=1),
        )
        if is_vertex_express_key(key):
            _client = genai.Client(vertexai=True, api_key=key, http_options=http_opts)
        else:
            _client = genai.Client(api_key=key, http_options=http_opts)
        _client_key = key
    return _client


FAST_FALLBACK_MODEL = "gemini-3.5-flash-lite"


def _run_gemini_fast_fallback(
    client: genai.Client,
    prompt: str,
    system_instruction: str | None = None,
) -> str:
    cfg_kwargs: dict[str, Any] = {}
    if system_instruction:
        cfg_kwargs["system_instruction"] = system_instruction
    resp = client.models.generate_content(
        model=FAST_FALLBACK_MODEL,
        contents=prompt,
        config=types.GenerateContentConfig(**cfg_kwargs) if cfg_kwargs else None,
    )
    return (resp.text or "").strip()


def _run_gemini_text(
    prompt: str,
    model: str = DEFAULT_AI_MODEL,
    system_instruction: str | None = None,
    use_tools: bool = False,
) -> str:
    """Call Gemini 4 via Interactions API (AI Studio key) or Vertex AI Express (AQ. key)."""
    client = get_genai_client()
    chosen = normalize_model(model)
    thinking = ALLOWED_MODELS[chosen]["thinking"]

    if is_vertex_express_key():
        cfg_kwargs: dict[str, Any] = {
            "thinking_config": types.ThinkingConfig(thinking_level=thinking.upper()),
        }
        if system_instruction:
            cfg_kwargs["system_instruction"] = system_instruction
        if use_tools:
            cfg_kwargs["tools"] = [
                types.Tool(google_search=types.GoogleSearch()),
                types.Tool(code_execution=types.ToolCodeExecution()),
            ]
        resp = client.models.generate_content(
            model=chosen,
            contents=prompt,
            config=types.GenerateContentConfig(**cfg_kwargs),
        )
        return (resp.text or "").strip()

    kwargs: dict[str, Any] = {
        "model": chosen,
        "input": prompt,
        "generation_config": {"thinking_level": thinking},
    }
    if system_instruction:
        kwargs["system_instruction"] = system_instruction
    if use_tools and chosen != "gemini-4-hydrogen":
        kwargs["tools"] = [{"type": "code_execution"}, {"type": "google_search"}]
    elif use_tools:
        kwargs["tools"] = [{"type": "code_execution"}]
    try:
        resp = client.interactions.create(**kwargs)
    except Exception:
        if "tools" in kwargs:
            # Free Tier keys do not support Google Search grounding; retry without tools
            kwargs.pop("tools", None)
            try:
                resp = client.interactions.create(**kwargs)
            except Exception:
                return _run_gemini_fast_fallback(client, prompt, system_instruction=system_instruction)
        else:
            return _run_gemini_fast_fallback(client, prompt, system_instruction=system_instruction)
    return (resp.output_text or "").strip()


WORLD_LANG_KEYWORDS = (
    "OTHR FL",
    "OTHER FL",
    "FOREIGN LANG",
    "WORLD LANG",
    "LOTE",
    "SPANISH",
    "FRENCH",
    "CHINESE",
    "MANDARIN",
    "GERMAN",
    "LATIN",
    "ASL",
    "SIGN LANG",
    "JAPANESE",
    "KOREAN",
    "ARABIC",
    "HINDI",
    "TAMIL",
    "TELUGU",
    "VIETNAMESE",
    "ITALIAN",
)


def _is_world_lang_course(course_code: str | None, course_name: str | None, subject_area: str | None = None) -> tuple[bool, int]:
    """Detect whether a course is a Foreign / World Language course (including Texas TEA OTHR FL1-4) and return (is_lang, level)."""
    code = (course_code or "").upper().strip()
    name = (course_name or "").upper().strip()
    subj = (subject_area or "").upper().strip()

    is_lang = (
        "WORLD LANG" in subj
        or "FOREIGN LANG" in subj
        or code.startswith(("FLG", "WL", "LOTE", "0399", "0341", "0342", "0343", "0344", "0345", "0346", "0347", "0348", "0349", "114"))
        or bool(re.search(r"\b(OTHR|OTHER)\s*FL\s*[1-6]?\b", name))
        or any(k in name for k in WORLD_LANG_KEYWORDS)
    )
    if not is_lang:
        return False, 0

    level = 1
    if "AP " in name or "IB " in name:
        level = 4
    else:
        m = re.search(r"(?:FL|LANG(?:UAGE)?|SPANISH|FRENCH|CHINESE|GERMAN|LATIN|ASL|JAPANESE|LEVEL)\s*([1-6]|IV|III|II|I)\b", name)
        if m:
            tok = m.group(1)
            roman = {"I": 1, "II": 2, "III": 3, "IV": 4}
            level = roman.get(tok, int(tok) if tok.isdigit() else 1)
        elif code.startswith("039960"):
            level = 4
        elif code.startswith("039934"):
            level = 3
        elif code.startswith("039933"):
            level = 2
        elif code.startswith("039932"):
            level = 1
    return True, level


def analyze_world_language_credits(courses: list[dict], current_classes: list[dict] | None = None) -> dict[str, Any]:
    """Summarize total Foreign / World Language credits and highest level across 4-year plan & active classes."""
    lang_labels: list[str] = []
    seen_keys: set[str] = set()
    total_credits = 0.0
    max_level = 0

    for c in courses:
        cname = str(c.get("course_name") or "").strip()
        ccode = str(c.get("course_code") or "").strip()
        is_wl, lvl = _is_world_lang_course(ccode, cname, c.get("subject_area"))
        if not is_wl:
            continue
        key = re.sub(r"[^A-Z0-9]", "", (ccode.split("-")[0] or cname).upper())
        cr = float(c.get("credits") or 1.0)
        if key and key in seen_keys:
            continue
        if key:
            seen_keys.add(key)
        total_credits += cr
        max_level = max(max_level, lvl)
        lang_labels.append(f"{cname} (Level {lvl}, {cr:g} cr)")

    for cl in (current_classes or []):
        cname = str(cl.get("name") or "").strip()
        ccode = str(cl.get("course_code") or "").strip()
        is_wl, lvl = _is_world_lang_course(ccode, cname)
        if not is_wl:
            continue
        key = re.sub(r"[^A-Z0-9]", "", (ccode.split("-")[0] or cname).upper())
        if key and key in seen_keys:
            continue
        if key:
            seen_keys.add(key)
        cr = float(cl.get("credits") or 0.5)
        total_credits += cr
        max_level = max(max_level, lvl)
        lang_labels.append(f"{cname} (Level {lvl}, {cr:g} cr)")

    return {
        "has_lang": total_credits > 0 or len(lang_labels) > 0,
        "has_advanced_lang": max_level >= 3 or total_credits >= 3.0,
        "credits": round(total_credits, 2),
        "max_level": max_level,
        "courses": lang_labels,
    }


def _is_false_missing_language_tip(tip: str) -> bool:
    """Return True if a tip tells the student to add/take/continue World/Foreign Language."""
    t = (tip or "").lower()
    mentions_lang = any(
        w in t
        for w in (
            "world language",
            "foreign language",
            "lote",
            "spanish",
            "french",
            "second language",
            "language credit",
            "years of a language",
            "years of language",
        )
    )
    if not mentions_lang:
        return False
    action_cue = any(
        w in t
        for w in (
            "missing",
            "lack",
            "no world",
            "no foreign",
            "add ",
            "take ",
            "include ",
            "enroll",
            "continue ",
            "complete ",
            "at least 2",
            "2-3 years",
            "2–3 years",
            "3-4 years",
            "3–4 years",
            "expects foreign",
            "expects world",
        )
    )
    return action_cue


def _college_specific_gap_tips(
    target_college: str,
    endorsement: str,
    courses: list[dict],
    activities: list[dict],
    current_classes: list[dict] | None = None,
    weighted_gpa: float | None = None,
) -> dict[str, list[str]]:
    """Build personalized college-fit Do/Skip guidance by comparing target college expectations vs student gaps."""
    college = (target_college or "Your Target College").strip()
    cl = college.lower()

    all_course_names = " | ".join(
        [f"{c.get('course_name', '')} ({c.get('tier', '')})" for c in courses]
        + [f"{c.get('name', '')} ({c.get('tier', '')})" for c in (current_classes or [])]
    ).upper()

    wl_info = analyze_world_language_credits(courses, current_classes)
    has_calc = any(k in all_course_names for k in ("CALCULUS", "CALC AB", "CALC BC"))
    has_lang = wl_info["has_lang"]
    has_lang_ap = wl_info["has_advanced_lang"]
    has_physics = "PHYSICS" in all_course_names
    has_chem = "CHEMISTRY" in all_course_names
    ap_count = sum(1 for c in courses if (c.get("tier") or "").upper() == "AP")
    has_leadership = any(
        any(w in f"{a.get('name', '')} {a.get('role', '')}".lower() for w in ("captain", "president", "lead", "officer", "founder", "chair", "director", "section"))
        for a in activities
    )

    do_tips: list[str] = []
    skip_tips: list[str] = []

    # 1. College-specific admissions priorities
    if "michigan" in cl or "umich" in cl:
        do_tips.append(
            f"Target high SAT/ACT scores and strong AP/Adv rigor, as {college} values academic depth and testing even when test-optional."
        )
        skip_tips.append(
            f"Stop worrying about tracking demonstrated interest, as {college} does not factor it into admissions decisions."
        )
    elif "ut austin" in cl or "texas at austin" in cl or cl == "ut":
        do_tips.append(
            f"Keep your weighted GPA and core grades as high as possible for Texas Top 5–6% auto-admit and {college} major-fit review."
        )
        skip_tips.append(
            f"Do not pick random electives outside your intended major — {college} admits directly by major and looks for clear academic alignment."
        )
    elif "a&m" in cl or "tamu" in cl:
        do_tips.append(
            f"Build strong math and science foundations (Calculus + Physics/Chemistry) to prepare for {college}'s competitive major entry (ETAM)."
        )
        skip_tips.append(
            f"Do not overload on unrelated electives at the expense of keeping your core STEM grades high for {college}."
        )
    elif any(k in cl for k in ("mit", "stanford", "harvard", "princeton", "yale", "caltech", "rice", "berkeley", "cmu", "georgia tech")):
        do_tips.append(
            f"Pair top-tier AP rigor in your {endorsement or 'target'} track with a standout, measurable project, research, or state/national competition for {college}."
        )
        skip_tips.append(
            f"Skip padding your resume with passive club memberships — {college} looks for deep, verifiable impact rather than long club lists."
        )
    else:
        do_tips.append(
            f"Align your 11th–12th grade AP selections and essays directly with what {college} values most in your {endorsement or 'chosen'} track."
        )
        skip_tips.append(
            f"Avoid taking unchallenging filler classes in senior year when {college} evaluates your upward rigor trend."
        )

    # 2. Specific gaps detected from student's actual 4-year plan & classes
    if not has_calc:
        do_tips.append(
            f"Map your 4-year math track through AP Calculus AB/BC or Precalculus+AP Stats — {college} expects 4 full years of progressive math."
        )
    if not has_lang:
        do_tips.append(
            f"Add at least 2–3 years of a World Language (e.g., Spanish I–III) to your 4-year plan, since {college} expects foreign language credits that are currently missing."
        )
    elif not has_lang_ap:
        do_tips.append(
            f"Continue your World Language through Level 3 or AP rather than stopping early to strengthen your {college} academic profile."
        )

    if not has_physics or not has_chem:
        missing_sci = "AP Chemistry" if not has_chem else "AP Physics"
        do_tips.append(
            f"Include {missing_sci} in your 11th/12th grade requests so your transcript covers Biology, Chemistry, and Physics for {college}."
        )

    # 3. Extracurricular & leadership gap analysis
    if not activities:
        do_tips.append(
            f"Log 2–3 core extracurriculars (such as Band/Percussion, Debate, or CS/Robotics) and aim for a leadership role to show {college} sustained commitment."
        )
        skip_tips.append(
            "Do not wait until junior year to start tracking your clubs, hours, and leadership impact."
        )
    elif not has_leadership:
        top_act = activities[0].get("name", "your main activity")
        do_tips.append(
            f"Pursue a leadership, captain, or officer role in {top_act} to demonstrate initiative and impact to {college}."
        )
        skip_tips.append(
            "Drop low-impact activities so you can go deeper on leadership and measurable outcomes in your top 2–3 commitments."
        )
    else:
        skip_tips.append(
            "Drop low-impact extracurriculars to focus deeply on leadership and sustained growth within your core activities."
        )

    if ap_count < 4:
        do_tips.append(
            f"Gradually build toward 4–6+ AP courses across 10th–12th grade in your strongest subjects to match competitive {college} applicants."
        )

    if weighted_gpa is not None and weighted_gpa > 0:
        do_tips.append(
            f"Build on your current {weighted_gpa:.2f} weighted GPA by keeping core assessment grades consistent each quarter."
        )

    # Deduplicate and cap cleanly
    return {"do": do_tips[:5], "skip": skip_tips[:3]}


_US_STATE_ABBR: dict[str, str] = {
    "alabama": "AL", "alaska": "AK", "arizona": "AZ", "arkansas": "AR", "california": "CA",
    "colorado": "CO", "connecticut": "CT", "delaware": "DE", "district of columbia": "DC",
    "florida": "FL", "georgia": "GA", "hawaii": "HI", "idaho": "ID", "illinois": "IL",
    "indiana": "IN", "iowa": "IA", "kansas": "KS", "kentucky": "KY", "louisiana": "LA",
    "maine": "ME", "maryland": "MD", "massachusetts": "MA", "michigan": "MI", "minnesota": "MN",
    "mississippi": "MS", "missouri": "MO", "montana": "MT", "nebraska": "NE", "nevada": "NV",
    "new hampshire": "NH", "new jersey": "NJ", "new mexico": "NM", "new york": "NY",
    "north carolina": "NC", "north dakota": "ND", "ohio": "OH", "oklahoma": "OK", "oregon": "OR",
    "pennsylvania": "PA", "rhode island": "RI", "south carolina": "SC", "south dakota": "SD",
    "tennessee": "TN", "texas": "TX", "utah": "UT", "vermont": "VT", "virginia": "VA",
    "washington": "WA", "west virginia": "WV", "wisconsin": "WI", "wyoming": "WY",
    "puerto rico": "PR",
}


def _format_college_location(city: str, state: str, country: str) -> str:
    c = (city or "").strip()
    s = (state or "").strip()
    co = (country or "").strip()
    s_abbr = _US_STATE_ABBR.get(s.lower(), s)
    if co.upper() in ("US", "USA", "UNITED STATES", ""):
        parts = [p for p in (c, s_abbr) if p]
        return ", ".join(parts)
    parts = [p for p in (c, s_abbr if s_abbr and s_abbr.lower() != c.lower() else "", co) if p]
    return ", ".join(parts)


def _finalize_college_results(items: list[dict[str, Any]], source: str, limit: int) -> dict[str, Any]:
    deduped: list[dict[str, Any]] = []
    seen_keys: set[tuple[str, str]] = set()
    name_counts: dict[str, int] = {}

    for raw in items:
        name = str(raw.get("name") or "").strip()
        if not name:
            continue
        city = str(raw.get("city") or "").strip()
        state = str(raw.get("state") or "").strip()
        country = str(raw.get("country") or "US").strip()
        location = str(raw.get("location") or "").strip() or _format_college_location(city, state, country)
        key = (name.lower(), location.lower())
        if key in seen_keys:
            continue
        seen_keys.add(key)
        base_norm = re.sub(r"[^a-z0-9]+", " ", name.lower()).strip()
        name_counts[base_norm] = name_counts.get(base_norm, 0) + 1
        deduped.append({
            "name": name,
            "city": city,
            "state": _US_STATE_ABBR.get(state.lower(), state),
            "country": country,
            "location": location,
            "website": str(raw.get("website") or "").strip(),
            "note": str(raw.get("note") or "").strip(),
            "display_value": f"{name} ({location})" if location else name,
        })
        if len(deduped) >= limit:
            break

    has_multiple = len(deduped) > 1
    has_same_name = any(cnt > 1 for cnt in name_counts.values())
    for item in deduped:
        base_norm = re.sub(r"[^a-z0-9]+", " ", item["name"].lower()).strip()
        item["is_ambiguous"] = has_same_name or name_counts.get(base_norm, 0) > 1 or has_multiple

    return {
        "source": source,
        "has_multiple": has_multiple,
        "colleges": deduped,
    }


def search_colleges_with_google(query: str, limit: int = 8) -> dict[str, Any]:
    """Search colleges using Gemini Google Search grounding, with instant higher-ed directory fallback."""
    q = (query or "").strip()
    if len(q) < 2:
        return {"source": "none", "has_multiple": False, "colleges": []}

    # 1. Primary: Google Search grounding via Gemini
    try:
        client = get_genai_client()
        prompt = (
            f"Use Google Search to find real colleges and universities matching the search query: \"{q}\".\n"
            f"Return up to {limit} distinct accredited colleges/universities (do NOT include K-12 schools or departments).\n"
            "IMPORTANT: If multiple campuses or different colleges share a similar or identical name "
            "(for example, University of Miami in Coral Gables, FL vs. Miami University in Oxford, OH, "
            "or multiple campuses of Texas A&M / UT / Loyola / St. Mary's), include ALL major matches with their exact city and state/country so the student can pinpoint the exact campus.\n"
            "Return ONLY a valid JSON array with no markdown fences:\n"
            '[{"name":"Official College Name","city":"City","state":"ST","country":"US","website":"https://...","note":"Public/Private · brief campus distinction"}]'
        )
        if is_vertex_express_key():
            resp = client.models.generate_content(
                model=normalize_model(DEFAULT_AI_MODEL),
                contents=prompt,
                config=types.GenerateContentConfig(
                    tools=[types.Tool(google_search=types.GoogleSearch())],
                    temperature=0.1,
                ),
            )
            raw_text = (resp.text or "").strip()
        else:
            resp = client.interactions.create(
                model="gemini-3.5-flash",
                input=prompt,
                tools=[{"type": "google_search"}],
            )
            raw_text = (resp.output_text or "").strip()

        raw_text = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_text, flags=re.I).strip()
        m = re.search(r"\[.*\]", raw_text, re.S)
        if m:
            parsed = json.loads(m.group(0))
            if isinstance(parsed, list) and parsed:
                return _finalize_college_results(parsed, source="google_search", limit=limit)
    except Exception:
        pass

    # 2. Fallback A: Live OpenAlex higher-education institution registry (prominence-ranked, polite pool headers)
    polite_headers = {"User-Agent": "ScholarAim/1.0 (https://scholaraim.app; mailto:support@scholaraim.app)"}
    bad_terms = (
        "public school", "school district", "high school", "elementary",
        "middle school", "unified school", "independent school district",
        "glee club", "university system", "materials institute", "frost institute",
        "alumni", "athletics", "hospital", "medical center",
    )
    good_terms = (
        "university", "college", "institute of technology", "polytechnic",
        "academy", "school of", "conservatory", "seminary", "institut",
    )
    q_low = q.lower()
    prefer_us = not any(
        k in q_low for k in ("uk", "london", "canada", "toronto", "oxford", "cambridge", "india", "australia", "germany", "france")
    )

    try:
        resp = httpx.get(
            "https://api.openalex.org/institutions",
            params={"search": q, "filter": "type:education", "per-page": max(15, limit * 2), "mailto": "support@scholaraim.app"},
            headers=polite_headers,
            timeout=8.0,
        )
        if resp.status_code == 200:
            raw_items = resp.json().get("results") or []
            filtered: list[dict[str, Any]] = []
            for item in raw_items:
                name = str(item.get("display_name") or "").strip()
                low = name.lower()
                if not name or any(b in low for b in bad_terms):
                    continue
                if not any(g in low for g in good_terms):
                    continue
                geo = item.get("geo") or {}
                country = str(geo.get("country_code") or "US").strip()
                city = str(geo.get("city") or "").strip()
                state = str(geo.get("region") or "").strip()
                filtered.append({
                    "name": name,
                    "city": city,
                    "state": state,
                    "country": country,
                    "website": str(item.get("homepage_url") or "").strip(),
                    "note": "US Institution" if country == "US" else f"International ({geo.get('country') or country})",
                })
            if prefer_us:
                filtered.sort(key=lambda x: 0 if x["country"] == "US" else 1)
            if filtered:
                return _finalize_college_results(filtered, source="higher_ed_directory", limit=limit)
    except Exception:
        pass

    # 3. Fallback B: ROR v2 global higher-education registry (works reliably from Cloud Run IPs)
    try:
        resp = httpx.get(
            "https://api.ror.org/v2/organizations",
            params={"query": q, "filter": "types:education"},
            headers=polite_headers,
            timeout=8.0,
        )
        if resp.status_code == 200:
            raw_items = resp.json().get("items") or []
            q_tokens = [t for t in re.split(r"\s+", q_low) if len(t) >= 2]
            filtered_ror: list[tuple[int, dict[str, Any]]] = []
            for item in raw_items:
                names = item.get("names") or []
                disp = next((n.get("value") for n in names if "ror_display" in (n.get("types") or [])), None)
                name = str(disp or (names[0].get("value") if names else "") or "").strip()
                low = name.lower()
                if not name or any(b in low for b in bad_terms):
                    continue
                if not any(g in low for g in good_terms):
                    continue
                loc = ((item.get("locations") or [{}])[0].get("geonames_details") or {})
                country = str(loc.get("country_code") or "US").strip()
                city = str(loc.get("name") or "").strip()
                state = str(loc.get("country_subdivision_name") or "").strip()
                links = [l.get("value") for l in (item.get("links") or []) if l.get("type") == "website" and l.get("value")]
                website = str(links[0]) if links else ""
                score = 0
                if prefer_us and country == "US":
                    score += 20
                if q_low in low:
                    score += 15
                score += sum(5 for t in q_tokens if t in low)
                if "university" in low:
                    score += 6
                if website:
                    score += 3
                filtered_ror.append((
                    score,
                    {
                        "name": name,
                        "city": city,
                        "state": state,
                        "country": country,
                        "website": website,
                        "note": "US Institution" if country == "US" else f"International ({loc.get('country_name') or country})",
                    },
                ))
            filtered_ror.sort(key=lambda pair: -pair[0])
            if filtered_ror:
                return _finalize_college_results([x for _, x in filtered_ror], source="higher_ed_directory", limit=limit)
    except Exception:
        pass

    return {"source": "none", "has_multiple": False, "colleges": []}


def generate_college_fit_tips(
    target_college: str,
    endorsement: str,
    courses: list[dict],
    activities: list[dict],
    current_classes: list[dict] | None = None,
    weighted_gpa: float | None = None,
) -> dict[str, list[str]]:
    """Generate personalized college fit tips ('Do' and 'Skip') comparing target college expectations vs student gaps."""
    wl_info = analyze_world_language_credits(courses, current_classes)
    fallback = _college_specific_gap_tips(
        target_college=target_college,
        endorsement=endorsement,
        courses=courses,
        activities=activities,
        current_classes=current_classes,
        weighted_gpa=weighted_gpa,
    )

    try:
        client = get_genai_client()

        formatted_courses: list[str] = []
        for c in courses[:60]:
            cname = str(c.get("course_name") or "")
            ccode = str(c.get("course_code") or "")
            is_wl, lvl = _is_world_lang_course(ccode, cname, c.get("subject_area"))
            wl_tag = f" [World Language Level {lvl}, {c.get('credits', 1)} cr]" if is_wl else f" [{c.get('credits', 1)} cr]"
            formatted_courses.append(
                f"Grade {c.get('grade_level', '?')}: {cname}{wl_tag} ({c.get('tier', 'Reg')}, {c.get('status', '')})"
            )
        courses_summary = ", ".join(formatted_courses)
        current_summary = ", ".join(
            [f"{c.get('name')} ({c.get('tier', 'Reg')}, {c.get('percent')}%)" for c in (current_classes or [])]
        )
        activities_summary = ", ".join(
            [f"{a.get('name')} ({a.get('role') or 'Member'}, {a.get('hours_per_week', 2)} hrs/wk)" for a in activities]
        )
        wl_summary = (
            f"{wl_info['credits']:g} credits completed/planned through Level {wl_info['max_level']}: {', '.join(wl_info['courses'])}"
            if wl_info["has_lang"]
            else "0 credits"
        )

        try:
            from .fisd_catalog import build_catalog_prompt_context
            fisd_catalog_context = build_catalog_prompt_context(grade_level=9, endorsement=endorsement)
        except Exception:
            fisd_catalog_context = ""

        prompt = f"""
You are an expert high school college admissions advisor specializing in Frisco ISD (Texas).
Target University: {target_college}
Endorsement / Track: {endorsement}
Current Weighted GPA: {weighted_gpa if weighted_gpa is not None else 'N/A'}
Current Year Classes: {current_summary or 'Not specified'}
4-Year Plan & Completed Credits: {courses_summary or 'Not specified'}
Verified World / Foreign Language Credits: {wl_summary}
Extracurriculars & Leadership: {activities_summary or 'None logged yet'}

{fisd_catalog_context}

CRITICAL FRISCO ISD CATALOG & TRANSCRIPT RULES (MUST FOLLOW):
- On Texas / Frisco ISD transcripts, 'OTHR FL1', 'OTHR FL2', 'OTHR FL3', and 'OTHR FL4' (codes 03993200–03996000, Other Foreign Language I–IV) ARE official high school Foreign / World Language credits (Levels 1 through 4 = 4 full years / 4.0 credits of World Language).
- If Verified World / Foreign Language Credits shows 3.0+ credits or Level 3–4 (such as OTHR FL1–FL4), the student has ALREADY fulfilled 4 years of World Language. DO NOT suggest adding, taking, or continuing a World Language or Foreign Language, and NEVER say foreign language credits are missing!
- Whenever you recommend specific high school classes to take next, ONLY recommend real Frisco ISD 2026–2027 / 2027–2028 catalog courses from the official list above (using their exact FISD names and accurate GPA tiers: e.g., Multivariable Calculus and Computer Science 3 Adv are weighted 6.0; ISM and Academic Decathlon are 5.5).

Analyze:
1) What {target_college} specifically looks for (coursework expectations, testing/demonstrated interest policies, major alignment, leadership).
2) What this student specifically LACKS or should strengthen based on their actual courses and activities above (excluding World Language if already fulfilled).

Return strictly a valid JSON object with no markdown formatting:
{{
  "do": ["4 to 5 specific, personalized action items referencing their actual courses/gaps, exact Frisco ISD catalog courses, and {target_college}"],
  "skip": ["3 specific things to avoid or skip for {target_college}"]
}}
"""

        text = _run_gemini_text(prompt, model=DEFAULT_AI_MODEL, use_tools=True)
        if text.startswith("```json"):
            text = text[7:]
        if text.startswith("```"):
            text = text[3:]
        if text.endswith("```"):
            text = text[:-3]
        text = text.strip()

        data = json.loads(text)
        do_list = list(data.get("do") or [])
        skip_list = list(data.get("skip") or [])

        if wl_info["has_advanced_lang"]:
            do_list = [t for t in do_list if not _is_false_missing_language_tip(t)]
            skip_list = [t for t in skip_list if not _is_false_missing_language_tip(t)]
            for fb_tip in fallback["do"]:
                if len(do_list) >= 4:
                    break
                if fb_tip not in do_list:
                    do_list.append(fb_tip)

        return {
            "do": do_list or fallback["do"],
            "skip": skip_list or fallback["skip"],
        }
    except Exception as exc:
        print(f"[AI Advisor Notice] Using personalized gap-analysis advisor: {exc}")
        return fallback


def _detect_subject_and_unit(
    student_message: str,
    assignment_context: str = "",
    history: list[dict] | None = None,
    student_classes: list[dict] | None = None,
    student_assignments: list[dict] | None = None,
    selected_assignment: dict | None = None,
) -> dict[str, Any]:
    """Infer subject and unit/test topic from picked assignment, HAC classes/assignments, and chat text."""
    classes = student_classes or []
    assignments = student_assignments or []
    class_by_id = {c["id"]: c["name"] for c in classes if c.get("id") is not None}

    detected_subject: str | None = None
    detected_unit: str | None = None

    # 1. Direct match from picked assignment
    if selected_assignment:
        cid = selected_assignment.get("class_id")
        if cid in class_by_id:
            detected_subject = class_by_id[cid]
        title = (selected_assignment.get("title") or "").strip().rstrip("*").strip()
        if title:
            detected_unit = title

    # Combine current message + recent user messages + assignment_context for detection
    user_history_text = " ".join(
        str(m.get("content") or "")
        for m in (history or [])[-8:]
        if m.get("role") == "user"
    )
    combined = f"{assignment_context} {student_message} {user_history_text}".strip()
    cl = combined.lower()

    # 2. Match subject against student's HAC classes or standard high school subject keywords
    subject_keywords: list[tuple[str, tuple[str, ...]]] = [
        ("Biology", ("bio", "cell", "mitosis", "meiosis", "dna", "rna", "atp", "enzyme", "photosynthesis", "respiration", "signal transduction", "homeostasis", "genetics", "osmosis")),
        ("Geometry", ("geom", "triangle", "pythagorean", "polygon", "angle", "congruen", "similar", "hypotenuse", "transversal", "circle", "proof", "sine", "cosine", "tangent")),
        ("Algebra / Math", ("algebra", "quadratic", "equation", "linear", "polynomial", "slope", "parabola", "factor", "derivative", "integral", "calculus", "logarithm", "math")),
        ("Computer Science", ("computer science", "csp", "python", "java", "function", "procedure", "loop", "recursion", "binary", "algorithm", "array", "dictionary", "tcp", "dns", "boolean", "code")),
        ("Human Geography", ("human geo", "geography", "gerrymandering", "devolution", "superimposed", "antecedent", "relic boundary", "stateless nation", "supranational", "chokepoint", "population pyramid", "demographic")),
        ("English / Humanities", ("english", "humanities", "essay", "thesis", "rhetoric", "poem", "shakespeare", "literature", "grammar", "metaphor", "theme", "paragraph")),
        ("Debate", ("debate", "argument", "rebuttal", "affirmative", "negative", "contention", "cross-examination")),
        ("Chemistry", ("chem", "stoichiometry", "molarity", "mole", "covalent", "ionic", "electron", "periodic table", "ph ", "titration")),
        ("Physics", ("physics", "velocity", "acceleration", "newton", "force", "momentum", "kinematics", "voltage", "circuit", "wavelength")),
        ("History", ("history", "world war", "revolution", "constitution", "empire", "treaty", "cold war", "civil war")),
    ]

    if not detected_subject:
        # Check direct mention of student's actual HAC class name first
        for c in classes:
            cname = (c.get("name") or "").strip()
            clean_c = re.sub(r"\b(S1|S2|YR\s*1|ADV|AP)\b", "", cname, flags=re.IGNORECASE).strip().lower()
            if cname.lower() in cl or (len(clean_c) >= 4 and clean_c in cl):
                detected_subject = cname
                break

    if not detected_subject:
        for subj_label, kws in subject_keywords:
            if any(kw in cl for kw in kws):
                # Map to the student's actual HAC class if they are enrolled in one
                matched_hac = next(
                    (c["name"] for c in classes if subj_label.split("/")[0].strip().lower() in (c.get("name") or "").lower()),
                    None,
                )
                detected_subject = matched_hac or subj_label
                break

    # 3. Detect Unit / Chapter / Test Topic from explicit phrasing or student's HAC assignments
    if not detected_unit:
        unit_m = re.search(
            r"\b((?:unit|chapter|ch\.?|module|lesson|section|topic)\s*[0-9]+(?:\.[0-9]+)?(?:\s*[:\-–]\s*[A-Za-z0-9 &/()]{2,50})?)",
            combined,
            re.IGNORECASE,
        )
        if unit_m:
            detected_unit = unit_m.group(1).strip()

    if not detected_unit and detected_subject:
        # Try matching student's HAC assignments for this subject by shared keywords
        subj_lower = detected_subject.lower()
        msg_tokens = {w for w in re.findall(r"[a-z]{4,}", student_message.lower()) if w not in ("help", "with", "this", "what", "test", "quiz", "unit", "study", "need", "work", "please", "about")}
        for a in assignments:
            a_cls = (class_by_id.get(a.get("class_id")) or "").lower()
            if subj_lower not in a_cls and a_cls not in subj_lower:
                continue
            a_title = (a.get("title") or "").strip().rstrip("*").strip()
            a_tokens = set(re.findall(r"[a-z]{4,}", a_title.lower()))
            if msg_tokens and (msg_tokens & a_tokens):
                detected_unit = a_title
                break

    # Check if student gave a concrete problem / question vs a broad opener
    msg_clean = student_message.strip().lower()
    broad_openers = (
        "hi", "hello", "hey", "help", "help me", "help me study", "i need help",
        "can you help me", "study", "i have a test", "test prep", "quiz prep",
    )
    has_specific_task = (
        len(msg_clean) >= 24
        or any(ch in msg_clean for ch in ("=", "?", "+", "/", "*", "^"))
        or (msg_clean not in broad_openers and len(msg_clean.split()) >= 5)
    )

    return {
        "subject": detected_subject,
        "unit_topic": detected_unit,
        "has_specific_task": has_specific_task,
    }


def _extract_source_grounded_fallback(
    *,
    student_message: str,
    subject: str | None,
    unit_topic: str | None,
    user_sources: list[dict[str, Any]],
    supabase_sources: list[dict[str, Any]],
    has_prior_turns: bool,
    is_work_check_mode: bool,
    image_base64: str | None,
) -> str:
    """When live Gemini is unavailable (e.g. quota/credits), serve structured grounded excerpts ONLY from attached + Supabase sources."""
    all_sources = [
        ("Your Source", s) for s in user_sources
    ] + [
        ("Supabase AP Bank", s) for s in supabase_sources
    ]
    subj_line = f"**Course / Subject:** {subject}" if subject else "**Course / Subject:** Not identified yet — tell me which class you're studying!"
    unit_line = f"**Unit / Topic:** {unit_topic}" if unit_topic else "**Unit / Topic:** Tell me which unit or exam topic we're focusing on."

    low_msg = student_message.strip().lower()
    broad_openers = {"hi", "hello", "hey", "help", "help me", "start", "study", "let's study", "lets study", "yo", "sup"}
    if not has_prior_turns and (low_msg in broad_openers or len(low_msg) < 10) and not image_base64:
        return (
            f"Hey! I'm your **ScholarAim Study Assistant**.\n\n"
            f"{subj_line}\n{unit_line}\n"
            f"**Loaded Knowledge:** {len(user_sources)} uploaded source(s) in this thread · {len(supabase_sources)} verified Supabase AP source(s)\n\n"
            "What would you like to work on today? You can ask me for **study notes, concept explanations, FRQ/exam tips, or a review guide** (strictly grounded in your attached sources + Supabase AP guides), "
            "or attach a **📷 Photo** / click **🔍 Check My Work** to verify your solution."
        )

    if is_work_check_mode:
        return (
            f"{subj_line}\n{unit_line}\n\n"
            "📷 **Work-Check Mode detected**, but live Gemini AI generation is currently paused (AI Studio credits depleted). "
            "Once your `gemini-api-key` credits are active, I'll verify every step of your photo/solution directly!"
        )

    if not all_sources:
        return (
            f"{subj_line}\n{unit_line}\n\n"
            "🔒 **Strict Source-Only Mode:** I don't have any attached notes/PDFs/Drive files in this thread or matching Supabase AP sources for this topic yet.\n"
            "Click **+ Add Source** above to upload a **PDF, Google Drive doc, YouTube video, website, or teacher notes**, or name your thread with an AP subject (like *AP Biology Unit 4* or *AP Human Geography DTM*) so I can pull verified guides from your Supabase AP Bank."
        )

    # Keyword-score paragraphs strictly from user sources + Supabase sources
    q_words = [
        w for w in re.split(r"[^a-z0-9]+", f"{student_message} {unit_topic or ''}".lower())
        if len(w) >= 3 and w not in ("the", "and", "for", "with", "what", "how", "help", "notes", "about", "explain", "study", "this", "that", "from", "give", "can", "you")
    ]
    ranked: list[tuple[int, str, str, str]] = []
    for origin, src in all_sources:
        title = str(src.get("title") or "Source").strip()
        content = str(src.get("content") or "").strip()
        if not content:
            continue
        chunks = [c.strip() for c in re.split(r"\n{2,}", content) if len(c.strip()) >= 30]
        if not chunks:
            chunks = [content[:600]]
        for ch in chunks:
            ch_low = ch.lower()
            score = sum(3 for w in q_words if w in ch_low) + (2 if origin == "Your Source" else 1)
            ranked.append((score, origin, title, ch[:520]))

    ranked.sort(key=lambda x: -x[0])
    top_hits = ranked[:3]
    bullets = "\n\n".join(
        f"• **[{origin}: {title}]**\n  {snippet}" for _, origin, title, snippet in top_hits
    )
    return (
        f"{subj_line}\n{unit_line}\n"
        f"🔒 *Grounded strictly in {len(user_sources)} thread source(s) + {len(supabase_sources)} Supabase AP source(s):*\n\n"
        f"{bullets}\n\n"
        "_Ask a follow-up question or attach more notes/PDFs/Drive docs via **+ Add Source** to expand this thread's knowledge base._"
    )


def tutor_problem_step(
    student_message: str,
    assignment_context: str = "",
    action_type: str = "ask",
    history: list[dict] | None = None,
    previous_interaction_id: str | None = None,
    image_base64: str | None = None,
    image_mime: str = "image/png",
    model: str = DEFAULT_AI_MODEL,
    sources: list[dict] | None = None,
    supabase_sources: list[dict] | None = None,
    thread_info: dict[str, Any] | None = None,
    student_classes: list[dict] | None = None,
    student_assignments: list[dict] | None = None,
    selected_assignment: dict | None = None,
    student_attendance: list[dict] | None = None,
) -> dict[str, Any]:
    """Gemini-class AI Study Assistant with NotebookLM strict source grounding:
    - Default (study help, notes, explanations, feedback): strictly grounded ONLY in
      (1) student's attached thread sources AND (2) verified Supabase AP sources.
    - Verification Mode (ONLY when photo attached OR action_type=='check' / Check My Work):
      unlocks full Gemini generative reasoning + vision + code execution to verify work.
    """
    chosen = normalize_model(DEFAULT_AI_MODEL)
    thinking = ALLOWED_MODELS[chosen]["thinking"]
    user_sources = list(sources or [])
    supa_sources = list(supabase_sources or [])
    t_info = thread_info or {}

    detection = _detect_subject_and_unit(
        student_message=student_message,
        assignment_context=assignment_context or t_info.get("title") or "",
        history=history,
        student_classes=student_classes,
        student_assignments=student_assignments,
        selected_assignment=selected_assignment,
    )
    detected_subject = t_info.get("detected_subject") or detection["subject"]
    if detected_subject == "General Coursework" and detection["subject"]:
        detected_subject = detection["subject"]
    detected_unit = t_info.get("detected_unit") or detection["unit_topic"]
    if detected_unit == "General Study" and detection["unit_topic"]:
        detected_unit = detection["unit_topic"]

    has_prior_turns = bool(history)
    low_msg = student_message.lower()
    is_work_check_mode = (
        bool(image_base64)
        or action_type == "check"
        or any(
            phrase in low_msg
            for phrase in (
                "check my work",
                "check this work",
                "is my answer right",
                "is this right",
                "is this correct",
                "did i get this right",
                "did i do this right",
                "grade my work",
                "grade my answer",
                "verify my solution",
                "check my photo",
            )
        )
    )

    # Build clearly separated source blocks (User's Thread Sources + Verified Supabase AP Sources)
    user_src_parts = [
        f"[User Source {i}: {s.get('title', 'Uploaded Notes')} ({s.get('source_type', 'notes')})]\n{str(s.get('content') or '').strip()[:4500]}"
        for i, s in enumerate(user_sources[:8], start=1)
        if str(s.get("content") or "").strip()
    ]
    supa_src_parts = [
        f"[Supabase AP Source {i}: {s.get('title', 'AP CED Guide')}]\n{str(s.get('content') or '').strip()[:4000]}"
        for i, s in enumerate(supa_sources[:6], start=1)
        if str(s.get("content") or "").strip()
    ]
    all_source_blocks = "\n\n".join(user_src_parts + supa_src_parts)
    total_sources_count = len(user_src_parts) + len(supa_src_parts)

    classes_summary = ", ".join(c.get("name", "") for c in (student_classes or []) if c.get("name"))
    upcoming_topics = ", ".join(
        f"{a.get('title', '').rstrip('*').strip()}"
        for a in (student_assignments or [])[:15]
        if a.get("title")
    )
    attendance_rows = student_attendance or []
    attendance_summary_line = (
        "; ".join(
            f"{a.get('event_date')} ({a.get('category')})"
            for a in attendance_rows[:25]
        )
        if attendance_rows
        else "No attendance incidents synced yet."
    )

    try:
        client = get_genai_client()

        if is_work_check_mode:
            mode_policy = (
                "ACTIVE MODE: WORK-CHECK & PHOTO VERIFICATION MODE.\n"
                "- Because the student attached a photo or asked to check their work, you MAY use full generative AI reasoning, vision, and code execution to verify whether their steps and answer are correct.\n"
                "- Still check any attached user sources or Supabase AP scoring guidelines provided below so your rubric/terminology matches their class.\n"
                "- Walk through what they did right, pinpoint the exact step where any error occurs, and clearly explain the fix."
            )
        else:
            mode_policy = (
                "ACTIVE MODE: STRICT SOURCE-GROUNDED STUDY ASSISTANT (NOTEBOOKLM MODE).\n"
                "- Talk naturally and helpfully like Gemini — warm, intelligent, clear, and deeply course-specific (never robotic or generic).\n"
                "- If this is a broad opener (e.g., 'hi', 'help me study'), greet them naturally, confirm the identified Course/Subject and Unit/Topic, ask broadly what they want to work on today (study notes, concept breakdown, exam prep, vocab, practice strategy), and mention the loaded sources.\n"
                "- CRITICAL GROUNDING RULE (NON-NEGOTIABLE): When giving notes, explanations, study guides, definitions, or feedback in this mode, you MUST use ONLY the facts, frameworks, vocabulary, and rubric details present in:\n"
                "  (a) The student's attached thread sources (PDFs, Google Drive Docs/Slides, YouTube transcripts, websites, notes), AND\n"
                "  (b) The verified Supabase AP Bank sources provided in the KNOWLEDGE BASE block below.\n"
                "- Cite source titles inline like `[Source: Title]` whenever you state key facts, definitions, or rubric points.\n"
                "- NEVER invent facts or pull in outside general knowledge that isn't supported by the sources below! If a student asks about a concept or detail that is NOT in their attached sources or the Supabase AP sources, explicitly tell them: 'That topic isn't covered in your attached sources or the loaded Supabase AP guides yet — upload your teacher's notes, PDF, or Google Drive doc in + Add Source and I'll build notes from it!'"
            )

        system_instruction = (
            "You are ScholarAim AI — a powerful, conversational Gemini-style study assistant built specifically for Frisco ISD high school & AP students.\n"
            f"{mode_policy}\n\n"
            "PORTAL KNOWLEDGE:\n"
            "- Attendance comes from HAC -> Attendance -> Month View (Yellow=Excused, Red=Unexcused, Blue=Tardy, Brown=Leaving Early, Green=Present/School Related).\n"
            "- On Frisco ISD transcripts, 'OTHR FL1'–'OTHR FL4' are fulfilled World Language credits (4 years completed).\n"
            "- Always tailor explanations specifically to the student's actual AP/Honors course (e.g. AP Biology, AP Human Geography, AP CSP, Geometry Adv, GT Humanities) rather than giving generic advice."
        )

        context_lines = [
            f"Active Study Thread Name: {t_info.get('title') or assignment_context or 'Untitled Thread'}",
            f"Identified Course / Subject: {detected_subject or 'Unknown — ask student what class/topic they are studying'}",
            f"Identified Unit / Topic: {detected_unit or 'Unknown — ask student what unit/topic they need help with'}",
            f"Student's Enrolled Classes: {classes_summary or 'Unknown'}",
            f"Upcoming HAC/Canvas Topics: {upcoming_topics or 'None'}",
            f"Attached User Sources: {len(user_src_parts)} | Verified Supabase AP Sources: {len(supa_src_parts)}",
            f"Synced HAC Attendance Records ({len(attendance_rows)}): {attendance_summary_line}",
        ]
        if all_source_blocks:
            context_lines.append(
                "\n--- AUTHORIZED KNOWLEDGE BASE (USER THREAD SOURCES + SUPABASE AP SOURCES) ---\n"
                f"{all_source_blocks}\n"
                "--- END AUTHORIZED KNOWLEDGE BASE ---"
            )
        else:
            context_lines.append(
                "\n--- AUTHORIZED KNOWLEDGE BASE: EMPTY (0 user sources and 0 Supabase AP sources matched) ---"
            )
        context_header = "\n".join(context_lines)

        if action_type == "hint":
            prompt = (
                f"{context_header}\n\n"
                f"Student asks for a hint on: {student_message}\n"
                "Give a clear, course-specific guiding hint grounded strictly in the Authorized Knowledge Base above without spoiling the whole answer."
            )
        elif is_work_check_mode:
            prompt = (
                f"{context_header}\n\n"
                f"Student's work/photo to check: {student_message}\n"
                "Verify every step carefully using your full reasoning/vision capabilities, confirm what is right, and clearly guide them through fixing any mistakes."
            )
        else:
            prompt = (
                f"{context_header}\n\n"
                f"Student: {student_message}\n"
                "Respond naturally like a sharp, course-specific AI assistant. Remember: for notes, explanations, and feedback, stay 100% grounded in the Authorized Knowledge Base above and cite `[Source: ...]`."
            )

        if is_vertex_express_key():
            contents: list[Any] = []
            for turn in (history or [])[-12:]:
                role = "model" if turn.get("role") == "assistant" else "user"
                contents.append(types.Content(role=role, parts=[types.Part.from_text(text=str(turn.get("content") or ""))]))
            cur_parts: list[Any] = [types.Part.from_text(text=prompt)]
            if image_base64:
                clean_b64 = image_base64.split(",", 1)[-1].strip()
                cur_parts.append(
                    types.Part.from_bytes(
                        data=base64.b64decode(clean_b64),
                        mime_type=image_mime or "image/png",
                    )
                )
            contents.append(types.Content(role="user", parts=cur_parts))
            cfg_kwargs: dict[str, Any] = {
                "system_instruction": system_instruction,
                "thinking_config": types.ThinkingConfig(thinking_level=thinking.upper()),
            }
            # Only unlock external tools in Photo / Check My Work mode!
            if is_work_check_mode:
                cfg_kwargs["tools"] = [types.Tool(code_execution=types.ToolCodeExecution())]
            response = client.models.generate_content(
                model=chosen,
                contents=contents,
                config=types.GenerateContentConfig(**cfg_kwargs),
            )
            return {
                "reply": (response.text or "").strip() or "What would you like to study today?",
                "action": "check" if is_work_check_mode else action_type,
                "interaction_id": "",
                "model": chosen,
                "live": True,
                "grounding_mode": "work_check_ai" if is_work_check_mode else "strict_sources_only",
                "sources_used": total_sources_count,
                "detected_subject": detected_subject,
                "detected_unit": detected_unit,
            }

        if image_base64:
            clean_b64 = image_base64.split(",", 1)[-1].strip()
            input_payload: Any = [
                {"type": "text", "text": prompt},
                {"type": "image", "data": clean_b64, "mime_type": image_mime or "image/png"},
            ]
        else:
            input_payload = prompt

        kwargs: dict[str, Any] = {
            "model": chosen,
            "system_instruction": system_instruction,
            "input": input_payload,
            "generation_config": {"thinking_level": thinking},
        }
        # Only unlock code_execution in Photo / Check My Work mode; never attach web search in source-only mode!
        if is_work_check_mode:
            kwargs["tools"] = [{"type": "code_execution"}]
        if previous_interaction_id:
            kwargs["previous_interaction_id"] = previous_interaction_id

        try:
            response = client.interactions.create(**kwargs)
        except Exception:
            kwargs.pop("tools", None)
            response = client.interactions.create(**kwargs)

        return {
            "reply": response.output_text or "What would you like to study today?",
            "action": "check" if is_work_check_mode else action_type,
            "interaction_id": getattr(response, "id", "") or "",
            "model": chosen,
            "live": True,
            "grounding_mode": "work_check_ai" if is_work_check_mode else "strict_sources_only",
            "sources_used": total_sources_count,
            "detected_subject": detected_subject,
            "detected_unit": detected_unit,
        }
    except Exception as exc:
        print(f"[AI Assistant Notice] Using strict source-grounded fallback: {exc}")
        if any(k in low_msg for k in ("attendance", "absent", "absence", "tardy", "leaving early", "missed school")):
            excused_c = sum(1 for a in attendance_rows if "excused" in (a.get("category") or "").lower() and "unexcused" not in (a.get("category") or "").lower())
            unexcused_c = sum(1 for a in attendance_rows if "unexcused" in (a.get("category") or "").lower() or (a.get("category") or "").lower() == "absence")
            tardy_c = sum(1 for a in attendance_rows if "tardy" in (a.get("category") or "").lower())
            early_c = sum(1 for a in attendance_rows if "early" in (a.get("category") or "").lower() or "leaving" in (a.get("category") or "").lower())
            act_c = sum(1 for a in attendance_rows if "activity" in (a.get("category") or "").lower() or "school" in (a.get("category") or "").lower())
            reply = (
                "📅 HAC Attendance Guide & Your Synced Summary:\n"
                "• Where ScholarAim pulls attendance: Your Home Access Center (HAC) → Attendance section → Month View.\n"
                f"• Your synced attendance ({len(attendance_rows)} flagged days): {excused_c + unexcused_c} Absences ({excused_c} Excused, {unexcused_c} Unexcused), "
                f"{tardy_c} Tardies, {early_c} Leaving Early, and {act_c} School-Related/Excused Activity days.\n"
                f"• Dates: {attendance_summary_line}"
            )
            return {
                "reply": reply,
                "action": action_type,
                "interaction_id": "",
                "model": "fallback",
                "live": False,
                "grounding_mode": "strict_sources_only",
                "sources_used": total_sources_count,
                "detected_subject": "Attendance (HAC)",
                "detected_unit": "HAC Attendance Month View",
            }

        fallback_reply = _extract_source_grounded_fallback(
            student_message=student_message,
            subject=detected_subject,
            unit_topic=detected_unit,
            user_sources=user_sources,
            supabase_sources=supa_sources,
            has_prior_turns=has_prior_turns,
            is_work_check_mode=is_work_check_mode,
            image_base64=image_base64,
        )
        return {
            "reply": fallback_reply,
            "action": "check" if is_work_check_mode else action_type,
            "interaction_id": "",
            "model": "source-grounded-fallback",
            "live": False,
            "grounding_mode": "work_check_ai" if is_work_check_mode else "strict_sources_only",
            "sources_used": total_sources_count,
            "detected_subject": detected_subject,
            "detected_unit": detected_unit,
        }


_AP_SUBJECT_PATTERNS: list[tuple[str, tuple[str, ...]]] = [
    ("ap-bio", ("biology", "bio")),
    ("ap-chem", ("chemistry", "chem")),
    ("ap-physics-1", ("physics 1", "physics i", "physics")),
    ("apush", ("apush", "u.s. history", "us history", "united states history")),
    ("ap-world", ("world history", "whap")),
    ("ap-gov", ("government", "u.s. gov", "us gov", "gov & pol", "ap gov")),
    ("ap-psych", ("psychology", "psych")),
    ("ap-lang", ("english language", "ap lang", "lang & comp", "language and composition")),
    ("ap-calc-ab", ("calculus ab", "calc ab", "calculus")),
    ("ap-stats", ("statistics", "stats")),
    ("ap-env", ("environmental science", "apes", "env sci", "environmental")),
    ("ap-hug", ("human geography", "human geo", "aphug", "ap hug")),
    ("ap-csp", ("computer science principles", "cs principles", "apcsp", "ap csp", "csp")),
]


def _resolve_ap_subject_slug(course_name: str, topic: str = "", difficulty: str = "") -> str | None:
    """Map a ScholarAim / HAC course name to one of the 13 AP Question Generator API slugs."""
    raw_course = (course_name or "").strip()
    cleaned_course = re.sub(r"\b(S1|S2|SEM\s*[12]|YR\s*[12]|FY)\b", "", raw_course, flags=re.IGNORECASE).strip()
    cl = cleaned_course.lower()
    tl = (topic or "").strip().lower()

    is_explicit_ap = bool(
        re.search(r"\bap\b", cl)
        or any(tok in cl for tok in ("apush", "aphug", "apcsp", "apes", "whap"))
        or re.search(r"\bap\b", tl)
    )
    if not is_explicit_ap and difficulty != "AP / Honors":
        return None

    search_text = f"{cl} {tl}" if is_explicit_ap else cl
    for slug, keywords in _AP_SUBJECT_PATTERNS:
        for kw in keywords:
            if re.search(rf"\b{re.escape(kw)}\b", search_text):
                return slug
    return None


def _map_difficulty_to_ap_api(difficulty: str) -> str:
    d = (difficulty or "").strip().lower()
    if "chill" in d or "easy" in d:
        return "easy"
    if "hard" in d:
        return "hard"
    if "ap" in d or "honor" in d:
        return "ap_average"
    return "medium"


def _extract_unit_hint(topic: str) -> str | None:
    m = re.search(r"\bunit\s*(\d+)\b", topic or "", re.IGNORECASE)
    return f"Unit {m.group(1)}" if m else None


def _generate_quiz_via_ap_api(
    subject_slug: str,
    course_name: str,
    raw_topic: str,
    display_topic: str,
    difficulty: str,
    count: int,
) -> dict[str, Any] | None:
    """Call the external Cloud Run AP Question Generator API for AP courses."""
    if not AP_QUESTION_API_URL:
        return None

    headers = {"Content-Type": "application/json"}
    if AP_QUESTION_API_KEY:
        headers["Authorization"] = f"Bearer {AP_QUESTION_API_KEY}"

    payload: dict[str, Any] = {
        "subject": subject_slug,
        "difficulty": _map_difficulty_to_ap_api(difficulty),
        "count": count,
        "stimulus_mode": "mixed",
        "use_bank": True,
        "save_to_bank": True,
        "use_exemplars": True,
        "student_mode": False,
    }
    if raw_topic:
        payload["topic"] = raw_topic
        unit_hint = _extract_unit_hint(raw_topic)
        if unit_hint:
            payload["unit"] = unit_hint

    resp = httpx.post(
        f"{AP_QUESTION_API_URL}/v1/mcq",
        headers=headers,
        json=payload,
        timeout=75.0,
    )
    resp.raise_for_status()
    data = resp.json()
    raw_items = data.get("questions") or []
    if not raw_items:
        return None

    diff_labels = {
        "easy": "Easy",
        "medium": "Medium",
        "ap_average": "AP Exam",
        "hard": "Hard",
    }

    mapped_questions: list[dict[str, Any]] = []
    for item in raw_items[:count]:
        choices = item.get("choices") or []
        if len(choices) < 2:
            continue
        correct_label = (item.get("correct_label") or "").strip().upper()
        correct_idx = 0
        for idx, ch in enumerate(choices):
            if (ch.get("label") or "").strip().upper() == correct_label or ch.get("role") == "correct":
                correct_idx = idx
                break

        stim = item.get("stimulus")
        mapped_stim = None
        if isinstance(stim, dict) and (stim.get("content") or stim.get("image_url")):
            mapped_stim = {
                "content": stim.get("content") or "",
                "caption": stim.get("caption") or "",
                "image_url": stim.get("image_url") or "",
                "date": stim.get("date") or "",
                "creator": stim.get("creator") or "",
            }

        mapped_questions.append(
            {
                "id": item.get("id", ""),
                "question": item.get("stem") or "",
                "difficulty": diff_labels.get(item.get("difficulty", ""), ""),
                "stimulus": mapped_stim,
                "options": [ch.get("text") or "" for ch in choices],
                "rationales": [ch.get("rationale") or "" for ch in choices],
                "correct_index": correct_idx,
                "explanation": item.get("explanation") or "",
            }
        )

    if not mapped_questions:
        return None

    meta = data.get("meta") or {}
    resolved = data.get("resolved_subject") or course_name
    return {
        "title": f"{resolved}: {display_topic}",
        "course_name": course_name,
        "difficulty": difficulty,
        "engine": "ap-question-api",
        "engine_meta": {
            "resolved_subject": resolved,
            "model": meta.get("model", ""),
            "sources_used": meta.get("sources_used", 0),
            "gold_exemplars_used": meta.get("gold_exemplars_used", 0),
            "served_from_bank": meta.get("served_from_bank", 0),
            "saved_to_bank": True,
        },
        "questions": mapped_questions,
    }


def generate_practice_quiz(
    course_name: str,
    topic: str = "",
    difficulty: str = "Standard",
    question_count: int = 5,
    model: str = DEFAULT_AI_MODEL,
) -> dict[str, Any]:
    """Generate a customizable (3–10 questions, intensity-controlled) practice quiz.

    For AP courses (when AP_QUESTION_API_URL is configured), delegates to the dedicated
    AP Question Generator API (Cloud Run + Supabase RAG/Question Bank) with graceful
    fallback to direct Gemini generation for non-AP courses or transient outages.
    """
    subject = course_name or "High School Study"
    raw_topic = topic.strip()
    focus_topic = raw_topic or f"Core concepts in {subject}"
    count = max(3, min(10, int(question_count or 5)))

    ap_slug = _resolve_ap_subject_slug(subject, raw_topic, difficulty)
    if ap_slug and AP_QUESTION_API_URL:
        try:
            ap_quiz = _generate_quiz_via_ap_api(
                subject_slug=ap_slug,
                course_name=subject,
                raw_topic=raw_topic,
                display_topic=focus_topic,
                difficulty=difficulty,
                count=count,
            )
            if ap_quiz:
                return ap_quiz
        except Exception as exc:
            print(f"[AP Question API Notice] Falling back to Gemini Direct ({ap_slug}): {exc}")

    try:
        prompt = f"""
Create a {count}-question multiple-choice practice quiz for a high school student.
Course: {subject}
Topic: {focus_topic}
Intensity / Difficulty: {difficulty}

Return strictly valid JSON with no markdown fences in this exact schema:
{{
  "title": "Short quiz title",
  "questions": [
    {{
      "question": "Clear question text",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correct_index": 0,
      "explanation": "Brief 1-2 sentence explanation of why this answer is right."
    }}
  ]
}}
"""
        text = _run_gemini_text(prompt, model=model, use_tools=False)
        if text.startswith("```json"):
            text = text[7:]
        if text.startswith("```"):
            text = text[3:]
        if text.endswith("```"):
            text = text[:-3]
        data = json.loads(text.strip())
        if data.get("questions"):
            return {
                "title": data.get("title") or f"{subject}: {focus_topic}",
                "course_name": subject,
                "difficulty": difficulty,
                "questions": data["questions"][:count],
            }
    except Exception as exc:
        print(f"[AI Quiz Notice] Using subject-aware quiz fallback: {exc}")

    # Subject-aware fallback quiz (with up to 10 questions so any count 3-10 works)
    sl = f"{subject} {focus_topic}".lower()
    if "bio" in sl:
        pool = [
            {"question": "During signal transduction, which molecule typically acts as a second messenger inside the cell?", "options": ["cAMP", "Hemoglobin", "Cellulose", "Triglyceride"], "correct_index": 0, "explanation": "Cyclic AMP (cAMP) is a classic second messenger that amplifies extracellular signals inside target cells."},
            {"question": "Which organelle is primarily responsible for producing ATP via oxidative phosphorylation?", "options": ["Golgi apparatus", "Mitochondrion", "Lysosome", "Smooth ER"], "correct_index": 1, "explanation": "The inner mitochondrial membrane houses the electron transport chain and ATP synthase."},
            {"question": "In negative feedback regulation, a rise in product concentration typically:", "options": ["Accelerates the pathway indefinitely", "Inhibits an earlier enzyme in the pathway", "Denatures all membrane receptors", "Stops transcription permanently"], "correct_index": 1, "explanation": "Negative feedback stabilizes homeostasis by inhibiting an upstream step when product levels are sufficient."},
            {"question": "Which phase of the cell cycle involves DNA replication?", "options": ["G1 phase", "S phase", "G2 phase", "Cytokinesis"], "correct_index": 1, "explanation": "DNA synthesis (replication) occurs during the S (synthesis) phase of interphase."},
            {"question": "What happens to an animal cell placed in a hypotonic solution?", "options": ["Water moves out and it shrivels", "Water moves in and it may lyse", "No net water movement occurs", "It undergoes plasmolysis"], "correct_index": 1, "explanation": "In a hypotonic solution, water enters the cell down its concentration gradient, causing swelling or lysis."},
            {"question": "Which macromolecule's monomers are amino acids joined by peptide bonds?", "options": ["Nucleic acids", "Proteins", "Lipids", "Polysaccharides"], "correct_index": 1, "explanation": "Proteins are polymers of amino acids linked by covalent peptide bonds."},
            {"question": "In photosynthesis, where do the light-dependent reactions take place?", "options": ["Stroma", "Thylakoid membrane", "Mitochondrial matrix", "Cytoplasm"], "correct_index": 1, "explanation": "Chlorophyll and photosystems are embedded in the thylakoid membranes."},
            {"question": "What is the role of an enzyme in a biochemical reaction?", "options": ["Increases ΔG", "Lowers activation energy", "Consumes all reactants permanently", "Changes equilibrium constant"], "correct_index": 1, "explanation": "Enzymes speed up reactions by lowering the activation energy barrier without being consumed."},
            {"question": "Which checkpoint ensures all chromosomes are properly attached to spindle fibers before anaphase?", "options": ["G1 checkpoint", "G2 checkpoint", "M (spindle) checkpoint", "S checkpoint"], "correct_index": 2, "explanation": "The M checkpoint verifies kinetochore-spindle attachment prior to sister chromatid separation."},
            {"question": "Competitive inhibitors reduce enzyme activity by:", "options": ["Binding to the active site", "Denaturing the nucleus", "Destroying ATP", "Lowering temperature"], "correct_index": 0, "explanation": "Competitive inhibitors mimic the substrate and compete directly for the active site."},
        ]
    elif "geom" in sl or "math" in sl or "calc" in sl:
        pool = [
            {"question": "In a right triangle with legs 6 and 8, what is the length of the hypotenuse?", "options": ["10", "12", "14", "48"], "correct_index": 0, "explanation": "By the Pythagorean theorem, √(6² + 8²) = √(36 + 64) = √100 = 10."},
            {"question": "What is the sum of the interior angles of any convex pentagon?", "options": ["360°", "540°", "720°", "900°"], "correct_index": 1, "explanation": "Using (n - 2) × 180° with n = 5 gives 3 × 180° = 540°."},
            {"question": "If two triangles are similar with a scale factor of 2:3, what is the ratio of their areas?", "options": ["2:3", "4:6", "4:9", "8:27"], "correct_index": 2, "explanation": "The ratio of areas of similar figures equals the square of the linear scale factor: 2²:3² = 4:9."},
            {"question": "Which triangle congruence theorem applies only to right triangles?", "options": ["SAS", "ASA", "HL (Hypotenuse-Leg)", "SSS"], "correct_index": 2, "explanation": "HL (Hypotenuse-Leg) requires a right angle plus congruent hypotenuse and one leg."},
            {"question": "In a 30°-60°-90° triangle, if the shorter leg is 5, what is the hypotenuse?", "options": ["5√2", "5√3", "10", "15"], "correct_index": 2, "explanation": "In a 30°-60°-90° triangle, the hypotenuse is twice the shorter leg (2 × 5 = 10)."},
            {"question": "In a 45°-45°-90° triangle with leg length 7, what is the hypotenuse?", "options": ["7", "7√2", "7√3", "14"], "correct_index": 1, "explanation": "The sides of a 45°-45°-90° triangle follow the ratio 1 : 1 : √2."},
            {"question": "If sin(θ) = 3/5 in a right triangle, what is cos(θ)?", "options": ["3/4", "4/5", "5/4", "5/3"], "correct_index": 1, "explanation": "Using a 3-4-5 right triangle, adjacent = 4 and hypotenuse = 5, so cos(θ) = 4/5."},
            {"question": "What is the measure of each exterior angle of a regular octagon?", "options": ["45°", "60°", "135°", "36°"], "correct_index": 0, "explanation": "Exterior angles of any convex polygon sum to 360°; 360° / 8 = 45°."},
            {"question": "Two parallel lines cut by a transversal form alternate interior angles that are:", "options": ["Supplementary", "Complementary", "Congruent", "Perpendicular"], "correct_index": 2, "explanation": "Alternate interior angles between parallel lines are always equal in measure."},
            {"question": "What is the distance between points (1, 2) and (4, 6)?", "options": ["3", "4", "5", "7"], "correct_index": 2, "explanation": "√((4-1)² + (6-2)²) = √(9 + 16) = √25 = 5."},
        ]
    elif "human" in sl or "geo" in sl or "hist" in sl:
        pool = [
            {"question": "Which political boundary type is drawn without regard to existing cultural or ethnic divisions?", "options": ["Relic boundary", "Superimposed boundary", "Antecedent boundary", "Natural boundary"], "correct_index": 1, "explanation": "A superimposed boundary is forced onto a landscape by outside powers, ignoring pre-existing cultural groups."},
            {"question": "A state whose territory completely surrounds another smaller state is called a:", "options": ["Fragmented state", "Perforated state", "Elongated state", "Prorupted state"], "correct_index": 1, "explanation": "A perforated state completely encloses another state (for example, South Africa surrounding Lesotho)."},
            {"question": "What is the primary goal of gerrymandering?", "options": ["Equalizing county populations", "Redrawing voting districts to favor a party", "Creating federal territories", "Establishing city-states"], "correct_index": 1, "explanation": "Gerrymandering manipulates district boundaries to give one political party an electoral advantage."},
            {"question": "Which term describes a group of people sharing a common culture, history, and homeland without their own sovereign state?", "options": ["Nation-state", "Stateless nation", "Multinational state", "Autonomous region"], "correct_index": 1, "explanation": "A stateless nation (such as the Kurds) has a shared identity and homeland without an independent sovereign state."},
            {"question": "Devolution occurs when:", "options": ["A central government transfers power to regional governments", "Two countries merge currencies", "A state annexes a neighbor", "Borders are closed to trade"], "correct_index": 0, "explanation": "Devolution shifts political power from a central authority down to subnational or regional governments."},
            {"question": "Which boundary existed before the present cultural landscape developed?", "options": ["Antecedent boundary", "Relic boundary", "Subsequent boundary", "Consequent boundary"], "correct_index": 0, "explanation": "An antecedent boundary was drawn prior to dense human settlement."},
            {"question": "A chokepoint in political geography refers to:", "options": ["A narrow strategic passageway like a strait or canal", "An inland capital city", "A federal tax district", "A rural farming zone"], "correct_index": 0, "explanation": "Chokepoints (e.g., Strait of Malacca, Suez Canal) are narrow routes vital for global trade and security."},
            {"question": "Which factor acts as a centrifugal force within a state?", "options": ["Shared national anthem", "Deep ethnic or linguistic conflict", "Efficient highway network", "Strong economic growth"], "correct_index": 1, "explanation": "Centrifugal forces divide a state's population and weaken cohesion."},
            {"question": "The Berlin Wall today is best classified as what type of boundary?", "options": ["Antecedent", "Relic", "Superimposed", "Geometric"], "correct_index": 1, "explanation": "A relic boundary no longer functions as a political border but remains visible in the cultural landscape."},
            {"question": "Which international organization is an example of supranationalism?", "options": ["European Union", "Texas Legislature", "City Council", "Local School Board"], "correct_index": 0, "explanation": "Supranationalism involves three or more states pooling some sovereignty for shared goals, like the EU."},
        ]
    elif "computer" in sl or "cs" in sl or "python" in sl:
        pool = [
            {"question": "Which data structure stores items in key-value pairs for fast lookup?", "options": ["List", "Dictionary / Hash Map", "Stack", "Queue"], "correct_index": 1, "explanation": "Dictionaries (hash maps) associate keys with values for O(1) average lookup time."},
            {"question": "What is the binary representation of the decimal number 13?", "options": ["1011", "1100", "1101", "1110"], "correct_index": 2, "explanation": "13 = 8 + 4 + 0 + 1, which is 1101 in binary."},
            {"question": "Which protocol is used to reliably deliver packets over the internet by checking for lost data?", "options": ["UDP", "TCP", "HTTP", "DNS"], "correct_index": 1, "explanation": "TCP (Transmission Control Protocol) ensures reliable, ordered packet delivery with acknowledgments."},
            {"question": "In Python, what does len([10, 20, 30, 40]) return?", "options": ["3", "4", "40", "100"], "correct_index": 1, "explanation": "len() returns the number of elements in the list, which is 4."},
            {"question": "What is the main advantage of breaking a program into functions (procedural abstraction)?", "options": ["It removes all syntax errors automatically", "It improves reusability and readability", "It doubles CPU clock speed", "It eliminates the need for variables"], "correct_index": 1, "explanation": "Procedural abstraction lets you reuse logic cleanly and makes complex programs easier to maintain."},
            {"question": "Which search algorithm requires the list to be sorted first?", "options": ["Linear search", "Binary search", "Random search", "Breadth-first scan"], "correct_index": 1, "explanation": "Binary search repeatedly halves a sorted list to locate a target in O(log n) steps."},
            {"question": "In Python, what is the output of 17 // 5?", "options": ["3.4", "3", "2", "4"], "correct_index": 1, "explanation": "// performs integer (floor) division, so 17 // 5 evaluates to 3."},
            {"question": "What does DNS translate into IP addresses?", "options": ["MAC addresses", "Human-readable domain names", "CSS stylesheets", "SQL tables"], "correct_index": 1, "explanation": "The Domain Name System maps names like example.com to numeric IP addresses."},
            {"question": "Which logic gate outputs True only when BOTH inputs are True?", "options": ["OR", "XOR", "AND", "NOT"], "correct_index": 2, "explanation": "An AND gate requires all inputs to be True to output True."},
            {"question": "What is an overflow error?", "options": ["A syntax typo", "Attempting to store a number larger than the fixed bit width allows", "A missing semicolon", "Dividing a string by a float"], "correct_index": 1, "explanation": "Overflow occurs when a calculation exceeds the maximum representable value for the allocated bits."},
        ]
    else:
        pool = [
            {"question": f"What is the best first step when tackling a multi-part problem in {subject}?", "options": ["Guess an answer immediately", "Identify the given information and target goal", "Skip reading the prompt", "Memorize only the final number"], "correct_index": 1, "explanation": "Listing knowns and unknowns prevents setup mistakes and clarifies which concept applies."},
            {"question": f"When reviewing {focus_topic}, which study technique produces the strongest long-term retention?", "options": ["Passive re-reading once", "Active recall and spaced practice", "Highlighting every sentence", "Cramming 10 minutes before class"], "correct_index": 1, "explanation": "Active recall (testing yourself) combined with spaced repetition strengthens memory retrieval."},
            {"question": "Why should you always check units or edge cases after solving?", "options": ["To make the answer longer", "To catch sign, scale, or logic errors early", "Because teachers ignore units", "It is only needed for multiple choice"], "correct_index": 1, "explanation": "Checking units and reasonableness immediately reveals arithmetic or setup slips."},
            {"question": "If you get stuck mid-problem during homework, what helps most?", "options": ["Copying a final answer without steps", "Asking for a step-by-step hint on the next step", "Deleting your work", "Starting a completely unrelated topic"], "correct_index": 1, "explanation": "Getting a targeted hint preserves your own problem-solving momentum."},
            {"question": f"How does connecting {focus_topic} to prior units help on assessments?", "options": ["It confuses formulas", "It builds transferable patterns for unfamiliar questions", "It slows down reading", "It only helps in art classes"], "correct_index": 1, "explanation": "Recognizing underlying patterns helps you solve novel exam questions."},
            {"question": f"During a timed {difficulty} quiz on {focus_topic}, what pacing strategy works best?", "options": ["Spend 15 minutes on question 1", "Answer confident items first and flag harder ones", "Leave blanks until the last second", "Change every answer twice"], "correct_index": 1, "explanation": "Securing quick points first maximizes your score and leaves buffer time for harder items."},
            {"question": "After missing a practice question, what should you do next?", "options": ["Ignore the explanation", "Identify why the distractor tempted you and re-solve", "Delete the quiz", "Memorize only the letter A/B/C/D"], "correct_index": 1, "explanation": "Diagnosing the misconception prevents repeating the same mistake on the real test."},
            {"question": f"Which resource is most useful alongside your {subject} notes?", "options": ["Unrelated social feeds", "Worked examples and rubric criteria from class", "Blank paper only", "Guessing without feedback"], "correct_index": 1, "explanation": "Comparing your work against worked examples and rubrics sharpens precision."},
            {"question": "What does teaching a concept out loud to yourself reveal?", "options": ["Nothing useful", "Exact gaps in your understanding", "That notes are unnecessary", "Only spelling mistakes"], "correct_index": 1, "explanation": "The Feynman technique immediately exposes steps you can't yet explain clearly."},
            {"question": "When preparing for a unit test 3 days away, how should you split study sessions?", "options": ["One 4-hour block at 2 AM", "Three focused 35-minute sessions across days", "Zero practice problems", "Only reading the syllabus"], "correct_index": 1, "explanation": "Distributed practice beats cramming for both recall and test endurance."},
        ]

    return {
        "title": f"{subject} — {focus_topic}",
        "course_name": subject,
        "difficulty": difficulty,
        "questions": pool[:count],
    }
