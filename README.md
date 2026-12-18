# ScholarAim

All-in-one Frisco ISD high school student portal for live HAC & Canvas grade tracking, weighted/unweighted GPA calculation, 4-year college planning, and a NotebookLM-style AI Study Studio grounded in student sources and Supabase AP Curriculum & Exam Description (CED) references.

## Live Services
- **Web App (Cloud Run):** `https://scholaraim-2r4kismoha-uc.a.run.app`
- **AP Question Bank API:** `https://ap-question-api-2r4kismoha-uc.a.run.app`

## Key Features
- **Live HAC + Canvas Sync:** Grades, attendance, assignments, transcripts, and encrypted session-bound refresh.
- **Frisco ISD GPA Calculator & Target GPA Planner:** Cross-referenced against Frisco ISD's official 2026–28 Course Catalog (631 courses, AP 6.0 / Adv 5.5 / Reg 5.0).
- **4-Year College Planner:** Target college search with location disambiguation, course requests, and FISD course code copy.
- **AI Study Studio:**
  - **Named Study Threads (`+ Add Thread`):** Automatically identifies course, AP subject slug, and unit/topic from the thread name.
  - **NotebookLM-Style Multi-Source Library:** Upload PDFs, DOCX, PPTX, TXT/MD/CSV/HTML, audio/video files, paste YouTube/website links, paste teacher notes, or import directly from Google Drive.
  - **Strict 2-Mode Grounding:** Study notes, explanations, and feedback strictly use only attached thread sources + verified Supabase AP Bank sources. Full generative AI vision/reasoning unlocks only when checking student work (`📷 Photo` or `Check My Work`).
  - **Practice Quiz & AP FRQ Grader:** Linked to `ap-question-api` and Supabase `student_attempts`.

## Local Development
```bash
cp .env.example .env
# Fill in your keys in .env (never commit .env)
python3 -m venv .venv
source .venv/bin/activate
pip install -e .
uvicorn backend.main:app --reload --port 8080
```

## Google Drive Sign-In Setup
1. In Google Cloud Console → **APIs & Services → Credentials**, create an **OAuth 2.0 Client ID** (Web application).
2. Add `https://scholaraim-2r4kismoha-uc.a.run.app` (and `http://localhost:8080` for local dev) to **Authorized JavaScript origins**.
3. Set `GOOGLE_DRIVE_CLIENT_ID` in Cloud Run (or paste it directly in the app's **Add Source → Google Drive** modal).

## Connecting to Google AI Studio Build
ScholarAim includes CORS middleware allowing `https://aistudio.google.com` and `*.googleusercontent.com`. Connect this repository in Google AI Studio (**Build → Import from GitHub**) or call the Cloud Run API directly from a Google AI Studio frontend.
