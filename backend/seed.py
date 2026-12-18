"""Seed realistic Demo Student data for ScholarAim v1."""

from __future__ import annotations

import json
from datetime import datetime

from .config import DEFAULT_SETTINGS, letter_from_percent
from .database import db_session


def seed_demo_data() -> None:
    """Create the Demo Student user and realistic high school records if not already seeded."""
    with db_session() as conn:
        existing = conn.execute("SELECT id FROM users WHERE username = 'demo_student'").fetchone()
        if existing:
            return

        now_str = datetime.now().strftime("%b %d, %I:%M %p")
        cur = conn.execute(
            """
            INSERT INTO users (
                username, name, role, grade_level, school_name, is_demo,
                hac_connected, hac_url, canvas_connected, class_rank,
                settings_json, last_synced_at
            ) VALUES (?, ?, 'student', 10, 'Panther Creek High School', 1, 1, ?, 0, ?, ?, ?)
            """,
            (
                "demo_student",
                "Maya Patel",
                "https://hac.friscoisd.org",
                "38 of 512 (Top 8%)",
                json.dumps(DEFAULT_SETTINGS),
                now_str,
            ),
        )
        user_id = cur.lastrowid

        # Realistic high school classes across A/B days (4 periods each)
        sample_classes = [
            ("SCI21100", "AP Biology", "Laura Roden", "rodenl@friscoisd.org", "B225", "1", "B", "S1", "AP", 1.0, 88.0, 96.75),
            ("FNA25150", "Band E: YR 1 S1", "Antuon Lopez-Leon", "lopezleona@friscoisd.org", "F113", "2", "B", "S1", "Reg", 1.0, 100.0, 100.0),
            ("ELA21100", "Debate I", "Journey O'Neal", "onealj@friscoisd.org", "B311", "3", "B", "S1", "Reg", 1.0, 100.0, 96.67),
            ("ELA11500", "GT Humanities I / Eng 1 Adv", "Gladys Hopkins", "hopkinsgl@friscoisd.org", "B330", "4", "B", "S1", "Adv", 1.0, 97.9, 93.27),
            ("FNA25141", "Percussion YR 1 S1", "Antuon Lopez-Leon", "lopezleona@friscoisd.org", "F113", "1", "A", "S1", "Reg", 1.0, 97.4, 93.43),
            ("MTH23200", "Geometry Advanced", "Daniel Jorgensen", "jorgensend@friscoisd.org", "B210", "2", "A", "S1", "Adv", 1.0, 97.0, 99.2),
            ("SST21100", "AP Human Geography", "Tyler Garrigus", "garrigust@friscoisd.org", "B114", "3", "A", "S1", "AP", 1.0, 98.3, 96.0),
            ("TEC21250", "AP Computer Science Prin", "Gerry Skiles", "skilesg@friscoisd.org", "B260", "4", "A", "S1", "AP", 1.0, 99.4, 93.0),
        ]

        class_ids: dict[str, int] = {}
        for code, name, t_name, t_email, room, period, day, sem, tier, credits, q1, q2 in sample_classes:
            c_cur = conn.execute(
                """
                INSERT INTO classes (
                    user_id, course_code, name, teacher_name, teacher_email, room,
                    period, day_type, semester, tier, credits, q1, q2, percent, letter_grade
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    user_id, code, name, t_name, t_email, room, period, day, sem,
                    tier, credits, q1, q2, q2, letter_from_percent(q2),
                ),
            )
            class_ids[name] = c_cur.lastrowid

        # Realistic assignments (mix of graded HAC items, upcoming tasks, and 1 overdue item)
        sample_assignments = [
            (class_ids["AP Biology"], "Signal Transduction Progress Check", "Progress", 75.0, 100.0, "2026-12-03", 1, 0, "hac", "Dec 3"),
            (class_ids["AP Biology"], "Unit 5 Cellular Respiration Lab", "Assessments", 98.0, 100.0, "2026-12-01", 1, 0, "hac", "Dec 1"),
            (class_ids["AP Human Geography"], "Unit 4 Political Patterns MCQ", "Assessments", 90.0, 100.0, "2026-12-02", 1, 0, "hac", "Dec 2"),
            (class_ids["AP Human Geography"], "Unit 4 FRQ Writing", "Progress", 100.0, 100.0, "2026-12-04", 1, 0, "hac", "Dec 4"),
            (class_ids["GT Humanities I / Eng 1 Adv"], "Essay Draft: Rhetoric Analysis", "Assessments", None, 100.0, "2026-12-06", 0, 0, "canvas", ""),
            (class_ids["Geometry Advanced"], "Math Set 7: Triangle Proofs", "Progress", None, 100.0, "2026-12-04", 0, 1, "canvas", ""),
            (class_ids["AP Computer Science Prin"], "Python Loops Mini-Project", "Assessments", 93.0, 100.0, "2026-11-29", 1, 0, "hac", "Nov 29"),
            (class_ids["Debate I"], "Cross-Ex Brief Outline", "Progress", None, 100.0, "2026-12-08", 0, 0, "manual", ""),
        ]
        for cid, title, cat, score, total, due, comp, missing, src, posted in sample_assignments:
            conn.execute(
                """
                INSERT INTO assignments (
                    user_id, class_id, title, category, score, total_points,
                    due_date, completed, is_missing, source, posted_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (user_id, cid, title, cat, score, total, due, comp, missing, src, posted),
            )

        # Past transcript rows (including an EA credit-by-exam example)
        transcript_rows = [
            ("2025-2026", "Grade 08", "03100500", "Algebra 1 Adv HS", "Adv", 98.0, 98.0, 98.0, 1.0, 0, 1),
            ("2025-2026", "Grade 08", "03810100", "Health Education", "Reg", None, 100.0, 100.0, 0.5, 0, 1),
            ("2025-2026", "Grade 08", "PES00051", "Lifetime Fit Wellness", "Reg", 98.0, 97.0, 97.5, 1.0, 0, 1),
            ("2025-2026", "Grade 08", "03996000", "Other Foreign Lang 4", "Reg", None, 91.0, 91.0, 1.0, 1, 0),
        ]
        for yr, gl, code, name, tier, s1, s2, fin, cr, ea, inc in transcript_rows:
            conn.execute(
                """
                INSERT INTO transcript_courses (
                    user_id, school_year, grade_level, course_code, name,
                    tier, sem1, sem2, final_grade, credits, is_ea, is_included
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (user_id, yr, gl, code, name, tier, s1, s2, fin, cr, ea, inc),
            )

        # Interim progress snapshots
        for dt, mult in [("09/18/2026", -1), ("10/30/2026", 0), ("11/20/2026", 1)]:
            for _, name, t_name, _, room, period, _, _, _, _, q1, q2 in sample_classes:
                val = int((q2 or q1 or 95) + mult)
                conn.execute(
                    """
                    INSERT INTO interim_progress (
                        user_id, report_date, period, course_name, teacher_name, room, progress_grade
                    ) VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (user_id, dt, period, name, t_name, room, str(min(100, val))),
                )

        # Sample attendance events (e.g. absent Dec 2, leaving early Nov 12)
        attendance_events = [
            ("2026-12-02", "Wed", "All Periods Absent · Excused Illness", "Absence", "all", "red"),
            ("2026-11-12", "Thu", "Period 4 · Leaving Early 4:01 PM · Medical", "Leaving Early", "4", "amber"),
            ("2026-10-15", "Thu", "Period 1 · Tardy 9:05 AM", "Tardy", "1", "amber"),
        ]
        for edate, dlabel, det, cat, periods, col in attendance_events:
            conn.execute(
                """
                INSERT INTO attendance_events (user_id, event_date, day_label, details, category)
                VALUES (?, ?, ?, ?, ?)
                """,
                (user_id, edate, dlabel, f"{det} [periods:{periods},color:{col}]", cat),
            )

        # Starter 4-year college plan & extracurriculars
        p_cur = conn.execute(
            "INSERT INTO college_plans (user_id, target_college, endorsement) VALUES (?, 'UT Austin', 'STEM & Multidisciplinary')",
            (user_id,),
        )
        plan_id = p_cur.lastrowid

        plan_courses = [
            ("Mathematics", 8, "MTH111", "Algebra 1 Adv HS", "Adv", 1.0, "completed"),
            ("Mathematics", 9, "MTH232", "Geometry Adv", "Adv", 1.0, "in_progress"),
            ("Mathematics", 10, "MTH332", "Algebra 2 Adv", "Adv", 1.0, "requested"),
            ("Mathematics", 11, "MTH440", "AP Precalculus", "AP", 1.0, "planned"),
            ("Mathematics", 12, "MTH540", "AP Calculus BC", "AP", 1.0, "planned"),
            ("Science", 9, "SCI211", "AP Biology", "AP", 1.0, "in_progress"),
            ("Science", 10, "SCI344", "AP Physics 1", "AP", 1.0, "requested"),
            ("Language Arts", 9, "ELA115", "GT Humanities I / Eng 1 Adv", "Adv", 1.0, "in_progress"),
            ("Language Arts", 10, "ELA220", "English 2 Adv", "Adv", 1.0, "requested"),
            ("Social Studies", 9, "SST211", "AP Human Geography", "AP", 1.0, "in_progress"),
            ("Social Studies", 10, "SST224", "GT Humanities 2 / AP World", "AP", 1.0, "requested"),
            ("Technology", 9, "TEC212", "AP Computer Science Prin", "AP", 1.0, "in_progress"),
            ("Technology", 10, "TEC312", "Computer Science 1 Adv", "Adv", 1.0, "requested"),
        ]
        for subj, gl, code, cname, tier, cr, st in plan_courses:
            conn.execute(
                """
                INSERT INTO college_courses (
                    plan_id, subject_area, grade_level, course_code, course_name, tier, credits, status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (plan_id, subj, gl, code, cname, tier, cr, st),
            )

        activities = [
            ("Robotics Club", 5.0, ["M", "W"], "indigo"),
            ("Peer Tutoring & Volunteering", 2.0, ["T", "Th"], "amber"),
            ("Debate Practice", 4.0, ["Th", "F"], "indigo"),
        ]
        for aname, hrs, days, col in activities:
            conn.execute(
                "INSERT INTO activities (plan_id, name, hours_per_week, days_json, color) VALUES (?, ?, ?, ?, ?)",
                (plan_id, aname, hrs, json.dumps(days), col),
            )
