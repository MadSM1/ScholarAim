"""Central configuration and FISD GPA tier rules for ScholarAim."""

from __future__ import annotations

import os
from pathlib import Path
from dotenv import load_dotenv

# Load environment variables from .env (never exposed to frontend)
BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")

APP_NAME: str = os.getenv("APP_NAME", "ScholarAim")
GEMINI_API_KEY: str = os.getenv("GEMINI_API_KEY", "")
AP_API_URL: str = (os.getenv("AP_API_URL") or os.getenv("AP_QUESTION_API_URL") or "https://ap-question-api-2r4kismoha-uc.a.run.app").strip().rstrip("/")
AP_API_KEY: str = (os.getenv("AP_API_KEY") or os.getenv("AP_QUESTION_API_KEY") or "").strip()
DIGEST_TOKEN: str = os.getenv("DIGEST_TOKEN", "").strip()
SESSION_SECRET: str = os.getenv("SESSION_SECRET", "scholaraim-dev-secret")
DEFAULT_HAC_URL: str = os.getenv("DEFAULT_HAC_URL", "https://hac.friscoisd.org")
DATABASE_URL: str = os.getenv("DATABASE_URL", "").strip()
DB_PATH: Path = Path(os.getenv("DB_PATH", str(BASE_DIR / "app.db")))
GCS_BACKUP_DB_PATH: str = os.getenv("GCS_BACKUP_DB_PATH", "").strip()
AP_QUESTION_API_URL: str = (os.getenv("AP_QUESTION_API_URL") or AP_API_URL).strip().rstrip("/")
AP_QUESTION_API_KEY: str = (os.getenv("AP_QUESTION_API_KEY") or AP_API_KEY).strip()
GPA_API_URL: str = (os.getenv("GPA_API_URL") or "https://gradepoint-gpa-api-950224768853.us-central1.run.app").strip().rstrip("/")
GOOGLE_DRIVE_CLIENT_ID: str = os.getenv("GOOGLE_DRIVE_CLIENT_ID", "").strip()

# Default user UI & privacy preferences (matches Calm White default + customizable themes)
DEFAULT_SETTINGS: dict = {
    "theme": "light",               # light | dark | galaxy | aurora | neon | ember | tide | custom
    "accent": "#4f46e5",            # Soft indigo default
    "accent_secondary": "#f59e0b",  # Soft amber default
    "custom_bg": "#f8fafc",
    "custom_surface": "#ffffff",
    "custom_text": "#0f172a",
    "sidebar_nav": False,
    "show_gpa_on_dashboard": False,  # Privacy default (tap to reveal)
    "show_recently_posted": True,
    "show_missing_work": True,
    "class_rank_card": "hide_rank",  # upcoming | show_rank | hide_rank
    "reduce_blur": False,
    "reduce_motion": False,
    "grade_notifications": False,
    "notify_scope": "assessments",   # assessments | progress | both
    "count_ea_courses": False,
    "blur_grades": False,
}

# Frisco ISD GPA Tier Weights (5.0 Regular, 5.5 Advanced/Honors, 6.0 AP/Dual Credit)
TIER_MAX_POINTS: dict[str, float] = {
    "AP": 6.0,
    "Adv": 5.5,
    "Reg": 5.0,
}


def classify_course_tier(course_name: str, course_code: str = "", grade_level: str | int = "") -> str:
    """Infer Frisco ISD GPA tier by cross-referencing the official 2026-28 FISD Course Catalog first."""
    try:
        from .fisd_catalog import classify_tier_from_catalog

        catalog_tier = classify_tier_from_catalog(
            course_name=course_name,
            course_code=course_code,
            grade_level=grade_level,
        )
        if catalog_tier in ("AP", "Adv", "Reg"):
            return catalog_tier
    except Exception:
        pass

    text = f"{course_name} {course_code}".upper()
    if any(k in text for k in ("AP ", " AP", "IB ", "MULTIVARIABLE CALCULUS", "COMPUTER SCIENCE 3")):
        return "AP"
    if any(k in text for k in ("ADV", "GT ", "PRE-AP", "PREAP", "HONORS", "DUAL", "DC ", "ACADEMIC DECATHLON", "INDEPENDENT STUDY AND MENTORSHIP")):
        return "Adv"
    # In Frisco ISD, middle-school (7th/8th grade) HS-credit Algebra 1 & Geometry are Tier II (Adv, 5.5)
    # even though HAC's TEA transcript abbreviates them as "ALG 1" (03100500) / "GEOM" (03100700).
    gl = str(grade_level or "").strip().lstrip("0")
    if gl in ("7", "8"):
        if any(k in text for k in ("ALG 1", "ALGEBRA 1", "ALGEBRA I", "03100500", "GEOM", "03100700")):
            return "Adv"
    return "Reg"


def letter_from_percent(pct: float | None) -> str:
    """Convert numeric percentage to a standard letter grade."""
    if pct is None:
        return "N/A"
    if pct >= 97:
        return "A+"
    if pct >= 93:
        return "A"
    if pct >= 90:
        return "A-"
    if pct >= 87:
        return "B+"
    if pct >= 83:
        return "B"
    if pct >= 80:
        return "B-"
    if pct >= 77:
        return "C+"
    if pct >= 73:
        return "C"
    if pct >= 70:
        return "C-"
    return "F"
