"""NotebookLM-style multi-source ingestion (PDF, DOCX/PPTX, YouTube/Video, Web URLs, Google Drive)
and automatic study-thread topic identification for ScholarAim.
"""

from __future__ import annotations

import html as html_lib
import io
import ipaddress
import json
import re
import socket
import urllib.parse
import xml.etree.ElementTree as ET
import zipfile
from typing import Any

import httpx

from .ap_client import resolve_ap_subject

MAX_SOURCE_CHARS = 28000
MAX_UPLOAD_BYTES = 18 * 1024 * 1024  # 18 MB


# ---------------------------------------------------------------------------
# Thread Name -> Auto Subject / Unit / AP Slug Identification
# ---------------------------------------------------------------------------

_SUBJECT_KEYWORDS: list[tuple[tuple[str, ...], str, str]] = [
    (("ap bio", "biology", "cell signaling", "cellular respiration", "photosynthesis", "mitosis", "meiosis", "dna", "rna", "genetics", "evolution", "ecology", "enzyme"), "AP Biology", "ap-bio"),
    (("ap hug", "ap human", "human geo", "aphg", "migration", "population pyramid", "demographic transition", "urbanization", "cultural landscape", "political geography", "agriculture"), "AP Human Geography", "ap-hug"),
    (("ap csp", "computer science principles", "csp", "binary", "hexadecimal", "boolean", "algorithm", "internet protocol", "cybersecurity", "create task"), "AP Computer Science Principles", "ap-csp"),
    (("ap csa", "computer science a", "java", "arraylist", "polymorphism", "inheritance", "recursion"), "AP Computer Science A", "ap-csa"),
    (("geometry", "proof", "congruent", "triangle", "similarity", "circle", "chord", "tangent", "quadrilateral", "pythagorean", "sin", "cos"), "Geometry Adv", ""),
    (("algebra 2", "algebra ii", "polynomial", "logarithm", "rational function", "conic"), "Algebra II Adv", ""),
    (("algebra 1", "algebra i", "quadratic", "linear equation", "slope"), "Algebra I Adv", ""),
    (("ap precalc", "precalc", "pre-calc", "trigonometry", "polar", "parametric"), "AP Precalculus", "ap-precalc"),
    (("ap calc bc", "calc bc", "taylor series", "maclaurin"), "AP Calculus BC", "ap-calc-bc"),
    (("ap calc", "calculus", "derivative", "integral", "limits"), "AP Calculus AB", "ap-calc-ab"),
    (("ap stat", "statistics", "p-value", "chi-square", "confidence interval", "regression"), "AP Statistics", "ap-stats"),
    (("ap chem", "chemistry", "stoichiometry", "molarity", "equilibrium", "thermodynamics", "acid-base", "kinetics", "electrochemistry"), "AP Chemistry", "ap-chem"),
    (("ap physics", "physics", "kinematics", "newton", "momentum", "torque", "harmonic", "circuit"), "AP Physics 1", "ap-physics-1"),
    (("ap env", "apes", "environmental science", "biogeochemical", "biodiversity", "atmosphere"), "AP Environmental Science", "ap-env"),
    (("apush", "ap us hist", "u.s. history", "american history", "reconstruction", "new deal", "cold war"), "AP US History", "apush"),
    (("ap world", "whap", "world history", "silk road", "mongol", "ottoman", "industrial revolution"), "AP World History: Modern", "ap-world"),
    (("ap gov", "government", "federalist", "constitution", "supreme court", "congress"), "AP US Government and Politics", "ap-gov"),
    (("ap psych", "psychology", "neurotransmitter", "classical conditioning", "operant", "cognitive"), "AP Psychology", "ap-psych"),
    (("ap lang", "rhetorical", "synthesis essay", "argument essay"), "AP English Language and Composition", "ap-lang"),
    (("gt humanities", "humanities", "english 1", "english i", "essay", "literary", "shakespeare", "rhetoric", "poem"), "GT Humanities / English I Adv", ""),
    (("debate", "cross-examination", "lincoln-douglas", "public forum", "rebuttal", "affirmative", "negative"), "Debate I", ""),
    (("band", "percussion", "music theory", "rhythm", "scales"), "Band / Percussion", ""),
]


