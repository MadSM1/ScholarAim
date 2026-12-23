import { Router } from "express";
import {
  analyzeWorldLanguageCredits,
  generateCollegeFitTips,
  isFalseMissingLanguageTip,
  isWorldLangCourse,
  searchCollegesWithGoogle,
} from "../aiService.js";
import { requireUser } from "../auth.js";
import { lookupCourse, searchCatalog } from "../fisdCatalog.js";
import { computeExactGpaSummary } from "../gpaClient.js";
import { nextId, store, type CollegePlanRecord } from "../store.js";

export const collegeRouter = Router();

function ensurePlan(userId: number): CollegePlanRecord {
  let plan = store.collegePlans.find((p) => p.user_id === userId);
  if (!plan) {
    plan = {
      id: nextId("college_plans"),
      user_id: userId,
      target_college: "UT Austin",
      endorsement: "STEM & Multidisciplinary",
    };
    store.collegePlans.push(plan);
  }
  return plan;
}

collegeRouter.get("/", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const uid = user.id;

  const plan = ensurePlan(uid);
  const planId = plan.id;

  const courses = store.collegeCourses
    .filter((c) => c.plan_id === planId)
    .sort((a, b) =>
      a.grade_level !== b.grade_level
        ? a.grade_level - b.grade_level
        : a.subject_area.localeCompare(b.subject_area)
    );

  // Ensure OTHR FL1-FL4 and World Language courses live in World Languages row
  for (const c of courses) {
    if (c.subject_area === "Electives") {
      const [isWl] = isWorldLangCourse(c.course_code, c.course_name, c.subject_area);
      if (isWl) c.subject_area = "World Languages";
    }
  }

  const transcript = store.transcriptCourses.filter((t) => t.user_id === uid);
  const activeClasses = store.classes.filter(
    (c) => c.user_id === uid && !(c.name || "").toLowerCase().includes("advisory")
  );
  const activities = store.activities
    .filter((a) => a.plan_id === planId)
    .map((a) => {
      let days: string[] = ["M", "W"];
      try {
        days = JSON.parse(a.days_json);
      } catch {
        // default
      }
      return { ...a, days };
    });
  const weeklySchedule = store.weeklySchedule
    .filter((w) => w.plan_id === planId)
    .sort((a, b) => a.id - b.id);
  const tipRows = store.collegeTips
    .filter((t) => t.plan_id === planId)
    .sort((a, b) => b.id - a.id);
  const tipRow = tipRows[0] ?? null;

  const subjectAreas = [
    "Mathematics",
    "Science",
    "Language Arts",
    "Social Studies",
    "World Languages",
    "Technology",
    "Fine Arts",
    "Electives",
  ];
  const matrix: Record<string, Record<string, typeof courses>> = {};
  for (const subj of subjectAreas) {
    matrix[subj] = {
      "8": courses.filter((c) => c.subject_area === subj && c.grade_level === 8),
      "9": courses.filter((c) => c.subject_area === subj && c.grade_level === 9),
      "10": courses.filter((c) => c.subject_area === subj && c.grade_level === 10),
      "11": courses.filter((c) => c.subject_area === subj && c.grade_level === 11),
      "12": courses.filter((c) => c.subject_area === subj && c.grade_level === 12),
    };
  }

  const curGrade = Number(user.grade_level) || 9;
  const nextGrade = Math.min(12, curGrade + 1);

  const isTranscriptEarned = (t: (typeof transcript)[number]) => {
    const cr = Number(t.credits || 0);
    if (cr <= 0) return false;
    const grades = [t.final_grade, t.sem1, t.sem2].filter(
      (g): g is number => g !== null && g !== undefined
    );
    if (grades.length === 0) return true;
    return grades.some((g) => g >= 70);
  };

  const normKey = (code?: string | null, name?: string | null) =>
    (code || name || "")
      .split("-")[0]
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "");

  let earnedFromTranscript = 0;
  const transcriptKeys = new Set<string>();
  for (const t of transcript) {
    if (isTranscriptEarned(t)) {
      earnedFromTranscript += Number(t.credits || 0);
      const kc = normKey(t.course_code, null);
      const kn = normKey(null, t.name);
      if (kc) transcriptKeys.add(kc);
      if (kn) transcriptKeys.add(kn);
    }
  }

  let creditsEarned: number;
  if (transcript.length > 0) {
    let manualCompleted = 0;
    for (const c of courses) {
      if (c.status !== "completed" || c.source === "hac") continue;
      const kc = normKey(c.course_code, null);
      const kn = normKey(null, c.course_name);
      if ((kc && transcriptKeys.has(kc)) || (kn && transcriptKeys.has(kn))) {
        continue;
      }
      manualCompleted += Number(c.credits || 0);
    }
    creditsEarned = earnedFromTranscript + manualCompleted;
  } else {
    creditsEarned = courses
      .filter((c) => c.status === "completed")
      .reduce((s, c) => s + Number(c.credits || 0), 0);
  }

  let inProgCourses = courses.filter(
    (c) => c.status === "in_progress" && c.grade_level === curGrade
  );
  if (inProgCourses.length === 0) {
    inProgCourses = courses.filter((c) => c.status === "in_progress");
  }
  const creditsInProgress =
    inProgCourses.length > 0
      ? inProgCourses.reduce((s, c) => s + Number(c.credits || 0), 0)
      : activeClasses.reduce((s, c) => s + Number(c.credits || 0), 0);

  const nextYearCredits = courses
    .filter(
      (c) =>
        (c.status === "requested" || c.status === "planned") &&
        c.grade_level === nextGrade
    )
    .reduce((s, c) => s + Number(c.credits || 0), 0);

  const endorsementText = (plan.endorsement || "").toLowerCase();
  const creditsNeeded = endorsementText.includes("foundation only") ? 22.0 : 26.0;
  const apCount = courses.filter((c) => c.tier === "AP").length;
  const advCount = courses.filter((c) => c.tier === "Adv").length;

  let tipsData: { do: string[]; skip: string[] } = { do: [], skip: [] };
  const wlInfo = analyzeWorldLanguageCredits(courses, activeClasses);
  if (tipRow) {
    try {
      let rawDo: string[] = JSON.parse(tipRow.do_tips_json);
      let rawSkip: string[] = JSON.parse(tipRow.skip_tips_json);
      if (wlInfo.has_advanced_lang) {
        rawDo = rawDo.filter((t) => !isFalseMissingLanguageTip(t));
        rawSkip = rawSkip.filter((t) => !isFalseMissingLanguageTip(t));
      }
      tipsData = { do: rawDo, skip: rawSkip };
    } catch {
      // ignore
    }
  }

  res.json({
    plan,
    courses,
    matrix,
    activities,
    weekly_schedule: weeklySchedule,
    tips: tipsData,
    stats: {
      credits_earned: Math.round(creditsEarned * 100) / 100,
      credits_in_progress: Math.round(creditsInProgress * 100) / 100,
      projected_credits: Math.round((creditsEarned + creditsInProgress) * 100) / 100,
      credits_needed: creditsNeeded,
      current_grade: curGrade,
      next_grade: nextGrade,
      next_year_credits: Math.round(nextYearCredits * 100) / 100,
      rigor_summary: `${apCount} AP · ${advCount} Adv`,
    },
  });
});

