"""Zero-dependency Frisco ISD Home Access Center (HAC) HTTP client and HTML parser."""

from __future__ import annotations

import http.cookiejar
import re
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass, field
from html.parser import HTMLParser
from typing import Any


class HACLoginError(RuntimeError):
    """Raised when HAC authentication fails."""


class HACParseError(RuntimeError):
    """Raised when expected HAC HTML structure cannot be parsed."""


@dataclass
class AssignmentItem:
    date_due: str
    date_assigned: str
    name: str
    category: str
    score: str
    total_points: str

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class ClassworkCourse:
    course_full: str
    course_code: str
    description: str
    average: float | None
    last_updated: str
    assignments: list[AssignmentItem] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["assignments"] = [a.to_dict() for a in self.assignments]
        return d


@dataclass
class ReportCardRow:
    course_code: str
    description: str
    att_credit: float
    ern_credit: float
    grades: dict[str, str] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class TranscriptRow:
    year: str
    grade_level: str
    building: str
    course_code: str
    description: str
    sem1: str
    sem2: str
    fin: str
    credit: float

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class HACSnapshot:
    captured_at: str
    report_card_run: str
    report_card_title: str
    classwork: list[ClassworkCourse] = field(default_factory=list)
    report_card: list[ReportCardRow] = field(default_factory=list)
    transcript: list[TranscriptRow] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "captured_at": self.captured_at,
            "report_card_run": self.report_card_run,
            "report_card_title": self.report_card_title,
            "classwork": [c.to_dict() for c in self.classwork],
            "report_card": [r.to_dict() for r in self.report_card],
            "transcript": [t.to_dict() for t in self.transcript],
        }

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> "HACSnapshot":
        return cls(
            captured_at=raw["captured_at"],
            report_card_run=raw.get("report_card_run", ""),
            report_card_title=raw.get("report_card_title", ""),
            classwork=[
                ClassworkCourse(
                    course_full=c["course_full"],
                    course_code=c["course_code"],
                    description=c["description"],
                    average=c.get("average"),
                    last_updated=c.get("last_updated", ""),
                    assignments=[
                        AssignmentItem(**a) for a in c.get("assignments", [])
                    ],
                )
                for c in raw.get("classwork", [])
            ],
            report_card=[
                ReportCardRow(**r) for r in raw.get("report_card", [])
            ],
            transcript=[
                TranscriptRow(**t) for t in raw.get("transcript", [])
            ],
        )


def _clean_text(text: str) -> str:
    return re.sub(r"\s+", " ", text.replace("\xa0", " ")).strip()


def split_course_heading(full_heading: str) -> tuple[str, str]:
    """Split 'ELA11500A - 2 GT HumanitiesI/Eng 1 Adv S1' into (code, description)."""
    cleaned = _clean_text(full_heading)
    m = re.match(r"^([A-Za-z0-9]+\s*-\s*[A-Za-z0-9]+)\s+(.*)$", cleaned)
    if m:
        return _clean_text(m.group(1)), _clean_text(m.group(2))
    return cleaned, cleaned


class _LoginFormParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.in_form = False
        self.action = ""
        self.inputs: dict[str, str] = {}

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        if tag.lower() == "form" and "logon" in attr_map.get("action", "").lower():
            self.in_form = True
            self.action = attr_map.get("action", "/HomeAccess/Account/LogOn")
        elif self.in_form and tag.lower() == "input":
            name = attr_map.get("name", "")
            if name:
                self.inputs[name] = attr_map.get("value", "")

    def handle_endtag(self, tag: str) -> None:
        if self.in_form and tag.lower() == "form":
            self.in_form = False


class _IframeParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.legacy_src: str | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag.lower() == "iframe":
            attr_map = {k.lower(): (v or "") for k, v in attrs}
            if attr_map.get("id") == "sg-legacy-iframe" and attr_map.get("src"):
                self.legacy_src = attr_map["src"]


