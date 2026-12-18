"""P2 Unified Morning Digest for ScholarAim (GPA + overdue/upcoming tasks + daily AP warm-up).

Runs both as a standalone Cloud Run Job (`python -m backend.digest`) and via
authenticated HTTP trigger (`POST /api/digest/run` for cron-job.org).
"""

from __future__ import annotations

import argparse
import html
import os
import smtplib
import ssl
import time
from datetime import datetime
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from typing import Any

from .ap_client import fetch_ap_mcqs, resolve_ap_subject
from .database import db_session, init_db
from .hac_sync import compute_gpa_summary


def build_morning_digest(username: str = "283317") -> dict[str, Any]:
    """Assemble GPA summary, overdue/upcoming tasks, and a verified daily AP warm-up from Supabase + ap-question-api."""
    init_db()
    with db_session() as conn:
        user_row = conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
        if not user_row:
            raise RuntimeError(f"User '{username}' not found in ScholarAim database.")
        user = dict(user_row)
        uid = user["id"]
        classes = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM classes WHERE user_id = ? AND is_included = 1 AND LOWER(name) NOT LIKE '%advisory%' ORDER BY name",
                (uid,),
            ).fetchall()
        ]
        transcript = [
            dict(r)
            for r in conn.execute("SELECT * FROM transcript_courses WHERE user_id = ?", (uid,)).fetchall()
        ]
        assignments = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM assignments WHERE user_id = ? AND COALESCE(source, '') != 'whatif' AND completed = 0 ORDER BY due_date ASC, id DESC",
                (uid,),
            ).fetchall()
        ]

    gpa = compute_gpa_summary(classes, transcript)
    overdue = [a for a in assignments if a.get("is_missing")]
    upcoming = [a for a in assignments if not a.get("is_missing")][:6]

    # Rotate across the student's enrolled AP classes for a daily warm-up question
    ap_courses = [res for c in classes if (res := resolve_ap_subject(c.get("name") or "")) is not None]
    warmup: dict[str, Any] | None = None
    if ap_courses:
        day_idx = datetime.now().timetuple().tm_yday % len(ap_courses)
        slug, ap_name = ap_courses[day_idx]
        quiz = fetch_ap_mcqs(slug, count=1, difficulty="Standard", use_bank=True)
        if quiz and quiz.get("questions"):
            q = quiz["questions"][0]
            warmup = {
                "subject": ap_name,
                "question": q.get("question", ""),
                "options": q.get("options") or [],
                "correct_label": q.get("correct_label", ""),
                "explanation": q.get("explanation", ""),
            }

    date_str = datetime.now().strftime("%a, %b %d")
    w_gpa = f"{gpa['weighted']:.3f}" if gpa.get("weighted") is not None else "—"
    uw_gpa = f"{gpa['unweighted']:.3f}" if gpa.get("unweighted") is not None else "—"
    subject = f"ScholarAim Morning Brief ({date_str}) — Weighted GPA {w_gpa}"

    # Plain-text body
    txt_lines = [
        f"Good morning, {user.get('name', username)}!",
        f"Weighted GPA: {w_gpa}  |  Unweighted GPA: {uw_gpa}  |  Credits: {gpa.get('credits', 0)}",
        "",
        "CURRENT CLASSES:",
    ]
    for c in classes:
        pct = f"{float(c['percent']):.1f}%" if c.get("percent") is not None else "—"
        txt_lines.append(f"  - {c['name']}: {pct} ({c.get('letter_grade') or '—'})")

    txt_lines.append("")
    txt_lines.append(f"OVERDUE / MISSING TASKS ({len(overdue)}):")
    if overdue:
        for a in overdue[:8]:
            txt_lines.append(f"  ! {a['title']} (Due {a.get('due_date') or 'N/A'})")
    else:
        txt_lines.append("  None — you're all caught up!")

    txt_lines.append("")
    txt_lines.append(f"UPCOMING ASSIGNMENTS ({len(upcoming)}):")
    for a in upcoming:
        txt_lines.append(f"  • {a['title']} — Due {a.get('due_date') or 'TBD'}")

    if warmup:
        txt_lines.extend(
            [
                "",
                f"DAILY AP WARM-UP ({warmup['subject']}):",
                warmup["question"],
                *[f"  {opt}" for opt in warmup["options"]],
                f"Answer: {warmup['correct_label']} — {warmup['explanation']}",
            ]
        )

    # Clean HTML body
    class_row_parts: list[str] = []
    for c in classes:
        pct_label = f"{float(c['percent']):.1f}%" if c.get("percent") is not None else "—"
        class_row_parts.append(
            f"<tr><td style='padding:6px 10px;border-bottom:1px solid #e2e8f0;'>{html.escape(str(c['name']))}</td>"
            f"<td style='padding:6px 10px;border-bottom:1px solid #e2e8f0;font-weight:600;text-align:right;'>{pct_label}</td></tr>"
        )
    class_rows_html = "".join(class_row_parts)
    overdue_html = (
        "".join(f"<li style='color:#dc2626;'><strong>{html.escape(str(a['title']))}</strong> (Due {html.escape(str(a.get('due_date') or 'N/A'))})</li>" for a in overdue[:8])
        if overdue
        else "<li style='color:#16a34a;'>No missing or overdue assignments!</li>"
    )
    upcoming_html = (
        "".join(f"<li>{html.escape(str(a['title']))} <span style='color:#64748b;'>(Due {html.escape(str(a.get('due_date') or 'TBD'))})</span></li>" for a in upcoming)
        if upcoming
        else "<li style='color:#64748b;'>No upcoming tasks logged.</li>"
    )
    warmup_html = ""
    if warmup:
        opts_html = "".join(f"<li>{html.escape(opt)}</li>" for opt in warmup["options"])
        warmup_html = (
            f"<div style='margin-top:18px;padding:14px;background:#eef2ff;border-radius:10px;'>"
            f"<h3 style='margin:0 0 8px;color:#3730a3;'>Daily AP Warm-Up — {html.escape(warmup['subject'])}</h3>"
            f"<p style='margin:0 0 8px;'>{html.escape(warmup['question'])}</p>"
            f"<ul style='margin:0 0 10px;padding-left:18px;'>{opts_html}</ul>"
            f"<p style='margin:0;font-size:13px;color:#334155;'><strong>Answer:</strong> {html.escape(warmup['correct_label'])} — {html.escape(warmup['explanation'])}</p>"
            f"</div>"
        )

    html_body = f"""
    <div style="font-family:system-ui,-apple-system,sans-serif;max-width:620px;margin:0 auto;color:#0f172a;">
      <h2 style="margin-bottom:4px;color:#4f46e5;">ScholarAim Morning Brief</h2>
      <p style="margin-top:0;color:#64748b;">{html.escape(date_str)} · {html.escape(str(user.get('name', username)))}</p>
      <div style="display:flex;gap:16px;padding:12px 16px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;margin-bottom:16px;">
        <div><div style="font-size:12px;color:#64748b;">Weighted GPA</div><div style="font-size:20px;font-weight:700;">{w_gpa}</div></div>
        <div><div style="font-size:12px;color:#64748b;">Unweighted</div><div style="font-size:20px;font-weight:700;">{uw_gpa}</div></div>
        <div><div style="font-size:12px;color:#64748b;">Overdue</div><div style="font-size:20px;font-weight:700;">{len(overdue)}</div></div>
      </div>
      <h3 style="margin:12px 0 6px;">Current Classes</h3>
      <table style="width:100%;border-collapse:collapse;font-size:14px;">{class_rows_html}</table>
      <h3 style="margin:16px 0 6px;">Overdue &amp; Missing</h3>
      <ul style="margin:0;padding-left:18px;font-size:14px;">{overdue_html}</ul>
      <h3 style="margin:16px 0 6px;">Upcoming Tasks</h3>
      <ul style="margin:0;padding-left:18px;font-size:14px;">{upcoming_html}</ul>
      {warmup_html}
    </div>
    """

    return {
        "subject": subject,
        "plain_body": "\n".join(txt_lines),
        "html_body": html_body,
        "gpa": gpa,
        "overdue_count": len(overdue),
        "upcoming_count": len(upcoming),
        "has_warmup": warmup is not None,
    }


