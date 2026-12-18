"""HAC (Home Access Center) sync & FISD GPA calculation helpers.

Reuses the zero-dependency HAC client from fisd-gpa-agent when available,
and persists live classwork, report card, schedule, and transcript data into SQLite.
"""

from __future__ import annotations

import importlib.util
import re
import sys
import urllib.parse
import urllib.request
from datetime import datetime
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

from .config import TIER_MAX_POINTS, classify_course_tier, letter_from_percent
from .database import db_session


def _load_fisd_hac_module():
    """Load bundled backend.hac_client (falling back to sibling fisd-gpa-agent if present)."""
    try:
        from . import hac_client as bundled_mod
        return bundled_mod
    except Exception:
        pass
    candidate = Path(__file__).resolve().parent.parent.parent / "fisd-gpa-agent" / "hac_client.py"
    if not candidate.exists():
        return None
    if "fisd_hac_client" in sys.modules:
        return sys.modules["fisd_hac_client"]
    spec = importlib.util.spec_from_file_location("fisd_hac_client", candidate)
    if spec is None or spec.loader is None:
        return None
    mod = importlib.util.module_from_spec(spec)
    sys.modules["fisd_hac_client"] = mod
    spec.loader.exec_module(mod)
    return mod


class _ScheduleTableParser(HTMLParser):
    """Parse HAC Schedule table rows including mailto teacher links, periods, rooms, and A/B days."""

    def __init__(self) -> None:
        super().__init__()
        self.rows: list[dict[str, Any]] = []
        self._in_table = False
        self._in_tr = False
        self._in_cell = False
        self._is_header = False
        self._headers: list[str] = []
        self._cur_cells: list[str] = []
        self._cell_buf: list[str] = []
        self._cur_mailto = ""

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        amap = {k.lower(): (v or "") for k, v in attrs}
        if t == "table" and "Schedule" in amap.get("id", ""):
            self._in_table = True
        elif self._in_table and t == "tr":
            self._in_tr = True
            self._is_header = "header" in amap.get("class", "").lower()
            self._cur_cells = []
            self._cur_mailto = ""
        elif self._in_tr and t in ("td", "th"):
            self._in_cell = True
            self._cell_buf = []
            if t == "th":
                self._is_header = True
        elif self._in_cell and t == "a":
            href = amap.get("href", "")
            if href.lower().startswith("mailto:"):
                self._cur_mailto = href[7:].split("?")[0].strip()

    def handle_data(self, data: str) -> None:
        if self._in_cell:
            self._cell_buf.append(data)

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if self._in_cell and t in ("td", "th"):
            txt = " ".join("".join(self._cell_buf).split())
            self._cur_cells.append(txt)
            self._in_cell = False
        elif self._in_tr and t == "tr":
            if self._is_header and not self._headers and self._cur_cells:
                self._headers = [c.lower() for c in self._cur_cells]
            elif self._cur_cells and self._headers:
                row_dict: dict[str, Any] = {"_mailto": self._cur_mailto}
                for i, h in enumerate(self._headers):
                    if i < len(self._cur_cells):
                        row_dict[h] = self._cur_cells[i]
                self.rows.append(row_dict)
            self._in_tr = False
        elif self._in_table and t == "table":
            self._in_table = False


def parse_schedule_html(html: str) -> list[dict[str, Any]]:
    """Extract course schedule entries (course, description, period, teacher, room, days)."""
    parser = _ScheduleTableParser()
    parser.feed(html)
    results: list[dict[str, Any]] = []
    for r in parser.rows:
        course_code = ""
        desc = ""
        period = ""
        teacher = ""
        room = ""
        days = ""
        marking = ""
        for k, v in r.items():
            if k == "_mailto":
                continue
            if "marking" in k or "term" in k:
                marking = v
            elif "request" in k:
                # Ignore request-type rows if encountered
                marking = "REQUEST"
            elif "course" in k and not course_code:
                course_code = v
            elif "description" in k or "class" in k:
                desc = v
            elif "period" in k:
                period = v
            elif "teacher" in k:
                teacher = v
            elif "room" in k:
                room = v
            elif "day" in k:
                days = v.upper().replace(",", "").replace(" ", "")
        if (not desc and not course_code) or course_code.strip().lower() == "course" or marking == "REQUEST":
            continue

        # Normalize A/B day representation (e.g., "A", "B", "AB", "A/B")
        day_norm = "AB"
        has_a = "A" in days
        has_b = "B" in days
        if not has_a and not has_b:
            p_up = period.upper()
            has_a = "A" in p_up and "ADV" not in p_up
            has_b = "B" in p_up
        if has_a and has_b:
            day_norm = "AB"
        elif has_a:
            day_norm = "A"
        elif has_b:
            day_norm = "B"

        results.append({
            "course_code": course_code.strip(),
            "description": desc.strip(),
            "period": period.strip() or "—",
            "teacher_name": teacher.strip(),
            "teacher_email": r.get("_mailto", ""),
            "room": room.strip(),
            "day_type": day_norm,
            "semester": marking.strip() or "S1",
        })
    return results


