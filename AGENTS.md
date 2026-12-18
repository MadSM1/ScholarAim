---
description: Frisco ISD 2026-28 Course Catalog and GPA invariants for ScholarAim.
---

# ScholarAim — Frisco ISD Course & GPA Rules

- **Official Course Source:** Always cross-reference Frisco ISD's official 2026–27 & 2027–28 Course Catalog (`backend/data/fisd_catalog.json` / `backend/fisd_catalog.py`, synced from `https://resources.friscoisd.org/api/v2/CourseCatalog`) and activate the `frisco-isd-course-catalog` skill whenever classifying course tiers (`AP` 6.0 / `Adv` 5.5 / `Reg` 5.0), adding/looking up courses, updating the 4-Year College Plan, or modifying AI Fit course suggestions.
- **Tier Classification (`backend/config.py`, `backend/fisd_catalog.py`, `backend/hac_sync.py`):** Look up courses against the official FISD catalog first (preserving special 6.0 weights like `Multivariable Calculus` and `Computer Science 3 Adv`, special 5.5 weights like `Academic Decathlon`, `ISM`, `Dual Credit`, and middle-school Grade 7/8 `ALG 1` `03100500` / `GEOM` `03100700`), and exclude `Advisory` from all Grades and GPA views.
- **Semester Averaging (`backend/gpa_client.py`, `backend/grades_routes.py`, `frontend/js/grades.js`):** Compute semester averages using FISD half-up whole-number rounding on `(Q1 + Q2) / 2` and `(Q3 + Q4) / 2` — never display single-quarter `percent` as the semester average.
- **Grade Level & Academic Lettering:** Always show the student's actual enrolled `grade_level` (never credit-inferred standing) and count only High School (grades 9–12) semesters toward FISD's 5-semester Academic Lettering requirement.
- **World Language Credits:** Treat `OTHR FL1`–`FL4` as fulfilled World Language credits in both the 4-year matrix and AI College Fit tips.
