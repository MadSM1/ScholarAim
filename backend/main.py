"""FastAPI server for ScholarAim (Phase 1: Auth, HAC/Demo Sync, Settings, Guides & Shell)."""

from __future__ import annotations

import base64
import hashlib
import json
import secrets
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx
from cryptography.fernet import Fernet, InvalidToken
from fastapi import Cookie, FastAPI, Header, HTTPException, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .config import APP_NAME, DEFAULT_HAC_URL, DEFAULT_SETTINGS, DIGEST_TOKEN, SESSION_SECRET
from .database import db_session, init_db, row_to_dict
from .hac_sync import compute_gpa_summary, sync_live_hac_to_user
from .seed import seed_demo_data

FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"
SESSION_COOKIE = "scholaraim_session"

app = FastAPI(title=APP_NAME)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "https://aistudio.google.com",
        "https://scholaraim-2r4kismoha-uc.a.run.app",
        "https://scholaraim-950224768853.us-central1.run.app",
        "http://localhost:3000",
        "http://localhost:5173",
        "http://localhost:8080",
    ],
    allow_origin_regex=r"^https://.*\.googleusercontent\.com$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("startup")
def on_startup() -> None:
    """Initialize SQLite tables and seed Demo Student data on startup."""
    init_db()
    seed_demo_data()


# ---------- Request Models ----------

class HACLoginRequest(BaseModel):
    username: str
    password: str
    hac_url: str = DEFAULT_HAC_URL
    remember_me: bool = False


class CanvasConnectRequest(BaseModel):
    canvas_url: str
    canvas_token: str


class SettingsUpdateRequest(BaseModel):
    settings: dict[str, Any]


# ---------- Auth Helpers ----------

def _get_current_user(session_token: str | None) -> dict | None:
    if not session_token:
        return None
    with db_session() as conn:
        row = conn.execute(
            """
            SELECT u.* FROM sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.token = ?
            """,
            (session_token,),
        ).fetchone()
        return row_to_dict(row)


def _require_user(session_token: str | None) -> dict:
    user = _get_current_user(session_token)
    if not user:
        raise HTTPException(status_code=401, detail="Not signed in.")
    return user


def _session_fernet() -> Fernet:
    key = base64.urlsafe_b64encode(hashlib.sha256(SESSION_SECRET.encode("utf-8")).digest())
    return Fernet(key)


def _encrypt_hac_password(password: str | None) -> str | None:
    if not password:
        return None
    return _session_fernet().encrypt(password.encode("utf-8")).decode("ascii")


def _decrypt_hac_password(enc: str | None) -> str | None:
    if not enc:
        return None
    try:
        return _session_fernet().decrypt(enc.encode("ascii")).decode("utf-8")
    except (InvalidToken, ValueError, TypeError):
        return None


def _create_session(
    response: Response,
    user_id: int,
    remember_me: bool = False,
    hac_password: str | None = None,
) -> None:
    token = secrets.token_urlsafe(32)
    cred_enc = _encrypt_hac_password(hac_password)
    with db_session() as conn:
        conn.execute(
            "INSERT INTO sessions (token, user_id, remember_me, hac_cred_enc) VALUES (?, ?, ?, ?)",
            (token, user_id, 1 if remember_me else 0, cred_enc),
        )
    max_age = 60 * 60 * 24 * 30 if remember_me else None
    response.set_cookie(
        key=SESSION_COOKIE,
        value=token,
        httponly=True,
        samesite="lax",
        max_age=max_age,
    )