collegeRouter.patch("/plan", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const plan = ensurePlan(user.id);
  const body = req.body || {};
  if (typeof body.target_college === "string") {
    plan.target_college = body.target_college.trim();
  }
  if (typeof body.endorsement === "string") {
    plan.endorsement = body.endorsement.trim();
  }
  res.json({ ok: true });
});

collegeRouter.get("/search", async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const q = String(req.query.q || "");
  const limit = Math.max(1, Math.min(12, Number(req.query.limit || 8)));
  const result = await searchCollegesWithGoogle(q, limit);
  res.json(result);
});

collegeRouter.get("/catalog", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const glRaw = req.query.grade_level;
  const gradeLevel =
    glRaw !== undefined && glRaw !== "" && !Number.isNaN(Number(glRaw))
      ? Number(glRaw)
      : null;
  const result = searchCatalog({
    q: String(req.query.q || ""),
    subject_area: String(req.query.subject_area || ""),
    grade_level: gradeLevel,
    tier: String(req.query.tier || ""),
    year: String(req.query.year || ""),
    high_school_only: true,
    limit: Number(req.query.limit || 30),
  });
  res.json(result);
});

collegeRouter.post("/courses", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const plan = ensurePlan(user.id);
  const body = req.body || {};
  const courseName = String(body.course_name || "").trim();
  const courseCode = String(body.course_code || "").trim();
  const gradeLevel = Number(body.grade_level ?? 11);

  const hit = lookupCourse(courseName, courseCode, gradeLevel);
  const resolvedCode = (courseCode || hit?.course_code || "").trim();
  const resolvedTier =
    (hit?.tier as string | undefined) || String(body.tier || "AP");
  const resolvedCredits =
    hit && Number(hit.credits) > 0
      ? Number(hit.credits)
      : Number(body.credits ?? 1.0);
  const resolvedSubject =
    String(body.subject_area || "").trim() ||
    String(hit?.subject_area || "Electives");

  const id = nextId("college_courses");
  store.collegeCourses.push({
    id,
    plan_id: plan.id,
    subject_area: resolvedSubject,
    grade_level: gradeLevel,
    course_code: resolvedCode,
    course_name: courseName,
    tier: resolvedTier,
    credits: resolvedCredits,
    status: "requested",
    source: "manual",
  });

  res.json({
    id,
    course_name: courseName,
    course_code: resolvedCode,
    tier: resolvedTier,
    credits: resolvedCredits,
    catalog_verified: Boolean(hit),
  });
});