def _subject_from_course(course_code: str, name: str) -> str:
    """Infer 4-Year Planner subject area from FISD course code or title."""
    c = (course_code or "").upper().strip()
    n = (name or "").upper().strip()
    if c.startswith(("MTH", "MAT")) or any(w in n for w in ("ALGEBRA", "ALG ", "ALG1", "ALG2", "GEOMETRY", "GEOM", "CALCULUS", "STATISTICS", "MATH")):
        return "Mathematics"
    if c.startswith("SCI") or any(w in n for w in ("BIOLOGY", "CHEMISTRY", "PHYSICS", "ANATOMY", "ENVIRONMENTAL")):
        return "Science"
    if c.startswith(("ELA", "ENG")) or any(w in n for w in ("ENGLISH", "HUMANITIES", "DEBATE", "SPEECH", "WRITING")):
        return "Language Arts"
    if c.startswith(("SST", "SOC")) or any(w in n for w in ("HISTORY", "GEOGRAPHY", "GOVERNMENT", "ECONOMICS", "PSYCHOLOGY")):
        return "Social Studies"
    if (
        c.startswith(("FLG", "WL", "LOTE", "0399", "0341", "0342", "0343", "0344", "0345", "0346", "0347", "0348", "0349", "114"))
        or re.search(r"\b(OTHR|OTHER)\s*FL\s*[1-6]?\b", n)
        or any(
            w in n
            for w in (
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
        )
    ):
        return "World Languages"
    if c.startswith(("TEC", "CTE", "CS")) or any(w in n for w in ("COMPUTER", "PYTHON", "ENGINEERING", "ROBOTICS", "CYBER")):
        return "Technology"
    if c.startswith(("FNA", "ART", "MUS")) or any(w in n for w in ("BAND", "PERCUSSION", "CHOIR", "ORCHESTRA", "ART", "THEATRE")):
        return "Fine Arts"
    return "Electives"


def parse_student_name(html: str) -> str | None:
    """Extract student's real full name from HAC page HTML."""
    if not html:
        return None
    patterns = [
        r'id=["\']plnMain_lblStudentName["\'][^>]*>\s*([^<]+?)\s*<',
        r'class=["\'][^"\']*sg-banner-menu-element[^"\']*["\'][^>]*>\s*<span[^>]*>\s*([^<]+?)\s*</span>',
        r'class=["\'][^"\']*sg-banner-text[^"\']*["\'][^>]*>\s*([^<]+?)\s*<',
        r'Student\s*Name\s*:?\s*</[^>]+>\s*<[^>]+>\s*([^<]+?)\s*<',
    ]
    for pat in patterns:
        m = re.search(pat, html, re.IGNORECASE | re.DOTALL)
        if m:
            raw = " ".join(m.group(1).split()).strip()
            if not raw or raw.isdigit() or "home access" in raw.lower():
                continue
            # Convert "Last, First" -> "First Last"
            if "," in raw:
                parts = [p.strip() for p in raw.split(",", 1)]
                if len(parts) == 2 and parts[0] and parts[1]:
                    return f"{parts[1]} {parts[0]}"
            return raw
    return None


class _GenericTableParser(HTMLParser):
    """Parse all HTML tables with headers/rows for Career Plan & Course Requests."""

    def __init__(self) -> None:
        super().__init__()
        self.tables: list[dict[str, Any]] = []
        self._in_table = False
        self._depth = 0
        self._in_tr = False
        self._is_header = False
        self._in_cell = False
        self._buf: list[str] = []
        self._row: list[str] = []
        self._cur_table: dict[str, Any] | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        amap = {k.lower(): (v or "") for k, v in attrs}
        if t == "table":
            if not self._in_table:
                self._in_table = True
                self._depth = 1
                self._cur_table = {"id": amap.get("id", ""), "headers": [], "rows": []}
            else:
                self._depth += 1
        elif self._in_table and self._depth == 1:
            if t == "tr":
                self._in_tr = True
                self._is_header = "header" in amap.get("class", "").lower()
                self._row = []
            elif t in ("td", "th") and self._in_tr:
                self._in_cell = True
                self._buf = []
                if t == "th":
                    self._is_header = True

    def handle_data(self, data: str) -> None:
        if self._in_cell:
            self._buf.append(data)

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if self._in_table and self._depth == 1:
            if t in ("td", "th") and self._in_cell:
                self._row.append(" ".join("".join(self._buf).split()))
                self._in_cell = False
            elif t == "tr" and self._in_tr and self._cur_table is not None:
                if self._is_header and not self._cur_table["headers"] and self._row:
                    self._cur_table["headers"] = [c.lower() for c in self._row]
                elif any(self._row):
                    if not self._cur_table["headers"]:
                        self._cur_table["headers"] = [c.lower() for c in self._row]
                    else:
                        self._cur_table["rows"].append(self._row)
                self._in_tr = False
        if t == "table" and self._in_table:
            self._depth -= 1
            if self._depth == 0:
                if self._cur_table and self._cur_table["rows"]:
                    self.tables.append(self._cur_table)
                self._cur_table = None
                self._in_table = False


def parse_career_plan_html(html: str) -> tuple[list[dict[str, Any]], str | None]:
    """Extract 4-Year Career Plan courses & endorsement from HAC CareerPlan HTML."""
    if not html:
        return [], None
    endorsement: str | None = None
    end_m = re.search(r"Endorsement[^<:]*:?\s*</[^>]+>\s*<[^>]+>\s*([^<]{3,80})<", html, re.IGNORECASE)
    if end_m:
        endorsement = " ".join(end_m.group(1).split()).strip()

    parser = _GenericTableParser()
    parser.feed(html)
    courses: list[dict[str, Any]] = []
    for tbl in parser.tables:
        headers = tbl["headers"]
        for row in tbl["rows"]:
            rmap = {headers[i]: row[i] for i in range(min(len(headers), len(row)))}
            code = ""
            name = ""
            grade = 9
            credits = 1.0
            status = "planned"
            subj_hint = ""
            for k, v in rmap.items():
                if not v:
                    continue
                if "course" in k and ("id" in k or "code" in k or "num" in k):
                    code = v
                elif "course" in k or "description" in k or "title" in k or "name" in k:
                    if not name:
                        name = v
                elif "grade" in k:
                    gm = re.search(r"(8|9|10|11|12)", v)
                    if gm:
                        grade = int(gm.group(1))
                elif "credit" in k:
                    try:
                        credits = float(re.sub(r"[^0-9.]", "", v) or "1.0")
                    except ValueError:
                        credits = 1.0
                elif "subject" in k or "department" in k or "area" in k:
                    subj_hint = v
                elif "status" in k or "complete" in k:
                    vl = v.lower()
                    if "comp" in vl or "pass" in vl or "earned" in vl or vl == "y":
                        status = "completed"
                    elif "prog" in vl or "curr" in vl or "sched" in vl:
                        status = "in_progress"
                    elif "req" in vl:
                        status = "requested"
            if not name and code:
                name = code
            if not name or len(name) < 2:
                continue
            subj = _subject_from_course(code, f"{subj_hint} {name}")
            courses.append({
                "subject_area": subj,
                "grade_level": grade,
                "course_code": code,
                "course_name": name,
                "tier": classify_course_tier(name, code),
                "credits": credits,
                "status": status,
            })
    return courses, endorsement


def parse_course_requests_html(html: str, default_grade: int = 10) -> list[dict[str, Any]]:
    """Extract Course Requests from HAC Classes -> Requests HTML."""
    if not html:
        return []
    parser = _GenericTableParser()
    parser.feed(html)
    requests_list: list[dict[str, Any]] = []
    for tbl in parser.tables:
        headers = tbl["headers"]
        if not any("course" in h or "description" in h or "request" in h for h in headers):
            continue
        for row in tbl["rows"]:
            rmap = {headers[i]: row[i] for i in range(min(len(headers), len(row)))}
            code = ""
            name = ""
            credits = 1.0
            for k, v in rmap.items():
                if not v:
                    continue
                if "course" in k and ("id" in k or "code" in k or "num" in k):
                    code = v
                elif "description" in k or "course" in k or "title" in k or "name" in k:
                    if not name:
                        name = v
                elif "credit" in k:
                    try:
                        credits = float(re.sub(r"[^0-9.]", "", v) or "1.0")
                    except ValueError:
                        credits = 1.0
            if not name and code:
                name = code
            if (
                not name
                or len(name) < 2
                or "no course requests" in name.lower()
                or "total :" in name.lower()
                or name.lower().endswith("total:")
                or re.match(r"^\d{2}\.\s", name)
            ):
                continue
            # Extract trailing course code like "English 2 Adv YR (ELA12200Y)"
            m_code = re.match(r"^(.*?)\s*\(([A-Za-z0-9-]+)\)\s*$", name)
            if m_code and not code:
                name = m_code.group(1).strip()
                code = m_code.group(2).strip()
            requests_list.append({
                "subject_area": _subject_from_course(code, name),
                "grade_level": default_grade,
                "course_code": code,
                "course_name": name,
                "tier": classify_course_tier(name, code),
                "credits": credits,
                "status": "requested",
            })
    return requests_list


def _classify_attendance_category(text: str, color_hex: str = "") -> tuple[str, str]:
    """Normalize HAC attendance code/description/color into (category, color_tag)."""
    low = (text or "").lower()
    if any(k in low for k in ("school closed", "holiday", "no school", "staff development", "bad weather", "non-instructional")):
        return "School Closed", "gray"
    if any(k in low for k in ("unexcused", "unresolved", "truant")):
        return "Unexcused Absence", "red"
    if any(k in low for k in ("excused", "nurse sent home", "doctor note", "parent note", "religious", "exempt", "homebound", "immigration")):
        return "Excused Absence", "yellow"
    if any(k in low for k in ("leaving early", "early", "check out", "checkout", "dismissal", "left")):
        return "Leaving Early", "brown"
    if any(k in low for k in ("tardy", "late", "tdy", "missed bus")):
        return "Tardy", "blue"
    if any(k in low for k in ("field trip", "school related", "school-related", "school business", "extracurricular", "activity", "testing", "uil", "college visit", "nurse office", "medical appointment", "present", "principal office", "drivers license")):
        return "School Activity", "green"
    if any(k in low for k in ("absent", "absence", "abs", "suspension", "iss", "daep")):
        return "Unexcused Absence", "red"

    # Fallback: classify by Frisco ISD HAC Color Legend hex value
    m = re.match(r"^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$", (color_hex or "").lower())
    if m:
        r, g, b = int(m.group(1), 16), int(m.group(2), 16), int(m.group(3), 16)
        if abs(r - g) < 18 and abs(g - b) < 18 and r >= 165:
            return "School Closed", "gray"
        if r >= 195 and g <= 70 and b <= 70:
            return "Unexcused Absence", "red"
        if r >= 200 and g >= 150 and b <= 85:
            return "Excused Absence", "yellow"
        if b >= 160 and r <= 85 and g <= 85:
            return "Tardy", "blue"
        if g >= 140 and r <= 95 and b <= 95:
            return "School Activity", "green"
        if 95 <= r <= 190 and 50 <= g <= 135 and b <= 55:
            return "Leaving Early", "brown"
    return "Excused Absence", "yellow"


def _extract_periods_tag(details: str) -> str:
    """Extract period numbers from HAC attendance tooltip details."""
    found = re.findall(r"(?:period|per\.?|p)\s*#?\s*(\d+|adv)", details or "", re.IGNORECASE)
    unique = []
    for p in found:
        pu = p.upper()
        if pu not in unique:
            unique.append(pu)
    if len(unique) >= 4 or "all period" in (details or "").lower() or "full day" in (details or "").lower():
        return "all"
    if unique:
        return ",".join(unique)
    return "all"


class _AttendancePageParser(HTMLParser):
    """Parse eSchoolPLUS HAC Attendance MonthlyView ASP.NET calendar, legend, and postback fields."""

    def __init__(self) -> None:
        super().__init__()
        self.hidden_inputs: dict[str, str] = {}
        self.form_action: str = ""
        self.prev_postback: tuple[str, str] | None = None
        self.month_year: str = ""
        self.legend: dict[str, str] = {}
        self.day_cells: list[dict[str, str]] = []

        self._in_cal = False
        self._cal_depth = 0
        self._in_legend = False
        self._legend_depth = 0
        self._in_td = False
        self._td_attrs: dict[str, str] = {}
        self._td_buf: list[str] = []
        self._td_child_titles: list[str] = []
        self._td_child_bgs: list[str] = []
        self._legend_row_cells: list[tuple[str, str]] = []
        self._in_legend_tr = False

    @staticmethod
    def _norm_color(raw: str) -> str:
        c = (raw or "").strip().lower()
        if not c:
            return ""
        m_rgb = re.match(r"rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)", c)
        if m_rgb:
            r, g, b = int(m_rgb.group(1)), int(m_rgb.group(2)), int(m_rgb.group(3))
            return f"#{r:02x}{g:02x}{b:02x}"
        return c

    @classmethod
    def _extract_bg(cls, amap: dict[str, str]) -> str:
        style = amap.get("style", "")
        m = re.search(r"background(?:-color)?\s*:\s*([^;]+)", style or "", re.IGNORECASE)
        if m:
            return cls._norm_color(m.group(1))
        if amap.get("bgcolor"):
            return cls._norm_color(amap.get("bgcolor", ""))
        return ""

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        amap = {k.lower(): (v or "") for k, v in attrs}
        el_id = amap.get("id", "")
        cls = amap.get("class", "")

        if t == "form" and not self.form_action and amap.get("action"):
            self.form_action = amap.get("action", "")

        if t == "input":
            name = amap.get("name", "")
            if name and amap.get("type", "").lower() in ("hidden", ""):
                self.hidden_inputs[name] = amap.get("value", "")

        if t == "table" and not self._in_cal and ("cldattendance" in el_id.lower() or "sg-asp-calendar" in cls.lower()):
            # Avoid matching nested header sub-tables like "sg-asp-calendar-header"
            if "header" not in cls.lower():
                self._in_cal = True
                self._cal_depth = 1
                return
        elif self._in_cal and t == "table":
            self._cal_depth += 1

        if t == "table" and not self._in_legend and ("legend" in el_id.lower() or "legend" in cls.lower()):
            self._in_legend = True
            self._legend_depth = 1
            return
        elif self._in_legend and t == "table":
            self._legend_depth += 1

        if self._in_cal and t == "a":
            href = amap.get("href", "")
            title_attr = amap.get("title", "").lower()
            m_pb = re.search(r"__doPostBack\(['\"]([^'\"]+)['\"]\s*,\s*['\"]([^'\"]+)['\"]\)", href)
            if m_pb and m_pb.group(2).startswith("V") and "next" not in title_attr:
                if "previous" in title_attr or not self.prev_postback:
                    self.prev_postback = (m_pb.group(1), m_pb.group(2))

        if self._in_cal and self._in_td and t not in ("td", "th"):
            ch_title = (amap.get("title") or "").strip()
            if ch_title and "go to the" not in ch_title.lower():
                self._td_child_titles.append(ch_title)
            ch_bg = self._extract_bg(amap)
            if ch_bg:
                self._td_child_bgs.append(ch_bg)

        if self._in_cal and t in ("td", "th"):
            self._in_td = True
            self._td_attrs = amap
            self._td_buf = []
            self._td_child_titles = []
            self._td_child_bgs = []

        if self._in_legend and t == "tr":
            self._in_legend_tr = True
            self._legend_row_cells = []
        elif self._in_legend and self._in_legend_tr and t in ("td", "th"):
            self._in_td = True
            self._td_attrs = amap
            self._td_buf = []
            self._td_child_titles = []
            self._td_child_bgs = []

    def handle_data(self, data: str) -> None:
        if self._in_td:
            self._td_buf.append(data)

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if self._in_td and t in ("td", "th"):
            txt = " ".join("".join(self._td_buf).split()).strip()
            bg = self._extract_bg(self._td_attrs) or (self._td_child_bgs[0] if self._td_child_bgs else "")
            if self._in_cal:
                m_my = re.search(
                    r"\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})\b",
                    txt,
                    re.IGNORECASE,
                )
                if m_my and not self.month_year:
                    self.month_year = f"{m_my.group(1)} {m_my.group(2)}"
                else:
                    combined_title = (self._td_attrs.get("title") or "").strip()
                    if self._td_child_titles:
                        child_joined = "\n".join(self._td_child_titles)
                        combined_title = f"{combined_title}\n{child_joined}".strip() if combined_title else child_joined
                    self.day_cells.append({
                        "text": txt,
                        "title": combined_title,
                        "class": self._td_attrs.get("class") or "",
                        "bg": bg,
                    })
            elif self._in_legend and self._in_legend_tr:
                self._legend_row_cells.append((bg, txt))
            self._in_td = False

        if self._in_legend and t == "tr" and self._in_legend_tr:
            self._in_legend_tr = False
            cur_bg = ""
            for bg, txt in self._legend_row_cells:
                if bg and bg not in ("#ffffff", "white", "transparent"):
                    cur_bg = bg
                elif cur_bg and txt:
                    self.legend[cur_bg] = txt
                    cur_bg = ""

        if self._in_cal and t == "table":
            self._cal_depth -= 1
            if self._cal_depth <= 0:
                self._in_cal = False
        if self._in_legend and t == "table":
            self._legend_depth -= 1
            if self._legend_depth <= 0:
                self._in_legend = False


def parse_attendance_month_html(html: str) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Parse one month of HAC Attendance MonthlyView HTML into structured attendance_events rows."""
    if not html:
        return [], {"month_year": "", "prev_postback": None, "hidden_inputs": {}}

    parser = _AttendancePageParser()
    parser.feed(html)

    month_year = parser.month_year
    if not month_year:
        m_my = re.search(
            r"\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})\b",
            html,
            re.IGNORECASE,
        )
        if m_my:
            month_year = f"{m_my.group(1)} {m_my.group(2)}"

    meta = {
        "month_year": month_year,
        "prev_postback": parser.prev_postback,
        "hidden_inputs": parser.hidden_inputs,
        "form_action": parser.form_action,
    }
    if not month_year:
        return [], meta

    try:
        dt_month = datetime.strptime(month_year, "%B %Y")
    except ValueError:
        return [], meta

    events: list[dict[str, Any]] = []
    neutral_bgs = {"", "#ffffff", "white", "transparent", "#f4f4f4", "#eeeeee", "#e5e5e5", "#cccccc", "#dcdcdc", "#f9f9f9"}

    for cell in parser.day_cells:
        cls_low = cell["class"].lower()
        if "other-month" in cls_low or "othermonth" in cls_low or "header" in cls_low:
            continue
        m_day = re.match(r"^(\d{1,2})(?:\s+(.*))?$", cell["text"])
        if not m_day:
            continue
        day_num = int(m_day.group(1))
        extra_text = (m_day.group(2) or "").strip()
        if day_num < 1 or day_num > 31:
            continue

        title = " · ".join(line.strip() for line in cell["title"].splitlines() if line.strip())
        bg = cell["bg"]
        legend_label = parser.legend.get(bg, "")

        # Ignore plain present days with no tooltip, no attendance code, and neutral/no background
        has_flag = bool(title) or bool(extra_text) or bool(legend_label) or (bg not in neutral_bgs and "rgb(255, 255, 255)" not in bg)
        if not has_flag:
            continue

        raw_desc = title or legend_label or extra_text
        category, color_tag = _classify_attendance_category(raw_desc, bg)
        if category == "School Closed":
            continue
        if not raw_desc:
            raw_desc = category

        try:
            dt_day = datetime(dt_month.year, dt_month.month, day_num)
        except ValueError:
            continue

        periods_tag = _extract_periods_tag(raw_desc)
        full_details = f"{raw_desc} [periods:{periods_tag},color:{color_tag}]"

        events.append({
            "event_date": dt_day.strftime("%Y-%m-%d"),
            "day_label": dt_day.strftime("%a"),
            "details": full_details,
            "category": category,
        })

    return events, meta


def fetch_all_hac_attendance(client: Any, max_months: int = 10) -> list[dict[str, Any]]:
    """Fetch current and prior school-year months from HAC Attendance -> Month View."""
    all_events: dict[tuple[str, str], dict[str, Any]] = {}
    html = ""
    base_post_url = f"{client.base_url}/HomeAccess/Content/Attendance/MonthlyView.aspx"

    # Try HAC Attendance Month View routes in order (direct legacy iframe + MVC wrapper routes)
    candidate_paths = (
        "/HomeAccess/Content/Attendance/MonthlyView.aspx",
        "/HomeAccess/Attendance/MonthView",
        "/HomeAccess/Attendance",
        "/HomeAccess/Attendance/MonthlyView",
    )
    for path in candidate_paths:
        try:
            candidate_html = client._get_following_legacy_iframe(path)
            if candidate_html and ("cldattendance" in candidate_html.lower() or "sg-asp-calendar" in candidate_html.lower()):
                html = candidate_html
                print(f"[HAC Attendance] Loaded calendar from {path} ({len(html)} bytes)")
                break
        except Exception as exc:
            print(f"[HAC Attendance] Path {path} skipped: {exc}")

    if not html:
        print("[HAC Attendance] Could not locate Attendance Month View calendar on HAC.")
        return []

    seen_months: set[str] = set()
    for _ in range(max_months):
        month_events, meta = parse_attendance_month_html(html)
        my = meta.get("month_year") or ""
        print(f"[HAC Attendance] Parsed month='{my}' -> {len(month_events)} events (prev_pb={meta.get('prev_postback')})")
        if my and my in seen_months:
            break
        if my:
            seen_months.add(my)
        for ev in month_events:
            all_events[(ev["event_date"], ev["details"])] = ev

        # Stop once we reach August of the current school year
        if my.lower().startswith("august "):
            break

        prev_pb = meta.get("prev_postback")
        hidden = meta.get("hidden_inputs") or {}
        if not prev_pb or not hidden.get("__VIEWSTATE"):
            break

        action_url = base_post_url
        if meta.get("form_action"):
            action_url = urllib.parse.urljoin(base_post_url, meta["form_action"])

        payload = dict(hidden)
        payload["__EVENTTARGET"] = prev_pb[0]
        payload["__EVENTARGUMENT"] = prev_pb[1]
        try:
            encoded = urllib.parse.urlencode(payload).encode("utf-8")
            req = urllib.request.Request(
                action_url,
                data=encoded,
                headers={
                    "User-Agent": "Mozilla/5.0",
                    "Content-Type": "application/x-www-form-urlencoded",
                    "Referer": action_url,
                },
            )
            with client.opener.open(req, timeout=client.timeout) as resp:
                html = resp.read().decode("utf-8", errors="replace")
        except Exception as exc:
            print(f"[HAC Attendance] Prev-month postback stopped: {exc}")
            break

    return sorted(all_events.values(), key=lambda e: e["event_date"], reverse=True)


def parse_transcript_rank_and_gpa(html: str) -> tuple[str, str | None]:
    """Extract official Class Rank and Official GPA from HAC Transcript HTML only if published."""
    rank_val = "N/A"
    official_gpa: str | None = None

    # Look for explicit rank text like "Rank: 38 of 512" or span id containing Rank
    rank_match = re.search(
        r"(?:Class\s*Rank|Rank)[^<]{0,40}?<[^>]*>\s*([0-9]+\s*(?:/|of)\s*[0-9]+)\s*<",
        html,
        re.IGNORECASE,
    )
    if rank_match:
        rank_val = " ".join(rank_match.group(1).split())

    # Look for explicit Official/Cumulative GPA published on HAC transcript
    gpa_match = re.search(
        r"(?:Weighted\s*GPA|Cumulative\s*GPA|Official\s*GPA|GPA)[^<]{0,40}?<[^>]*>\s*([0-9]+\.[0-9]+)\s*<",
        html,
        re.IGNORECASE,
    )
    if gpa_match:
        official_gpa = gpa_match.group(1).strip()

    return rank_val, official_gpa


def compute_gpa_summary(classes: list[dict], transcript: list[dict], count_ea: bool = False) -> dict[str, Any]:
    """Compute exact FISD Unweighted (4.0) and Tiered Weighted (5.0 / 5.5 / 6.0) GPA via GradePoint API."""
    from .gpa_client import compute_exact_gpa_summary

    return compute_exact_gpa_summary(classes, transcript, count_ea=count_ea)


def sync_live_hac_to_user(user_id: int, hac_url: str, username: str, password: str) -> dict[str, Any]:
    """Authenticate against HAC and sync live classes, schedule, assignments, and transcript into SQLite."""
    hac_mod = _load_fisd_hac_module()
    if hac_mod is None:
        raise RuntimeError("Live HAC sync module is unavailable in this environment.")

    now_str = datetime.now().strftime("%b %d, %I:%M %p")
    client = hac_mod.HACClient(base_url=hac_url.rstrip("/"))
    client.login(username=username, password=password)
    snapshot = client.fetch_snapshot(captured_at=now_str)

    # Fetch real Schedule + Transcript HTML for rank/official GPA/A-B Day periods
    schedule_rows: list[dict[str, Any]] = []
    sched_html = ""
    try:
        sched_html = client._get_following_legacy_iframe("/HomeAccess/Classes/Schedule")
        schedule_rows = parse_schedule_html(sched_html)
    except Exception:
        schedule_rows = []

    rank_val = "N/A"
    official_gpa: str | None = None
    trans_html = ""
    try:
        trans_html = client._get_following_legacy_iframe("/HomeAccess/Grades/Transcript")
        rank_val, official_gpa = parse_transcript_rank_and_gpa(trans_html)
    except Exception:
        pass

    student_name = parse_student_name(sched_html) or parse_student_name(trans_html)
    if not student_name:
        try:
            demo_html = client._get_following_legacy_iframe("/HomeAccess/Registration/Demographic")
            student_name = parse_student_name(demo_html)
        except Exception:
            student_name = None

    career_courses: list[dict[str, Any]] = []
    career_endorsement: str | None = None
    try:
        cp_html = client._get_following_legacy_iframe("/HomeAccess/Classes/CareerPlan")
        career_courses, career_endorsement = parse_career_plan_html(cp_html)
    except Exception:
        pass

    request_courses: list[dict[str, Any]] = []
    try:
        req_html = client._get_following_legacy_iframe("/HomeAccess/Classes/Requests")
        request_courses = parse_course_requests_html(req_html)
    except Exception:
        pass

    attendance_rows: list[dict[str, Any]] = []
    try:
        attendance_rows = fetch_all_hac_attendance(client)
    except Exception as exc:
        print(f"[HAC Attendance] Sync warning: {exc}")
        attendance_rows = []

    # Prefer active semester so S2 rows don't overwrite S1 periods/days
    active_sem = "S1" if datetime.now().month >= 8 else "S2"
    schedule_rows.sort(
        key=lambda r: 0 if active_sem in (r.get("semester") or "").upper() else 1
    )

    # Build lookup for schedule info by course code or description
    sched_lookup: dict[str, dict[str, Any]] = {}
    for s in schedule_rows:
        if s["course_code"]:
            sched_lookup.setdefault(s["course_code"].upper(), s)
            sched_lookup.setdefault(s["course_code"].split("-")[0].strip().upper(), s)
        if s["description"]:
            sched_lookup.setdefault(s["description"].upper(), s)

    synced_classes = 0
    synced_assignments = 0

    with db_session() as conn:
        conn.execute("DELETE FROM assignments WHERE user_id = ? AND source = 'hac'", (user_id,))
        conn.execute("DELETE FROM classes WHERE user_id = ?", (user_id,))
        conn.execute("DELETE FROM transcript_courses WHERE user_id = ?", (user_id,))

        rc_map: dict[str, dict[str, str]] = {}
        rc_credit_map: dict[str, float] = {}
        for rc in snapshot.report_card:
            ck = rc.course_code.strip().upper()
            dk = rc.description.strip().upper()
            rc_map[ck] = rc.grades
            rc_map[dk] = rc.grades
            if getattr(rc, "att_credit", 0) and float(rc.att_credit) > 0:
                rc_credit_map[ck] = float(rc.att_credit)
                rc_credit_map[dk] = float(rc.att_credit)

        seen_codes: set[str] = set()
        for cw in snapshot.classwork:
            if "advisory" in (cw.description or "").lower() or "advisory" in (cw.course_code or "").lower():
                continue
            tier = classify_course_tier(cw.description, cw.course_code)
            pct = cw.average
            letter = letter_from_percent(pct)
            code_key = cw.course_code.strip().upper()
            base_code = code_key.split("-")[0].strip()
            desc_key = cw.description.strip().upper()

            rc_grades = rc_map.get(code_key) or rc_map.get(desc_key) or {}
            sched = sched_lookup.get(code_key) or sched_lookup.get(base_code) or sched_lookup.get(desc_key) or {}
            sem_text = f"{sched.get('semester', '')} {cw.description}".upper()
            default_sem_cr = 0.5 if any(tok in sem_text for tok in ("S1", "S2", "Q1, Q2", "Q3, Q4")) else 1.0
            class_credits = rc_credit_map.get(code_key) or rc_credit_map.get(desc_key) or default_sem_cr
            seen_codes.add(code_key)
            seen_codes.add(desc_key)

            def _num(val: str | None) -> float | None:
                try:
                    return float(val) if val and val.strip() else None
                except ValueError:
                    return None

            cur = conn.execute(
                """
                INSERT INTO classes (
                    user_id, course_code, name, teacher_name, teacher_email, room,
                    period, day_type, semester, tier, credits, q1, q2, q3, q4, percent, letter_grade
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    user_id,
                    cw.course_code,
                    cw.description or cw.course_full,
                    sched.get("teacher_name", ""),
                    sched.get("teacher_email", ""),
                    sched.get("room", ""),
                    sched.get("period", "—"),
                    sched.get("day_type", "AB"),
                    sched.get("semester", "S1"),
                    tier,
                    class_credits,
                    _num(rc_grades.get("Q1")),
                    pct if pct is not None else _num(rc_grades.get("Q2")),
                    _num(rc_grades.get("Q3")),
                    _num(rc_grades.get("Q4")),
                    pct,
                    letter,
                ),
            )
            class_id = cur.lastrowid
            synced_classes += 1

            for item in cw.assignments:
                try:
                    score_val = float(item.score) if item.score.strip() else None
                except ValueError:
                    score_val = None
                try:
                    total_val = float(item.total_points) if item.total_points.strip() else 100.0
                except ValueError:
                    total_val = 100.0
                raw_score = item.score.strip().upper()
                is_missing = 1 if raw_score in ("L", "LATE", "M", "MSG", "MISSING") else 0
                category = "Assessments" if "ASSESS" in item.category.upper() or "TEST" in item.category.upper() else "Progress"

                # Keep actual HAC date (never stamp old items with today's sync time)
                actual_date = (item.date_assigned or item.date_due or "").strip()

                conn.execute(
                    """
                    INSERT INTO assignments (
                        user_id, class_id, title, category, score, total_points,
                        due_date, completed, is_missing, source, posted_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'hac', ?)
                    """,
                    (
                        user_id,
                        class_id,
                        item.name,
                        category,
                        score_val,
                        total_val,
                        item.date_due,
                        1 if score_val is not None else 0,
                        is_missing,
                        actual_date,
                    ),
                )
                synced_assignments += 1

        # Include non-graded active-semester schedule courses without duplicating S2 rows (excluding non-graded Advisory)
        active_q = ("Q1", "Q2", "S1") if active_sem == "S1" else ("Q3", "Q4", "S2")
        for s in schedule_rows:
            desc_lower = (s.get("description") or "").lower()
            code_lower = (s.get("course_code") or "").lower()
            if "advisory" in desc_lower or "advisory" in code_lower:
                continue
            c_key = s["course_code"].upper()
            d_key = s["description"].upper()
            sem_up = (s.get("semester") or "").upper()
            is_active_sem = any(q in sem_up for q in active_q) or not sem_up
            if not is_active_sem:
                continue
            if c_key not in seen_codes and d_key not in seen_codes:
                seen_codes.add(c_key)
                seen_codes.add(d_key)
                conn.execute(
                    """
                    INSERT INTO classes (
                        user_id, course_code, name, teacher_name, teacher_email, room,
                        period, day_type, semester, tier, credits, is_included
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Not Counted', 0.0, 0)
                    """,
                    (
                        user_id,
                        s["course_code"],
                        s["description"],
                        s["teacher_name"],
                        s["teacher_email"],
                        s["room"],
                        s["period"],
                        s["day_type"],
                        s["semester"],
                    ),
                )

        for tr in snapshot.transcript:
            def _tnum(v: str) -> float | None:
                try:
                    return float(v) if v and v.strip() else None
                except ValueError:
                    return None

            ea_text = f"{tr.course_code} {tr.description}".upper()
            is_ea = 1 if any(k in ea_text for k in ("OTHR", "CBE", "EXAM FOR ACCEL")) else 0
            conn.execute(
                """
                INSERT INTO transcript_courses (
                    user_id, school_year, grade_level, course_code, name,
                    tier, sem1, sem2, final_grade, credits, is_ea, is_included
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    user_id,
                    tr.year,
                    tr.grade_level,
                    tr.course_code,
                    tr.description,
                    classify_course_tier(tr.description, tr.course_code, grade_level=tr.grade_level),
                    _tnum(tr.sem1),
                    _tnum(tr.sem2),
                    _tnum(tr.fin),
                    float(tr.credit) if tr.credit is not None else 0.0,
                    is_ea,
                    1,
                ),
            )

        # Sync HAC Career Plan & Course Requests into 4-Year College Planner
        plan_row = conn.execute("SELECT id FROM college_plans WHERE user_id = ?", (user_id,)).fetchone()
        if not plan_row:
            cur_plan = conn.execute(
                "INSERT INTO college_plans (user_id, endorsement) VALUES (?, ?)",
                (user_id, career_endorsement or "STEM & Multidisciplinary"),
            )
            plan_id = cur_plan.lastrowid
        else:
            plan_id = plan_row["id"]
            if career_endorsement:
                conn.execute("UPDATE college_plans SET endorsement = ? WHERE id = ?", (career_endorsement, plan_id))

        conn.execute("DELETE FROM college_courses WHERE plan_id = ? AND source = 'hac'", (plan_id,))

        # Detect current grade level from schedule (e.g. "9th Grade Advisory") or user record
        u_row = conn.execute("SELECT grade_level FROM users WHERE id = ?", (user_id,)).fetchone()
        cur_grade = int(u_row["grade_level"]) if u_row and u_row["grade_level"] else 9
        for s in schedule_rows:
            gm = re.search(r"\b(9|10|11|12)(?:th)?\s+Grade\b", s.get("description", ""), re.IGNORECASE)
            if gm:
                cur_grade = int(gm.group(1))
                conn.execute("UPDATE users SET grade_level = ? WHERE id = ?", (cur_grade, user_id))
                break

        seen_plan_keys: set[tuple[int, str]] = set()
        for cc in career_courses:
            key = (cc["grade_level"], (cc["course_code"] or cc["course_name"]).upper())
            if key in seen_plan_keys:
                continue
            seen_plan_keys.add(key)
            conn.execute(
                """
                INSERT INTO college_courses (
                    plan_id, subject_area, grade_level, course_code, course_name, tier, credits, status, source
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'hac')
                """,
                (plan_id, cc["subject_area"], cc["grade_level"], cc["course_code"], cc["course_name"], cc["tier"], cc["credits"], cc["status"]),
            )

        # Add current year's active classes into 4-Year Planner
        for cw in snapshot.classwork:
            clean_name = re.sub(r"\s+(S1|S2)\b", "", cw.description or cw.course_full, flags=re.IGNORECASE).strip()
            base_code = cw.course_code.split("-")[0].strip().upper()
            key = (cur_grade, base_code or clean_name.upper())
            if key in seen_plan_keys:
                continue
            seen_plan_keys.add(key)
            conn.execute(
                """
                INSERT INTO college_courses (
                    plan_id, subject_area, grade_level, course_code, course_name, tier, credits, status, source
                ) VALUES (?, ?, ?, ?, ?, ?, 1.0, 'in_progress', 'hac')
                """,
                (
                    plan_id,
                    _subject_from_course(cw.course_code, clean_name),
                    cur_grade,
                    base_code,
                    clean_name,
                    classify_course_tier(clean_name, cw.course_code),
                ),
            )

        next_grade = min(12, cur_grade + 1)
        for req_c in request_courses:
            key = (next_grade, (req_c["course_code"] or req_c["course_name"]).upper())
            if key in seen_plan_keys:
                continue
            seen_plan_keys.add(key)
            conn.execute(
                """
                INSERT INTO college_courses (
                    plan_id, subject_area, grade_level, course_code, course_name, tier, credits, status, source
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 'requested', 'hac')
                """,
                (plan_id, req_c["subject_area"], next_grade, req_c["course_code"], req_c["course_name"], req_c["tier"], req_c["credits"]),
            )

        # Supplement completed transcript courses if CareerPlan didn't list them
        for tr in snapshot.transcript:
            try:
                g_lvl = int(re.sub(r"[^0-9]", "", str(tr.grade_level or "9")) or "9")
            except ValueError:
                g_lvl = 9
            if g_lvl not in (8, 9, 10, 11, 12):
                g_lvl = 9
            key = (g_lvl, (tr.course_code or tr.description).upper())
            if key in seen_plan_keys:
                continue
            seen_plan_keys.add(key)
            conn.execute(
                """
                INSERT INTO college_courses (
                    plan_id, subject_area, grade_level, course_code, course_name, tier, credits, status, source
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 'completed', 'hac')
                """,
                (
                    plan_id,
                    _subject_from_course(tr.course_code, tr.description),
                    g_lvl,
                    tr.course_code,
                    tr.description,
                    classify_course_tier(tr.description, tr.course_code, grade_level=tr.grade_level),
                    tr.credit or 1.0,
                ),
            )

        if student_name:
            conn.execute(
                "UPDATE users SET name = ?, hac_connected = 1, hac_url = ?, class_rank = ?, official_gpa = ?, last_synced_at = ? WHERE id = ?",
                (student_name, hac_url, rank_val, official_gpa, now_str, user_id),
            )
        else:
            conn.execute(
                "UPDATE users SET hac_connected = 1, hac_url = ?, class_rank = ?, official_gpa = ?, last_synced_at = ? WHERE id = ?",
                (hac_url, rank_val, official_gpa, now_str, user_id),
            )

        # Sync official HAC attendance events (only replace when HAC returned records; always preserve manual notes)
        if attendance_rows:
            conn.execute(
                "DELETE FROM attendance_events WHERE user_id = ? AND details NOT LIKE '%[source:manual]%'",
                (user_id,),
            )
            for ev in attendance_rows:
                conn.execute(
                    """
                    INSERT INTO attendance_events (user_id, event_date, day_label, details, category)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (user_id, ev["event_date"], ev["day_label"], ev["details"], ev["category"]),
                )

        # Ensure no advisory classes or orphan assignments remain after sync
        conn.execute(
            "DELETE FROM classes WHERE user_id = ? AND (LOWER(name) LIKE '%advisory%' OR LOWER(course_code) LIKE '%advisory%')",
            (user_id,),
        )
        conn.execute("DELETE FROM assignments WHERE class_id NOT IN (SELECT id FROM classes)")

    return {
        "synced_classes": synced_classes,
        "synced_assignments": synced_assignments,
        "synced_attendance": len(attendance_rows),
        "synced_at": now_str,
    }
