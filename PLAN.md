# ScholarAim — Implementation Plan

> **App Name:** `ScholarAim` (configurable in `backend/config.py`)  
> **Stack:** Python 3 + FastAPI + SQLite + HTML/CSS/Vanilla JS + `google-genai` (server-side only)  
> **Focus:** Student experience first (Phases 1–5), followed by Student Tests & Teacher Portal (Phases 6–7).

---

## Architecture & Folder Structure

```text
scholaraim/
├── PLAN.md                  # Living implementation plan & phase checklist
├── pyproject.toml           # Python dependencies (managed with uv)
├── .env.example             # Environment variable template
├── .env                     # Local secrets (GEMINI_API_KEY, SESSION_SECRET) - never committed
├── app.db                   # SQLite database (auto-created & seeded on startup)
├── backend/
│   ├── __init__.py
│   ├── config.py            # APP_NAME, theme defaults, FISD GPA tier rules, env loading
│   ├── database.py          # SQLite schema & connection helpers
│   ├── seed.py              # Realistic Demo Student data (classes, assignments, transcript, schedule, plan)
│   ├── hac_sync.py          # Zero-dependency Frisco ISD / HAC client & parser + GPA calculator
│   ├── ai_service.py        # Server-side Gemini Interactions API wrapper (Phases 4 & 5)
│   └── main.py              # FastAPI app, session auth, REST endpoints, static frontend serving
└── frontend/
    ├── index.html           # Mobile-first shell, HAC/Demo login, 5-tab bottom bar, More drawer, modals
    ├── styles.css           # Calm White default + Dark/Galaxy/Aurora/Neon/Ember/Tide + Custom Theme vars
    └── js/
        ├── app.js           # Auth, state, theme engine & customizer, navigation, HAC/Canvas connect, Settings/Guides
        ├── dashboard.js     # Phase 2: Home dashboard (GPA/Rank privacy, Recently Posted, Missing Work)
        ├── grades.js        # Phase 2: Grades (Q1-Q4, expandable + editable assignments), GPA Calculator, Trends, Records
        ├── tasks.js         # Phase 3: Canvas sync, task checklist, 7-day Agenda, This Week
        ├── college.js       # Phase 4: 4-Year Course Plan, Course Requests, Activities, Gemini Do/Skip Tips
        └── ai_help.js       # Phase 5: Step-by-step Gemini Homework Helper + assignment picker
```

---

## Data Model (SQLite)

- **`users`**: `id`, `username`, `name`, `role`, `grade_level`, `school_name`, `is_demo`, `hac_connected`, `hac_url`, `canvas_connected`, `canvas_url`, `canvas_token`, `settings_json`, `last_synced_at`, `created_at`
- **`classes`**: `id`, `user_id`, `course_code`, `name`, `teacher_name`, `teacher_email`, `room`, `period`, `day_type`, `semester`, `tier` (`AP` | `Adv` | `Reg`), `credits`, `q1`, `q2`, `q3`, `q4`, `percent`, `letter_grade`, `is_included`
- **`assignments`**: `id`, `user_id`, `class_id`, `title`, `category` (`Assessments` | `Progress` | `Homework`), `score`, `total_points`, `due_date`, `completed`, `is_missing`, `source` (`hac` | `canvas` | `manual`), `posted_at`
- **`transcript_courses`**: `id`, `user_id`, `school_year`, `grade_level`, `course_code`, `name`, `tier`, `sem1`, `sem2`, `final_grade`, `credits`, `is_ea`, `is_included`
- **`interim_progress`**: `id`, `user_id`, `report_date`, `period`, `course_name`, `teacher_name`, `room`, `progress_grade`
- **`attendance_events`**: `id`, `user_id`, `event_date`, `day_label`, `details`, `category`
- **`gpa_scenarios`**: `id`, `user_id`, `name`, `overrides_json`, `created_at`
- **`college_plans`**: `id`, `user_id`, `target_college`, `endorsement`
- **`college_courses`**: `id`, `plan_id`, `subject_area`, `grade_level`, `course_code`, `course_name`, `tier`, `credits`, `status`
- **`activities`**: `id`, `plan_id`, `name`, `hours_per_week`, `days_json`, `color`
- **`college_tips`**: `id`, `plan_id`, `do_tips_json`, `skip_tips_json`, `generated_at`
- **`tutor_messages`**: `id`, `user_id`, `assignment_id`, `interaction_id`, `role`, `content`, `created_at`