def identify_thread_topic(
    title: str,
    student_classes: list[dict[str, Any]] | None = None,
) -> dict[str, str]:
    """Identify subject/course, unit/topic, and AP slug from a user-given study thread name."""
    raw = (title or "").strip()
    low = raw.lower()
    detected_subject = ""
    ap_slug = ""

    # 1. Check direct AP subject match first
    ap_hit = resolve_ap_subject(raw)
    if ap_hit:
        ap_slug, detected_subject = ap_hit

    # 2. Match against the student's actual enrolled HAC classes
    if not detected_subject and student_classes:
        for c in student_classes:
            cname = str(c.get("name") or "").strip()
            clean = re.sub(r"\s+S[12]\b.*$", "", cname, flags=re.I).strip()
            tokens = [t for t in re.split(r"[^a-z0-9]+", clean.lower()) if len(t) >= 3 and t not in ("adv", "reg", "yr", "the", "and")]
            if clean and (clean.lower() in low or (len(tokens) >= 2 and sum(1 for t in tokens if t in low) >= 2)):
                detected_subject = clean
                ap_from_cls = resolve_ap_subject(clean)
                if ap_from_cls:
                    ap_slug = ap_from_cls[0]
                break

    # 3. Match rich subject/topic keywords
    if not detected_subject:
        for kws, subj_name, slug in _SUBJECT_KEYWORDS:
            if any(k in low for k in kws):
                detected_subject = subj_name
                ap_slug = ap_slug or slug
                break

    # 4. Extract unit/chapter/topic portion cleanly
    unit_match = re.search(
        r"\b((?:unit|u|ch(?:apter)?|mod(?:ule)?|topic|lesson|section|period)\s*\d+(?:\.\d+)?(?:\s*[:\-–—]?\s*[a-z0-9 ,&/'()+]+)?)",
        raw,
        re.I,
    )
    if unit_match:
        detected_unit = unit_match.group(1).strip(" :-–—")
    else:
        # Remove the detected course prefix from the thread name to isolate the topic
        remainder = raw
        if detected_subject:
            for piece in re.split(r"[\s/]+", detected_subject):
                if len(piece) >= 3:
                    remainder = re.sub(rf"\b{re.escape(piece)}\b", "", remainder, flags=re.I)
            remainder = re.sub(r"\b(?:ap|adv|honors|s1|s2|bio|hug|csp|csa|chem|psych|calc|stat|gov|lang|lit)\b", "", remainder, flags=re.I)
        remainder = re.sub(r"^[\s:\-–—/|]+|[\s:\-–—/|]+$", "", remainder)
        remainder = re.sub(r"\s{2,}", " ", remainder)
        detected_unit = remainder if len(remainder) >= 3 else (raw if raw else "General Study")

    return {
        "detected_subject": detected_subject or "General Coursework",
        "detected_unit": detected_unit[:140],
        "ap_slug": ap_slug,
    }


# ---------------------------------------------------------------------------
# Safe URL check (SSRF guard)
# ---------------------------------------------------------------------------

def _validate_public_http_url(url: str) -> str:
    u = (url or "").strip()
    parsed = urllib.parse.urlparse(u)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("Please enter a valid http:// or https:// URL.")
    host = parsed.hostname.lower()
    if host in ("localhost", "127.0.0.1", "0.0.0.0", "::1", "metadata.google.internal"):
        raise ValueError("Private or internal URLs are not allowed.")
    try:
        ip = ipaddress.ip_address(socket.gethostbyname(host))
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            raise ValueError("Private or internal network hosts are not allowed.")
    except socket.gaierror:
        raise ValueError(f"Could not resolve host '{host}'.")
    return u


# ---------------------------------------------------------------------------
# Multi-Format File Extraction (PDF, DOCX, PPTX, TXT/MD/CSV/HTML, Media)
# ---------------------------------------------------------------------------