def _safe_user_payload(user: dict) -> dict:
    """Return user profile + summary stats without exposing secret tokens."""
    settings = {**DEFAULT_SETTINGS, **(user.get("settings") or {})}
    with db_session() as conn:
        classes = [
            dict(r)
            for r in conn.execute("SELECT * FROM classes WHERE user_id = ? AND LOWER(name) NOT LIKE '%advisory%'", (user["id"],)).fetchall()
        ]
        transcript = [
            dict(r)
            for r in conn.execute("SELECT * FROM transcript_courses WHERE user_id = ?", (user["id"],)).fetchall()
        ]
        assignments = [
            dict(r)
            for r in conn.execute("SELECT * FROM assignments WHERE user_id = ?", (user["id"],)).fetchall()
        ]

    gpa = compute_gpa_summary(classes, transcript, count_ea=bool(settings.get("count_ea_courses")))
    upcoming_count = sum(1 for a in assignments if not a["completed"])
    missing_count = sum(1 for a in assignments if a["is_missing"] and not a["completed"])

    return {
        "id": user["id"],
        "username": user["username"],
        "name": user["name"],
        "role": user["role"],
        "grade_level": user["grade_level"],
        "school_name": user["school_name"],
        "is_demo": bool(user["is_demo"]),
        "hac_connected": bool(user["hac_connected"]),
        "hac_url": user["hac_url"],
        "canvas_connected": bool(user["canvas_connected"]),
        "canvas_url": user["canvas_url"],
        "class_rank": user["class_rank"],
        "last_synced_at": user["last_synced_at"],
        "settings": settings,
        "summary": {
            "weighted_gpa": gpa["weighted"],
            "unweighted_gpa": gpa["unweighted"],
            "credits": gpa["credits"],
            "class_count": len(classes),
            "upcoming_count": upcoming_count,
            "missing_count": missing_count,
        },
    }


# ---------- API Routes ----------

@app.get("/api/health")
def health() -> dict:
    return {"status": "ok", "app_name": APP_NAME}


@app.get("/api/config")
def get_config() -> dict:
    return {
        "app_name": APP_NAME,
        "default_hac_url": DEFAULT_HAC_URL,
        "default_settings": DEFAULT_SETTINGS,
    }


@app.post("/api/auth/demo-login")
def demo_login(response: Response) -> dict:
    """Sign into the seeded Demo Student account."""
    with db_session() as conn:
        user = row_to_dict(conn.execute("SELECT * FROM users WHERE username = 'demo_student'").fetchone())
    if not user:
        seed_demo_data()
        with db_session() as conn:
            user = row_to_dict(conn.execute("SELECT * FROM users WHERE username = 'demo_student'").fetchone())
    assert user is not None
    _create_session(response, user["id"], remember_me=True)
    return _safe_user_payload(user)


@app.post("/api/auth/hac-login")
def hac_login(payload: HACLoginRequest, response: Response) -> dict:
    """Sign into a real student account via Home Access Center (HAC)."""
    username = payload.username.strip()
    if not username or not payload.password:
        raise HTTPException(status_code=400, detail="Please enter both your HAC username and password.")

    hac_url = (payload.hac_url or DEFAULT_HAC_URL).strip().rstrip("/")
    with db_session() as conn:
        existing = row_to_dict(conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone())
        if not existing:
            cur = conn.execute(
                """
                INSERT INTO users (username, name, role, is_demo, hac_url, settings_json)
                VALUES (?, ?, 'student', 0, ?, ?)
                """,
                (username, username, hac_url, json.dumps(DEFAULT_SETTINGS)),
            )
            user_id = cur.lastrowid
        else:
            user_id = existing["id"]

    try:
        sync_live_hac_to_user(user_id, hac_url, username, payload.password)
    except Exception as exc:
        # Clean up newly created empty user if first-time HAC login fails
        if not existing:
            with db_session() as conn:
                conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
        raise HTTPException(
            status_code=401,
            detail=f"HAC sign-in failed: {exc}. Double-check your HAC username/password or try Demo Student.",
        )

    with db_session() as conn:
        user = row_to_dict(conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone())
    assert user is not None
    _create_session(response, user["id"], remember_me=payload.remember_me, hac_password=payload.password)
    return _safe_user_payload(user)


@app.post("/api/auth/logout")
def logout(response: Response, scholaraim_session: str | None = Cookie(default=None)) -> dict:
    if scholaraim_session:
        with db_session() as conn:
            conn.execute("DELETE FROM sessions WHERE token = ?", (scholaraim_session,))
    response.delete_cookie(SESSION_COOKIE)
    return {"ok": True}


@app.get("/api/me")
def get_me(scholaraim_session: str | None = Cookie(default=None)) -> dict:
    user = _require_user(scholaraim_session)
    return _safe_user_payload(user)


@app.put("/api/settings")
def update_settings(
    payload: SettingsUpdateRequest,
    scholaraim_session: str | None = Cookie(default=None),
) -> dict:
    user = _require_user(scholaraim_session)
    merged = {**DEFAULT_SETTINGS, **(user.get("settings") or {}), **payload.settings}
    with db_session() as conn:
        conn.execute(
            "UPDATE users SET settings_json = ? WHERE id = ?",
            (json.dumps(merged), user["id"]),
        )
    return {"settings": merged}