---

## Build Phases & Status

- [x] **Phase 1: Setup, HAC/Demo Login, Navigation Shell, Themes & Guides**
  - FastAPI + SQLite setup, `.env` for `GEMINI_API_KEY`, configurable `APP_NAME`
  - HAC login form (browser password-manager friendly) + `hac_client` backend integration + **Try Demo Student** with full sample data
  - HAC & Canvas connection modal (Canvas Access Token + manual Sync)
  - Mobile-first 5-tab bottom bar (`Home`, `Grades`, `Tasks`, `College`, `AI Help`) + `More` drawer (`Schedule`, `Teachers`, `Interim Progress`, `Transcript`, `Attendance`, `FAQ`, `GPA Guide`, `HAC Guide`, `Privacy`, `Settings`)
  - Preset themes (`Light`, `Dark`, `Galaxy`, `Aurora`, `Neon`, `Ember`, `Tide`) + Accent color picker + **Custom Theme Builder** + Settings toggles
  - Built-in `FAQ`, `GPA Guide`, `HAC Guide`, and `Privacy` pages
- [x] **Phase 2: Dashboard, Grades Portal, GPA Calculator, Trends & School Records**
  - Home dashboard (`Your GPA`, `Official GPA`, `Class Rank` blur/peek or `Upcoming`, `Recently Posted`, `Missing Work`, `Current Grades`)
  - Grades tab (`Q1–Q4`, `Sort`, `Expand all`, `Refresh`, expandable class cards with individual assignment scores and live inline editing)
  - Interactive GPA Calculator (`Weighted 5.0/5.5/6.0` & `Unweighted 4.0`, `Q1–Q4` / `S1–S2` what-if edits, course tier switches, `Count credit-by-exam (EA)` toggle, `+ Add` course, saved scenarios, `GPA by semester`)
  - Trends analytics (Semester GPA line chart, class-by-class sparklines, `Most improved` / `Biggest drop`, quarter-by-quarter table)
  - School Records (`A Day / B Day` Schedule, Teacher directory with copy email, Interim Progress tabs, Transcript history, Attendance flagged days)
- [x] **Phase 3: Tasks, Canvas Sync, 7-Day Agenda & This Week**
  - Live Canvas Access Token + manual Sync for assignments
  - Upcoming/overdue task checklist with completion persistence & `Help` button hooks
  - 7-day `Mon–Sun` Agenda with `+ Add` per day & `This Week` graded/due feed
- [x] **Phase 4: 4-Year Course Plan, Course Requests & College AI**
  - Subject-area × Grade 8–12 matrix (`Credits earned`, `Next year`, `Rigor`), `Course Requests` (`+ Add` / `Drop`, remaining graduation credits, endorsement slots)
  - Extracurriculars + `M–F` schedule view & target college editor
  - Server-side Gemini `Do / Skip` college fit suggestions (on-demand Refresh, clearly labeled as suggestions)
- [x] **Phase 5: AI Homework Helper**
  - Server-side Gemini step-by-step tutor (`Read → Set up → Solve`), hints before full answers, `Check my work`, and `Pick homework` from Tasks
- [ ] **Phase 6: Student Tests (Deferred until Student Portal is complete)**
  - Upcoming tests list (`Open` vs `Opens <date>`), multiple-choice test runner (`Question X of N`), auto-grading, score review
- [ ] **Phase 7: Teacher Portal (Deferred until Student Portal is complete)**
  - Teacher sign-in, test builder, open/close schedule & manual toggle, student score summary