class _TableParser(HTMLParser):
    """Extract tables by ID prefix into headers + rows of cell texts."""

    def __init__(self) -> None:
        super().__init__()
        self.tables: dict[str, dict[str, Any]] = {}
        self.spans: dict[str, str] = {}
        self.labels: dict[str, str] = {}
        self.selected_options: dict[str, str] = {}

        self._current_table_id: str | None = None
        self._table_depth = 0
        self._in_tr = False
        self._row_class = ""
        self._in_td = False
        self._td_buf: list[str] = []
        self._current_row: list[str] = []

        self._capture_tag_id: tuple[str, str] | None = None
        self._capture_buf: list[str] = []

        self._current_select_id: str | None = None
        self._in_selected_option = False
        self._option_buf: list[str] = []
        self._option_value = ""

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        el_id = attr_map.get("id", "")

        if t == "select" and el_id:
            self._current_select_id = el_id
        elif t == "option" and self._current_select_id and "selected" in attr_map:
            self._in_selected_option = True
            self._option_value = attr_map.get("value", "")
            self._option_buf = []

        if t in ("span", "label") and el_id:
            self._capture_tag_id = (t, el_id)
            self._capture_buf = []

        if t == "table":
            if self._current_table_id is None and el_id:
                self._current_table_id = el_id
                self._table_depth = 1
                self.tables[el_id] = {"headers": [], "rows": []}
            elif self._current_table_id is not None:
                self._table_depth += 1
        elif self._current_table_id is not None and self._table_depth == 1:
            if t == "tr":
                self._in_tr = True
                self._row_class = attr_map.get("class", "")
                self._current_row = []
            elif t in ("td", "th") and self._in_tr:
                self._in_td = True
                self._td_buf = []

    def handle_data(self, data: str) -> None:
        if self._in_td:
            self._td_buf.append(data)
        if self._capture_tag_id is not None:
            self._capture_buf.append(data)
        if self._in_selected_option:
            self._option_buf.append(data)

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t == "option" and self._in_selected_option and self._current_select_id:
            txt = _clean_text("".join(self._option_buf))
            self.selected_options[self._current_select_id] = txt or self._option_value
            self._in_selected_option = False
        elif t == "select":
            self._current_select_id = None

        if self._capture_tag_id is not None and t == self._capture_tag_id[0]:
            kind, el_id = self._capture_tag_id
            txt = _clean_text("".join(self._capture_buf))
            if kind == "span":
                self.spans[el_id] = txt
            else:
                self.labels[el_id] = txt
            self._capture_tag_id = None

        if self._current_table_id is not None:
            if self._table_depth == 1:
                if t in ("td", "th") and self._in_td:
                    self._current_row.append(_clean_text("".join(self._td_buf)))
                    self._in_td = False
                elif t == "tr" and self._in_tr:
                    cls_lower = self._row_class.lower()
                    tbl = self.tables[self._current_table_id]
                    if "header" in cls_lower and not tbl["headers"]:
                        tbl["headers"] = self._current_row
                    elif "data" in cls_lower or (tbl["headers"] and self._current_row):
                        if any(self._current_row):
                            tbl["rows"].append(self._current_row)
                    self._in_tr = False
            if t == "table":
                self._table_depth -= 1
                if self._table_depth == 0:
                    self._current_table_id = None