@app.post("/api/integrations/canvas")
def connect_canvas(
    payload: CanvasConnectRequest,
    scholaraim_session: str | None = Cookie(default=None),
) -> dict:
    """Save Canvas URL & Access Token (server-side) and verify connectivity."""
    user = _require_user(scholaraim_session)
    canvas_url = payload.canvas_url.strip().rstrip("/")
    token = payload.canvas_token.strip()
    if not canvas_url or not token:
        raise HTTPException(status_code=400, detail="Canvas URL and Access Token are required.")

    # For Demo Student, allow simulated token connect; for real accounts, verify against Canvas API
    verified_name = None
    if not user["is_demo"]:
        try:
            resp = httpx.get(
                f"{canvas_url}/api/v1/users/self",
                headers={"Authorization": f"Bearer {token}"},
                timeout=8.0,
            )
            if resp.status_code == 401:
                raise HTTPException(status_code=401, detail="Canvas rejected that Access Token.")
            if resp.is_success:
                verified_name = resp.json().get("name")
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Could not reach Canvas URL: {exc}")

    with db_session() as conn:
        if verified_name and (not user["name"] or user["name"] == user["username"] or user["name"].isdigit()):
            conn.execute(
                "UPDATE users SET name = ?, canvas_connected = 1, canvas_url = ?, canvas_token = ? WHERE id = ?",
                (verified_name, canvas_url, token, user["id"]),
            )
        else:
            conn.execute(
                "UPDATE users SET canvas_connected = 1, canvas_url = ?, canvas_token = ? WHERE id = ?",
                (canvas_url, token, user["id"]),
            )
    return {"canvas_connected": True, "canvas_url": canvas_url, "verified_name": verified_name}


class HACResyncRequest(BaseModel):
    password: str
    username: str | None = None
    hac_url: str | None = None


@app.post("/api/hac/resync")
def resync_hac_live(
    payload: HACResyncRequest,
    scholaraim_session: str | None = Cookie(default=None),
) -> dict:
    """Authenticate to HAC with user-entered password (never stored) and sync live grades, schedule, transcript, and attendance."""
    user = _require_user(scholaraim_session)
    if user["is_demo"]:
        now_str = datetime.now().strftime("%b %d, %I:%M %p")
        with db_session() as conn:
            conn.execute("UPDATE users SET last_synced_at = ? WHERE id = ?", (now_str, user["id"]))
        return {"synced_at": now_str, "is_demo": True, "synced_classes": 8, "synced_assignments": 0, "synced_attendance": 3}

    password = payload.password.strip()
    if not password:
        raise HTTPException(status_code=400, detail="Please enter your HAC password to sync live data.")

    username = (payload.username or user["username"] or "").strip()
    hac_url = (payload.hac_url or user.get("hac_url") or DEFAULT_HAC_URL).strip().rstrip("/")
    try:
        result = sync_live_hac_to_user(user["id"], hac_url, username, password)
    except Exception as exc:
        raise HTTPException(status_code=401, detail=f"HAC live sync failed: {exc}")
    # Save encrypted credential on the active session so subsequent Refresh clicks never prompt again
    if scholaraim_session:
        cred_enc = _encrypt_hac_password(password)
        with db_session() as conn:
            conn.execute(
                "UPDATE sessions SET hac_cred_enc = ? WHERE token = ?",
                (cred_enc, scholaraim_session),
            )
    return {"ok": True, **result}