collegeRouter.delete("/courses/:courseId", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const cid = Number(req.params.courseId);
  const plan = ensurePlan(user.id);
  store.collegeCourses = store.collegeCourses.filter(
    (c) => !(c.id === cid && c.plan_id === plan.id)
  );
  res.json({ ok: true });
});

collegeRouter.post("/activities", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const plan = ensurePlan(user.id);
  const body = req.body || {};
  const id = nextId("activities");
  store.activities.push({
    id,
    plan_id: plan.id,
    name: String(body.name || "").trim(),
    role: String(body.role || "").trim(),
    category: String(body.category || "Club").trim() || "Club",
    hours_per_week: Number(body.hours_per_week ?? 3.0),
    days_json: JSON.stringify(Array.isArray(body.days) ? body.days : ["M", "W"]),
    color: String(body.color || "indigo"),
  });
  res.json({ id });
});

collegeRouter.delete("/activities/:activityId", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const aid = Number(req.params.activityId);
  const plan = ensurePlan(user.id);
  store.activities = store.activities.filter(
    (a) => !(a.id === aid && a.plan_id === plan.id)
  );
  res.json({ ok: true });
});

collegeRouter.post("/schedule", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const plan = ensurePlan(user.id);
  const body = req.body || {};
  const id = nextId("weekly_schedule");
  store.weeklySchedule.push({
    id,
    plan_id: plan.id,
    day_of_week: String(body.day_of_week || "Monday").trim(),
    title: String(body.title || "").trim(),
    time_str: String(body.time_str || "4:00 PM").trim() || "4:00 PM",
    category: String(body.category || "Commitment").trim() || "Commitment",
  });
  res.json({ id });
});

collegeRouter.delete("/schedule/:itemId", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const itemId = Number(req.params.itemId);
  const plan = ensurePlan(user.id);
  store.weeklySchedule = store.weeklySchedule.filter(
    (w) => !(w.id === itemId && w.plan_id === plan.id)
  );
  res.json({ ok: true });
});

collegeRouter.post("/tips/refresh", async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const uid = user.id;
  const plan = ensurePlan(uid);
  const courses = store.collegeCourses.filter((c) => c.plan_id === plan.id);
  const activities = store.activities.filter((a) => a.plan_id === plan.id);
  const classes = store.classes.filter(
    (c) => c.user_id === uid && !(c.name || "").toLowerCase().includes("advisory")
  );
  const transcript = store.transcriptCourses.filter((t) => t.user_id === uid);

  const gpa = await computeExactGpaSummary(classes, transcript);
  const tips = await generateCollegeFitTips({
    targetCollege: plan.target_college || "Top University",
    endorsement: plan.endorsement || "STEM",
    courses,
    activities,
    currentClasses: classes,
    weightedGpa: gpa.weighted,
  });

  store.collegeTips.push({
    id: nextId("college_tips"),
    plan_id: plan.id,
    do_tips_json: JSON.stringify(tips.do),
    skip_tips_json: JSON.stringify(tips.skip),
    generated_at: new Date().toISOString(),
  });

  res.json({ tips });
});