class _ClassworkParser(HTMLParser):
    """Parse HAC Classwork course blocks, averages, and assignment tables."""

    def __init__(self) -> None:
        super().__init__()
        self.report_card_run = ""
        self.courses: list[ClassworkCourse] = []

        self._in_select_run = False
        self._in_selected_option = False
        self._opt_buf: list[str] = []
        self._opt_val = ""

        self._in_block = False
        self._block_div_depth = 0

        self._in_heading_a = False
        self._heading_buf: list[str] = []

        self._in_sub_heading = False
        self._sub_buf: list[str] = []

        self._in_avg_span = False
        self._avg_buf: list[str] = []

        self._cur_full = ""
        self._cur_updated = ""
        self._cur_avg: float | None = None

        self._in_assign_table = False
        self._assign_table_depth = 0
        self._in_tr = False
        self._row_class = ""
        self._in_td = False
        self._td_buf: list[str] = []
        self._cur_row: list[str] = []
        self._assign_headers: list[str] = []
        self._assign_rows: list[list[str]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        cls_str = attr_map.get("class", "")
        classes = set(cls_str.split())
        el_id = attr_map.get("id", "")

        if t == "select" and el_id == "plnMain_ddlReportCardRuns":
            self._in_select_run = True
        elif t == "option" and self._in_select_run and "selected" in attr_map:
            self._in_selected_option = True
            self._opt_val = attr_map.get("value", "")
            self._opt_buf = []

        if t == "div":
            if not self._in_block and "AssignmentClass" in classes:
                self._in_block = True
                self._block_div_depth = 1
                self._cur_full = ""
                self._cur_updated = ""
                self._cur_avg = None
                self._assign_headers = []
                self._assign_rows = []
            elif self._in_block:
                self._block_div_depth += 1

        if not self._in_block:
            return

        if t == "a" and "sg-header-heading" in classes and not self._cur_full:
            self._in_heading_a = True
            self._heading_buf = []
        elif t == "span" and "sg-header-sub-heading" in classes:
            self._in_sub_heading = True
            self._sub_buf = []
        elif t == "span" and "lblHdrAverage" in el_id:
            self._in_avg_span = True
            self._avg_buf = []
        elif t == "table" and "dgCourseAssignments" in el_id and not self._in_assign_table:
            self._in_assign_table = True
            self._assign_table_depth = 1
        elif self._in_assign_table:
            if t == "table":
                self._assign_table_depth += 1
            elif self._assign_table_depth == 1:
                if t == "tr":
                    self._in_tr = True
                    self._row_class = cls_str
                    self._cur_row = []
                elif t in ("td", "th") and self._in_tr:
                    self._in_td = True
                    self._td_buf = []

    def handle_data(self, data: str) -> None:
        if self._in_selected_option:
            self._opt_buf.append(data)
        if self._in_heading_a:
            self._heading_buf.append(data)
        if self._in_sub_heading:
            self._sub_buf.append(data)
        if self._in_avg_span:
            self._avg_buf.append(data)
        if self._in_td:
            self._td_buf.append(data)

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t == "option" and self._in_selected_option:
            self.report_card_run = _clean_text("".join(self._opt_buf)) or self._opt_val
            self._in_selected_option = False
        elif t == "select":
            self._in_select_run = False

        if not self._in_block:
            return

        if t == "a" and self._in_heading_a:
            self._cur_full = _clean_text("".join(self._heading_buf))
            self._in_heading_a = False
        elif t == "span" and self._in_sub_heading:
            sub_txt = _clean_text("".join(self._sub_buf))
            m = re.search(r"(\d{1,2}/\d{1,2}/\d{2,4})", sub_txt)
            if m:
                self._cur_updated = m.group(1)
            self._in_sub_heading = False
        elif t == "span" and self._in_avg_span:
            avg_txt = _clean_text("".join(self._avg_buf))
            m = re.search(r"(\d+(?:\.\d+)?)\s*%", avg_txt)
            if m:
                self._cur_avg = float(m.group(1))
            self._in_avg_span = False
        elif self._in_assign_table:
            if self._assign_table_depth == 1:
                if t in ("td", "th") and self._in_td:
                    self._cur_row.append(_clean_text("".join(self._td_buf)))
                    self._in_td = False
                elif t == "tr" and self._in_tr:
                    if "header" in self._row_class.lower() and not self._assign_headers:
                        self._assign_headers = self._cur_row
                    elif "data" in self._row_class.lower():
                        self._assign_rows.append(self._cur_row)
                    self._in_tr = False
            if t == "table":
                self._assign_table_depth -= 1
                if self._assign_table_depth == 0:
                    self._in_assign_table = False

        if t == "div":
            self._block_div_depth -= 1
            if self._block_div_depth == 0:
                self._finalize_block()
                self._in_block = False

    def _finalize_block(self) -> None:
        if not self._cur_full:
            return
        code, desc = split_course_heading(self._cur_full)
        col_idx = {h.lower(): i for i, h in enumerate(self._assign_headers)}

        def cell(row: list[str], *names: str) -> str:
            for name in names:
                idx = col_idx.get(name.lower())
                if idx is not None and idx < len(row):
                    return row[idx]
            return ""

        items: list[AssignmentItem] = []
        for row in self._assign_rows:
            name = cell(row, "Assignment")
            if not name:
                continue
            items.append(
                AssignmentItem(
                    date_due=cell(row, "Date Due"),
                    date_assigned=cell(row, "Date Assigned"),
                    name=name,
                    category=cell(row, "Category"),
                    score=cell(row, "Score"),
                    total_points=cell(row, "Total Points"),
                )
            )

        self.courses.append(
            ClassworkCourse(
                course_full=self._cur_full,
                course_code=code,
                description=desc,
                average=self._cur_avg,
                last_updated=self._cur_updated,
                assignments=items,
            )
        )


def parse_classwork_html(html: str) -> tuple[str, list[ClassworkCourse]]:
    parser = _ClassworkParser()
    parser.feed(html)
    return parser.report_card_run, parser.courses


def parse_report_card_html(html: str) -> tuple[str, list[ReportCardRow]]:
    parser = _TableParser()
    parser.feed(html)
    title = parser.labels.get("plnMain_lblTitle", "") or parser.spans.get(
        "plnMain_lblTitle", ""
    )
    tbl = parser.tables.get("plnMain_dgReportCard")
    if not tbl:
        return title, []

    headers = tbl["headers"]
    rows: list[ReportCardRow] = []
    meta_cols = {
        "Course",
        "Description",
        "Period",
        "Teacher",
        "Room",
        "Att.Credit",
        "Ern.Credit",
        "ABS",
        "TDY",
        "YTDA",
        "YTDY",
    }

    for raw in tbl["rows"]:
        mapped = {
            headers[i]: raw[i]
            for i in range(min(len(headers), len(raw)))
            if headers[i]
        }
        code = mapped.get("Course", "")
        desc = mapped.get("Description", "")
        if not code and not desc:
            continue
        try:
            att = float(mapped.get("Att.Credit", "0") or 0)
        except ValueError:
            att = 0.0
        try:
            ern = float(mapped.get("Ern.Credit", "0") or 0)
        except ValueError:
            ern = 0.0

        grades = {
            k: v
            for k, v in mapped.items()
            if k not in meta_cols and v != ""
        }
        rows.append(
            ReportCardRow(
                course_code=code,
                description=desc,
                att_credit=att,
                ern_credit=ern,
                grades=grades,
            )
        )
    return title, rows


def parse_transcript_html(html: str) -> list[TranscriptRow]:
    parser = _TableParser()
    parser.feed(html)
    results: list[TranscriptRow] = []

    for tbl_id, tbl in parser.tables.items():
        if not tbl_id.startswith("plnMain_rpTranscriptGroup_dgCourses_"):
            continue
        suffix = tbl_id.rsplit("_", 1)[-1]
        year = parser.spans.get(f"plnMain_rpTranscriptGroup_lblYearValue_{suffix}", "")
        grade_lvl = parser.spans.get(
            f"plnMain_rpTranscriptGroup_lblGradeValue_{suffix}", ""
        )
        building = parser.spans.get(
            f"plnMain_rpTranscriptGroup_lblBuildingValue_{suffix}", ""
        )
        headers = tbl["headers"]
        for raw in tbl["rows"]:
            mapped = {
                headers[i]: raw[i]
                for i in range(min(len(headers), len(raw)))
                if headers[i]
            }
            code = mapped.get("Course", "")
            desc = mapped.get("Description", "")
            if not code and not desc:
                continue
            try:
                cr = float(mapped.get("Credit", "0") or 0)
            except ValueError:
                cr = 0.0
            results.append(
                TranscriptRow(
                    year=year,
                    grade_level=grade_lvl,
                    building=building,
                    course_code=code,
                    description=desc,
                    sem1=mapped.get("SEM1", ""),
                    sem2=mapped.get("SEM2", ""),
                    fin=mapped.get("FIN", ""),
                    credit=cr,
                )
            )
    return results


class HACClient:
    """Stateful HTTP client for Frisco ISD Home Access Center."""

    def __init__(self, base_url: str = "https://hac.friscoisd.org", timeout: int = 30) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(self.jar)
        )
        self.opener.addheaders = [
            (
                "User-Agent",
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            )
        ]

    def _get(self, path_or_url: str) -> tuple[str, str]:
        url = urllib.parse.urljoin(self.base_url + "/", path_or_url)
        with self.opener.open(url, timeout=self.timeout) as resp:
            final_url = resp.geturl()
            body = resp.read().decode("utf-8", errors="replace")
        return final_url, body

    def _get_following_legacy_iframe(self, path: str) -> str:
        final_url, html = self._get(path)
        if "/Account/LogOn" in final_url:
            raise HACLoginError("HAC session expired or not authenticated.")
        iframe = _IframeParser()
        iframe.feed(html)
        if iframe.legacy_src:
            iframe_url = urllib.parse.urljoin(final_url, iframe.legacy_src)
            _, iframe_html = self._get(iframe_url)
            return iframe_html
        return html

    def login(self, username: str, password: str) -> None:
        logon_url, html = self._get("/HomeAccess/Account/LogOn")
        form = _LoginFormParser()
        form.feed(html)
        if not form.inputs:
            raise HACLoginError("Could not find HAC login form inputs.")

        payload = dict(form.inputs)
        payload["LogOnDetails.UserName"] = username
        payload["LogOnDetails.Password"] = password

        post_url = urllib.parse.urljoin(logon_url, form.action or "/HomeAccess/Account/LogOn")
        encoded = urllib.parse.urlencode(payload).encode("utf-8")
        req = urllib.request.Request(
            post_url,
            data=encoded,
            headers={
                "Content-Type": "application/x-www-form-urlencoded",
                "Referer": logon_url,
            },
        )
        with self.opener.open(req, timeout=self.timeout) as resp:
            dest_url = resp.geturl()
            resp_html = resp.read().decode("utf-8", errors="replace")

        if "/Account/LogOn" in dest_url or "validation-summary-errors" in resp_html:
            if "Invalid user name or password" in resp_html or "Your attempt to log in was unsuccessful" in resp_html:
                raise HACLoginError("Invalid HAC username or password.")
            if "/Account/LogOn" in dest_url:
                raise HACLoginError("HAC login failed (returned to login page).")

    def fetch_snapshot(self, captured_at: str) -> HACSnapshot:
        classwork_html = self._get_following_legacy_iframe("/HomeAccess/Classes/Classwork")
        rc_run, classwork = parse_classwork_html(classwork_html)
        if not classwork:
            raise HACParseError("No courses parsed from HAC Classwork page.")

        report_card_html = self._get_following_legacy_iframe("/HomeAccess/Grades/ReportCard")
        rc_title, report_card = parse_report_card_html(report_card_html)

        transcript_html = self._get_following_legacy_iframe("/HomeAccess/Grades/Transcript")
        transcript = parse_transcript_html(transcript_html)

        return HACSnapshot(
            captured_at=captured_at,
            report_card_run=rc_run,
            report_card_title=rc_title,
            classwork=classwork,
            report_card=report_card,
            transcript=transcript,
        )