def _extract_pdf_text(data: bytes) -> str:
    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(data))
    pages: list[str] = []
    for i, page in enumerate(reader.pages[:80], start=1):
        txt = (page.extract_text() or "").strip()
        if txt:
            pages.append(f"[Page {i}]\n{txt}")
        if sum(len(p) for p in pages) >= MAX_SOURCE_CHARS:
            break
    return "\n\n".join(pages)[:MAX_SOURCE_CHARS]


def _extract_docx_text(data: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        xml_bytes = zf.read("word/document.xml")
    root = ET.fromstring(xml_bytes)
    paragraphs: list[str] = []
    for p in root.iter():
        if p.tag.endswith("}p"):
            runs = [t.text for t in p.iter() if t.tag.endswith("}t") and t.text]
            line = "".join(runs).strip()
            if line:
                paragraphs.append(line)
    return "\n".join(paragraphs)[:MAX_SOURCE_CHARS]


def _extract_pptx_text(data: bytes) -> str:
    slides_out: list[str] = []
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        slide_names = sorted(
            [n for n in zf.namelist() if re.match(r"ppt/slides/slide\d+\.xml$", n)],
            key=lambda s: int(re.search(r"(\d+)", s).group(1)),
        )
        for idx, sname in enumerate(slide_names[:100], start=1):
            root = ET.fromstring(zf.read(sname))
            texts = [t.text.strip() for t in root.iter() if t.tag.endswith("}t") and t.text and t.text.strip()]
            if texts:
                slides_out.append(f"[Slide {idx}]\n" + " ".join(texts))
    return "\n\n".join(slides_out)[:MAX_SOURCE_CHARS]


def _strip_html(raw: str) -> str:
    cleaned = re.sub(r"<(script|style|noscript|svg|nav|footer|header)[^>]*>.*?</\1>", " ", raw, flags=re.I | re.S)
    cleaned = re.sub(r"<br\s*/?>|</p>|</div>|</li>|</h[1-6]>|</tr>", "\n", cleaned, flags=re.I)
    cleaned = re.sub(r"<[^>]+>", " ", cleaned)
    cleaned = html_lib.unescape(cleaned)
    lines = [" ".join(ln.split()) for ln in cleaned.splitlines()]
    lines = [ln for ln in lines if ln]
    return "\n".join(lines)[:MAX_SOURCE_CHARS]


def extract_uploaded_file(filename: str, data: bytes, content_type: str = "") -> dict[str, Any]:
    """Extract searchable study text and normalized source metadata from an uploaded file."""
    if len(data) > MAX_UPLOAD_BYTES:
        raise ValueError("File exceeds the 18 MB limit.")
    name = (filename or "Uploaded File").strip()
    ext = ("." + name.rsplit(".", 1)[-1].lower()) if "." in name else ""
    mime = (content_type or "").lower()

    if ext == ".pdf" or "pdf" in mime:
        text = _extract_pdf_text(data)
        if not text.strip():
            raise ValueError("This PDF appears to be scanned/image-only with no selectable text. Try pasting a screenshot into the chat or uploading a text-based PDF.")
        return {"title": name, "source_type": "pdf", "mime_type": "application/pdf", "content": text}

    if ext == ".docx" or "wordprocessingml" in mime:
        text = _extract_docx_text(data)
        if not text.strip():
            raise ValueError("Could not extract text from this Word (.docx) document.")
        return {"title": name, "source_type": "docx", "mime_type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "content": text}

    if ext == ".pptx" or "presentationml" in mime:
        text = _extract_pptx_text(data)
        if not text.strip():
            raise ValueError("Could not extract slide text from this PowerPoint (.pptx) file.")
        return {"title": name, "source_type": "slides", "mime_type": "application/vnd.openxmlformats-officedocument.presentationml.presentation", "content": text}

    if ext in (".html", ".htm") or "text/html" in mime:
        text = _strip_html(data.decode("utf-8", errors="replace"))
        return {"title": name, "source_type": "file", "mime_type": "text/html", "content": text}

    if ext in (".txt", ".md", ".csv", ".tsv", ".json", ".py", ".java", ".js", ".ts") or mime.startswith("text/"):
        text = data.decode("utf-8", errors="replace").strip()[:MAX_SOURCE_CHARS]
        if not text:
            raise ValueError("Uploaded text file is empty.")
        return {"title": name, "source_type": "file", "mime_type": mime or "text/plain", "content": text}

    if ext in (".mp4", ".mov", ".webm", ".mp3", ".m4a", ".wav") or mime.startswith(("video/", "audio/")):
        # Attempt transcription via Gemini if active; otherwise store clean media metadata note
        transcript = _try_gemini_media_transcript(data, mime or ("video/mp4" if ext in (".mp4", ".mov", ".webm") else "audio/mpeg"), name)
        content = transcript or f"[Attached media file: {name} ({len(data) // 1024} KB). Add key timestamps or lecture notes if automatic transcription was unavailable.]"
        return {"title": name, "source_type": "video" if (mime.startswith("video/") or ext in (".mp4", ".mov", ".webm")) else "audio", "mime_type": mime, "content": content[:MAX_SOURCE_CHARS]}

    raise ValueError(f"Unsupported file format '{ext or mime}'. Supported: PDF, DOCX, PPTX, TXT, MD, CSV, HTML, MP4/MP3/WAV.")


def _try_gemini_media_transcript(data: bytes, mime_type: str, filename: str) -> str:
    """Optionally transcribe/summarize small audio/video uploads with Gemini if credits are available."""
    if len(data) > 8 * 1024 * 1024:
        return ""
    try:
        import base64
        from .ai_service import get_genai_client

        client = get_genai_client()
        b64 = base64.b64encode(data).decode("ascii")
        resp = client.interactions.create(
            model="gemini-3.5-flash",
            input=[
                {"type": "text", "text": f"Extract detailed study notes and key spoken points from this educational media file '{filename}'. Return clean plain text notes only."},
                {"type": "audio" if mime_type.startswith("audio/") else "video", "data": b64, "mime_type": mime_type},
            ],
        )
        return (getattr(resp, "output_text", "") or "").strip()[:MAX_SOURCE_CHARS]
    except Exception:
        return ""


# ---------------------------------------------------------------------------
# YouTube Video & Website URL Ingestion
# ---------------------------------------------------------------------------

def _extract_youtube_id(url: str) -> str | None:
    parsed = urllib.parse.urlparse(url)
    host = (parsed.hostname or "").lower()
    if host in ("youtu.be", "www.youtu.be"):
        vid = parsed.path.strip("/").split("/")[0]
        return vid if re.match(r"^[A-Za-z0-9_-]{11}$", vid) else None
    if host.endswith("youtube.com"):
        qs = urllib.parse.parse_qs(parsed.query)
        if "v" in qs and re.match(r"^[A-Za-z0-9_-]{11}$", qs["v"][0]):
            return qs["v"][0]
        m = re.match(r"^/(?:embed|shorts|live)/([A-Za-z0-9_-]{11})", parsed.path)
        if m:
            return m.group(1)
    return None


def _fetch_youtube_source(url: str, video_id: str) -> dict[str, Any]:
    headers = {"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36"}
    title = f"YouTube Video ({video_id})"
    author = ""
    transcript_text = ""

    with httpx.Client(timeout=15.0, follow_redirects=True, headers=headers) as client:
        # 1. Official oEmbed for reliable title & channel name
        try:
            oe = client.get("https://www.youtube.com/oembed", params={"url": f"https://www.youtube.com/watch?v={video_id}", "format": "json"})
            if oe.status_code == 200:
                oj = oe.json()
                title = str(oj.get("title") or title).strip()
                author = str(oj.get("author_name") or "").strip()
        except Exception:
            pass

        # 2. Fetch watch page and extract captionTracks transcript if available
        try:
            page = client.get(f"https://www.youtube.com/watch?v={video_id}")
            if page.status_code == 200:
                m_caps = re.search(r'"captionTracks"\s*:\s*(\[.*?\])', page.text)
                if m_caps:
                    tracks = json.loads(m_caps.group(1))
                    en_track = next((t for t in tracks if str(t.get("languageCode", "")).startswith("en")), tracks[0] if tracks else None)
                    if en_track and en_track.get("baseUrl"):
                        cap_resp = client.get(en_track["baseUrl"])
                        if cap_resp.status_code == 200 and cap_resp.text.strip():
                            root = ET.fromstring(cap_resp.text)
                            segs = [html_lib.unescape(el.text or "").strip() for el in root.iter() if el.tag.endswith("text") and (el.text or "").strip()]
                            transcript_text = " ".join(segs)
                # Also grab video description snippet if transcript was empty
                if not transcript_text:
                    m_desc = re.search(r'"shortDescription"\s*:\s*"((?:\\.|[^"\\])*)"', page.text)
                    if m_desc:
                        desc = json.loads('"' + m_desc.group(1) + '"')
                        transcript_text = f"Video Description:\n{desc}"
        except Exception:
            pass

    header = f"YouTube Video: {title}" + (f" (Channel: {author})" if author else "") + f"\nURL: {url}\n\n"
    if transcript_text:
        content = (header + "Transcript / Content:\n" + transcript_text)[:MAX_SOURCE_CHARS]
    else:
        content = (header + "Note: No public English captions were available on this video. You can paste key timestamps or notes alongside it.")[:MAX_SOURCE_CHARS]

    return {
        "title": title[:120],
        "source_type": "youtube",
        "source_url": url,
        "mime_type": "video/youtube",
        "content": content,
    }


def extract_url_source(url: str) -> dict[str, Any]:
    """Ingest either a YouTube video URL (with captions) or a web article URL."""
    safe_url = _validate_public_http_url(url)
    yt_id = _extract_youtube_id(safe_url)
    if yt_id:
        return _fetch_youtube_source(safe_url, yt_id)

    headers = {"User-Agent": "ScholarAim-StudyBot/1.0 (+https://scholaraim.app)"}
    with httpx.Client(timeout=15.0, follow_redirects=True, headers=headers) as client:
        resp = client.get(safe_url)
        if resp.status_code >= 400:
            raise ValueError(f"Could not fetch webpage (HTTP {resp.status_code}).")
        ct = (resp.headers.get("content-type") or "").lower()
        if "pdf" in ct or safe_url.lower().endswith(".pdf"):
            res = extract_uploaded_file(safe_url.rsplit("/", 1)[-1] or "Document.pdf", resp.content, "application/pdf")
            res["source_url"] = safe_url
            return res
        raw_html = resp.text

    m_title = re.search(r"<title[^>]*>(.*?)</title>", raw_html, re.I | re.S)
    title = html_lib.unescape(" ".join((m_title.group(1) if m_title else "").split())) or urllib.parse.urlparse(safe_url).hostname or "Web Source"
    body_text = _strip_html(raw_html)
    if len(body_text) < 40:
        raise ValueError("Could not extract readable text from that webpage (it may require sign-in or JavaScript).")

    return {
        "title": title[:120],
        "source_type": "web",
        "source_url": safe_url,
        "mime_type": "text/html",
        "content": f"Source URL: {safe_url}\n\n{body_text}"[:MAX_SOURCE_CHARS],
    }


# ---------------------------------------------------------------------------
# Google Drive Browse & Import (uses user's OAuth 2.0 drive.readonly token)
# ---------------------------------------------------------------------------

_SUPPORTED_DRIVE_MIMES = (
    "application/vnd.google-apps.document",
    "application/vnd.google-apps.presentation",
    "application/vnd.google-apps.spreadsheet",
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "text/plain",
    "text/markdown",
    "text/csv",
)


def list_google_drive_files(access_token: str, query: str = "", page_size: int = 25) -> list[dict[str, Any]]:
    """List readable study documents (Docs, Slides, Sheets, PDFs, DOCX, PPTX, TXT) from the user's Google Drive."""
    tok = (access_token or "").strip()
    if not tok:
        raise ValueError("Please sign in to Google Drive first.")
    mime_clause = " or ".join(f"mimeType='{m}'" for m in _SUPPORTED_DRIVE_MIMES)
    q_parts = ["trashed = false", f"({mime_clause})"]
    cleaned_q = (query or "").replace("'", "\\'").strip()
    if cleaned_q:
        q_parts.append(f"name contains '{cleaned_q}'")

    with httpx.Client(timeout=15.0) as client:
        resp = client.get(
            "https://www.googleapis.com/drive/v3/files",
            headers={"Authorization": f"Bearer {tok}"},
            params={
                "q": " and ".join(q_parts),
                "pageSize": max(1, min(50, int(page_size))),
                "orderBy": "modifiedTime desc",
                "fields": "files(id,name,mimeType,modifiedTime,webViewLink,size)",
                "supportsAllDrives": "true",
                "includeItemsFromAllDrives": "true",
            },
        )
    if resp.status_code == 401:
        raise PermissionError("Google Drive session expired. Please sign in to Google Drive again.")
    if resp.status_code >= 400:
        raise ValueError(f"Google Drive API error (HTTP {resp.status_code}): {resp.text[:200]}")
    return resp.json().get("files") or []


def import_google_drive_file(access_token: str, file_id: str) -> dict[str, Any]:
    """Download or export a Google Drive file into clean study text."""
    tok = (access_token or "").strip()
    fid = (file_id or "").strip()
    if not tok or not fid:
        raise ValueError("Missing Google Drive token or file ID.")
    headers = {"Authorization": f"Bearer {tok}"}

    with httpx.Client(timeout=25.0, follow_redirects=True) as client:
        meta_resp = client.get(
            f"https://www.googleapis.com/drive/v3/files/{urllib.parse.quote(fid)}",
            headers=headers,
            params={"fields": "id,name,mimeType,webViewLink", "supportsAllDrives": "true"},
        )
        if meta_resp.status_code == 401:
            raise PermissionError("Google Drive session expired. Please sign in again.")
        if meta_resp.status_code >= 400:
            raise ValueError(f"Could not read Google Drive file metadata (HTTP {meta_resp.status_code}).")
        meta = meta_resp.json()
        name = str(meta.get("name") or "Google Drive File").strip()
        mime = str(meta.get("mimeType") or "").lower()
        web_link = str(meta.get("webViewLink") or f"https://drive.google.com/file/d/{fid}/view")

        if mime == "application/vnd.google-apps.document":
            dl = client.get(f"https://www.googleapis.com/drive/v3/files/{urllib.parse.quote(fid)}/export", headers=headers, params={"mimeType": "text/plain"})
            dl.raise_for_status()
            text = dl.text.strip()[:MAX_SOURCE_CHARS]
            return {"title": name[:120], "source_type": "gdrive", "source_url": web_link, "mime_type": mime, "content": text}

        if mime == "application/vnd.google-apps.presentation":
            dl = client.get(f"https://www.googleapis.com/drive/v3/files/{urllib.parse.quote(fid)}/export", headers=headers, params={"mimeType": "text/plain"})
            dl.raise_for_status()
            text = dl.text.strip()[:MAX_SOURCE_CHARS]
            return {"title": name[:120], "source_type": "gdrive", "source_url": web_link, "mime_type": mime, "content": text}

        if mime == "application/vnd.google-apps.spreadsheet":
            dl = client.get(f"https://www.googleapis.com/drive/v3/files/{urllib.parse.quote(fid)}/export", headers=headers, params={"mimeType": "text/csv"})
            dl.raise_for_status()
            text = dl.text.strip()[:MAX_SOURCE_CHARS]
            return {"title": name[:120], "source_type": "gdrive", "source_url": web_link, "mime_type": mime, "content": text}

        # Regular binary file (PDF, DOCX, PPTX, TXT, etc.)
        dl = client.get(f"https://www.googleapis.com/drive/v3/files/{urllib.parse.quote(fid)}", headers=headers, params={"alt": "media", "supportsAllDrives": "true"})
        dl.raise_for_status()
        parsed = extract_uploaded_file(name, dl.content, mime)
        parsed["source_type"] = "gdrive"
        parsed["source_url"] = web_link
        return parsed