@app.post("/api/hac/refresh")
def refresh_hac(scholaraim_session: str | None = Cookie(default=None)) -> dict:
    """Pull a live HAC refresh using the active session's encrypted credential (no re-prompting)."""
    user = _require_user(scholaraim_session)
    if user["is_demo"]:
        now_str = datetime.now().strftime("%b %d, %I:%M %p")
        with db_session() as conn:
            conn.execute("UPDATE users SET last_synced_at = ? WHERE id = ?", (now_str, user["id"]))
        return {"ok": True, "synced_at": now_str, "is_demo": True, "needs_reauth": False}

    saved_pw: str | None = None
    if scholaraim_session:
        with db_session() as conn:
            srow = conn.execute(
                "SELECT hac_cred_enc FROM sessions WHERE token = ?",
                (scholaraim_session,),
            ).fetchone()
            if srow:
                saved_pw = _decrypt_hac_password(srow["hac_cred_enc"])

    if not saved_pw:
        return {"ok": False, "synced_at": user["last_synced_at"], "is_demo": False, "needs_reauth": True}

    username = (user.get("username") or "").strip()
    hac_url = (user.get("hac_url") or DEFAULT_HAC_URL).strip().rstrip("/")
    try:
        result = sync_live_hac_to_user(user["id"], hac_url, username, saved_pw)
    except Exception as exc:
        # Only ask for password again if HAC rejected the stored credentials (e.g. password changed)
        err_low = str(exc).lower()
        if any(k in err_low for k in ("invalid", "password", "logon", "login", "unauthorized", "401")):
            with db_session() as conn:
                conn.execute("UPDATE sessions SET hac_cred_enc = NULL WHERE token = ?", (scholaraim_session,))
            return {"ok": False, "synced_at": user["last_synced_at"], "is_demo": False, "needs_reauth": True, "error": str(exc)}
        raise HTTPException(status_code=502, detail=f"HAC live refresh failed: {exc}")

    return {"ok": True, "is_demo": False, "needs_reauth": False, **result}


@app.post("/api/privacy/clear-cache")
def clear_cache(scholaraim_session: str | None = Cookie(default=None)) -> dict:
    user = _require_user(scholaraim_session)
    with db_session() as conn:
        conn.execute("DELETE FROM gpa_scenarios WHERE user_id = ?", (user["id"],))
    return {"ok": True}


@app.delete("/api/privacy/delete-data")
def delete_my_data(response: Response, scholaraim_session: str | None = Cookie(default=None)) -> dict:
    user = _require_user(scholaraim_session)
    with db_session() as conn:
        if user["is_demo"]:
            # Reset demo settings & sessions cleanly instead of removing demo account
            conn.execute(
                "UPDATE users SET settings_json = ?, canvas_connected = 0, canvas_url = '', canvas_token = '' WHERE id = ?",
                (json.dumps(DEFAULT_SETTINGS), user["id"]),
            )
            conn.execute("DELETE FROM sessions WHERE user_id = ?", (user["id"],))
        else:
            conn.execute("DELETE FROM users WHERE id = ?", (user["id"],))
    response.delete_cookie(SESSION_COOKIE)
    return {"ok": True}


# ---------- Phase 2, 3, 4, 5 Routers ----------
from .grades_routes import router as grades_router  # noqa: E402
from .tasks_routes import router as tasks_router  # noqa: E402
from .college_routes import router as college_router  # noqa: E402
from .ai_routes import router as ai_router  # noqa: E402

app.include_router(grades_router)
app.include_router(tasks_router)
app.include_router(college_router)
app.include_router(ai_router)


_SCHOLARAIM_FAVICON_SVG = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
    '<rect width="64" height="64" rx="16" fill="#4f46e5"/>'
    '<text x="32" y="43" text-anchor="middle" font-family="system-ui,sans-serif" '
    'font-size="34" font-weight="800" fill="#ffffff">S</text></svg>'
)


@app.get("/favicon.ico", include_in_schema=False)
def scholaraim_favicon() -> Response:
    return Response(content=_SCHOLARAIM_FAVICON_SVG, media_type="image/svg+xml")


@app.post("/api/digest/run")
def trigger_morning_digest(
    dry_run: bool = False,
    username: str = "283317",
    x_digest_token: str | None = Header(default=None),
) -> dict:
    """Trigger the P2 Morning Digest via cron-job.org or Cloud Run Job."""
    import hmac

    if not DIGEST_TOKEN or not x_digest_token or not hmac.compare_digest(x_digest_token, DIGEST_TOKEN):
        raise HTTPException(status_code=401, detail="Valid X-Digest-Token header required.")
    from .digest import run_digest

    return run_digest(username=username, dry_run=dry_run)


# ---------- Static Frontend ----------

@app.get("/")
def serve_index() -> FileResponse:
    return FileResponse(
        FRONTEND_DIR / "index.html",
        headers={
            "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
            "Pragma": "no-cache",
            "Expires": "0",
        },
    )


@app.middleware("http")
async def no_cache_frontend_assets(request, call_next):
    """Force browsers to revalidate JS/CSS/HTML and grades endpoints so updates show up immediately."""
    response = await call_next(request)
    path = request.url.path
    if path == "/" or path.endswith((".js", ".css", ".html")) or path.startswith("/api/grades"):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    return response


app.mount("/", StaticFiles(directory=FRONTEND_DIR), name="frontend")