def send_digest_email(
    *,
    sender_email: str,
    app_password: str,
    recipient_email: str,
    subject: str,
    plain_body: str,
    html_body: str,
) -> None:
    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"] = sender_email
    msg["To"] = recipient_email
    msg.attach(MIMEText(plain_body, "plain", "utf-8"))
    msg.attach(MIMEText(html_body, "html", "utf-8"))

    context = ssl.create_default_context()
    for attempt, delay in enumerate((0, 10, 20), start=1):
        if delay:
            time.sleep(delay)
        try:
            with smtplib.SMTP_SSL("smtp.gmail.com", 465, context=context, timeout=30) as server:
                server.login(sender_email, app_password)
                server.sendmail(sender_email, [recipient_email], msg.as_string())
            return
        except smtplib.SMTPAuthenticationError:
            raise
        except (smtplib.SMTPServerDisconnected, smtplib.SMTPConnectError, TimeoutError, ConnectionError, OSError):
            if attempt >= 3:
                raise


def run_digest(*, username: str = "283317", dry_run: bool = False) -> dict[str, Any]:
    digest = build_morning_digest(username=username)
    sender = os.getenv("GMAIL_ADDRESS", "").strip()
    recipient = os.getenv("DIGEST_RECIPIENT_EMAIL", sender).strip()
    app_password = os.getenv("GMAIL_APP_PASSWORD", "").strip()
    if dry_run or not (sender and recipient and app_password):
        return {"sent": False, "dry_run": True, "subject": digest["subject"], "has_warmup": digest["has_warmup"]}
    send_digest_email(
        sender_email=sender,
        app_password=app_password,
        recipient_email=recipient,
        subject=digest["subject"],
        plain_body=digest["plain_body"],
        html_body=digest["html_body"],
    )
    return {"sent": True, "recipient": recipient, "subject": digest["subject"], "has_warmup": digest["has_warmup"]}


def main() -> int:
    parser = argparse.ArgumentParser(description="Run ScholarAim Morning Digest (GPA + tasks + AP warm-up).")
    parser.add_argument("--username", default=os.getenv("DIGEST_USERNAME", "283317"))
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    res = run_digest(username=args.username, dry_run=args.dry_run)
    print(f"[ScholarAim Digest] {res}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
