import { Router } from "express";
import { requireUser } from "../auth.js";
import { DEFAULT_SETTINGS, letterFromPercent } from "../config.js";
import {
  clampGrade,
  computeCourseSemesterAverages,
  computeExactGpaSummary,
  computeExactQuarterGpa,
  computeTranscriptFinal,
  roundHalfUpInt,
  solveTargetGpaExact,
} from "../gpaClient.js";
import {
  nextId,
  store,
  type ClassRecord,
  type TranscriptRecord,
  type UserRecord,
} from "../store.js";

export const gradesRouter = Router();

function filterNonAdvisoryClasses(classes: ClassRecord[]): ClassRecord[] {
  return classes.filter(
    (c) =>
      !(c.name || "").toLowerCase().includes("advisory") &&
      !(c.course_code || "").toLowerCase().includes("advisory")
  );
}

function parseShortDate(raw?: string | null): Date | null {
  if (!raw) return null;
  const text = raw.trim().split(" ")[0];
  let m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  m = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (m) {
    let yr = Number(m[3]);
    if (yr < 100) yr += 2000;
    const d = new Date(yr, Number(m[1]) - 1, Number(m[2]));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function periodSortCompare(a: ClassRecord, b: ClassRecord): number {
  const key = (c: ClassRecord): [number, number, string, string] => {
    const p = String(c.period || "").trim();
    const m = p.match(/^(\d+)/);
    if (m) return [0, Number(m[1]), p, c.name || ""];
    return [1, 999, p, c.name || ""];
  };
  const ka = key(a);
  const kb = key(b);
  if (ka[0] !== kb[0]) return ka[0] - kb[0];
  if (ka[1] !== kb[1]) return ka[1] - kb[1];
  if (ka[2] !== kb[2]) return ka[2].localeCompare(kb[2]);
  return ka[3].localeCompare(kb[3]);
}

function adjustFriscoSummary(
  friscoSummary: Record<string, any> | null,
  user: UserRecord,
  classes: ClassRecord[],
  transcript: TranscriptRecord[]
): Record<string, any> | null {
  if (!friscoSummary) return friscoSummary;
  const fs = { ...friscoSummary };

  const gradeMap: Record<number, string> = {
    9: "Freshman (9th)",
    10: "Sophomore (10th)",
    11: "Junior (11th)",
    12: "Senior (12th)",
  };
  const gl = Number(user.grade_level) || 0;
  if (gradeMap[gl]) {
    fs.gradeLevelClassification = gradeMap[gl];
  }

  // Count only High School (grades 9-12) semesters toward FISD's 5-semester Academic Lettering requirement
  const hsTerms = new Set<string>();
  for (const t of transcript) {
    if (!t.is_included || t.is_ea) continue;
    const digits = String(t.grade_level || "").replace(/\D+/g, "");
    const tGl = Number(digits) || 0;
    if (tGl < 9) continue;
    const yr = (t.school_year || "HS").trim();
    if (t.sem1 !== null && t.sem1 !== undefined) hsTerms.add(`${yr}-S1`);
    if (t.sem2 !== null && t.sem2 !== undefined) hsTerms.add(`${yr}-S2`);
    if (
      t.sem1 === null &&
      t.sem2 === null &&
      t.final_grade !== null &&
      t.final_grade !== undefined
    ) {
      hsTerms.add(`${yr}-F`);
    }
  }

  const hasCurS1 = classes.some(
    (c) => c.is_included && (c.q1 !== null || c.q2 !== null)
  );
  const hasCurS2 = classes.some(
    (c) => c.is_included && (c.q3 !== null || c.q4 !== null)
  );
  if (hasCurS1) hsTerms.add("CURRENT-S1");
  if (hasCurS2) hsTerms.add("CURRENT-S2");

  if (fs.academicLettering && typeof fs.academicLettering === "object") {
    const lettering = { ...fs.academicLettering };
    const minSems = Number(lettering.minSemestersRequired) || 5;
    const hsCount = hsTerms.size;
    const gpaMet = Boolean(lettering.weightedGpaMet);
    const minGpa = String(lettering.minWeightedGpaRequired || "4.50");
    lettering.semestersCompleted = hsCount;
    lettering.eligible = gpaMet && hsCount >= minSems;
    lettering.statusText = lettering.eligible
      ? `Academic Lettering Eligible (${hsCount} HS semesters · ≥ ${minGpa})`
      : gpaMet
        ? `GPA met (≥ ${minGpa}) · ${hsCount} of ${minSems} HS semesters`
        : `Need ≥ ${minGpa} GPA · ${hsCount} of ${minSems} HS semesters`;
    fs.academicLettering = lettering;
  }

  return fs;
}

function recalcClassAverage(classId: number, quarter: "q1" | "q2" | "q3" | "q4" = "q2") {
  const cls = store.classes.find((c) => c.id === classId);
  if (!cls) return null;
  const rows = store.assignments.filter(
    (a) => a.class_id === classId && a.score !== null
  );
  if (rows.length === 0) return cls;

  const assess = rows
    .filter((r) => r.category === "Assessments")
    .map((r) => ((r.score ?? 0) / (r.total_points || 100)) * 100);
  const prog = rows
    .filter((r) => r.category !== "Assessments")
    .map((r) => ((r.score ?? 0) / (r.total_points || 100)) * 100);

  let avg: number;
  if (assess.length > 0 && prog.length > 0) {
    avg =
      (assess.reduce((s, v) => s + v, 0) / assess.length) * 0.6 +
      (prog.reduce((s, v) => s + v, 0) / prog.length) * 0.4;
  } else {
    const all = [...assess, ...prog];
    avg = all.reduce((s, v) => s + v, 0) / all.length;
  }
  avg = Math.round(avg * 100) / 100;
  cls.percent = avg;
  cls.letter_grade = letterFromPercent(avg);
  cls[quarter] = avg;
  return cls;
}

// ---------- Dashboard ----------

gradesRouter.get("/dashboard", async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const settings = { ...DEFAULT_SETTINGS, ...(user.settings || {}) };
  const uid = user.id;

  const classes = filterNonAdvisoryClasses(
    store.classes
      .filter((c) => c.user_id === uid)
      .sort((a, b) => a.name.localeCompare(b.name))
  );
  const transcript = store.transcriptCourses.filter((t) => t.user_id === uid);
  const assignments = store.assignments.filter(
    (a) => a.user_id === uid && a.source !== "whatif"
  );

  const gpa = await computeExactGpaSummary(
    classes,
    transcript,
    Boolean(settings.count_ea_courses)
  );
  const friscoSummary = adjustFriscoSummary(
    gpa.frisco_summary,
    user,
    classes,
    transcript
  );

  const classLookup = new Map(classes.map((c) => [c.id, c]));
  const assignCounts = new Map<number, number>();
  for (const a of assignments) {
    if (a.class_id) {
      assignCounts.set(a.class_id, (assignCounts.get(a.class_id) || 0) + 1);
    }
  }

  const today = new Date();
  today.setHours(23, 59, 59, 999);
  const weekAgo = new Date();
  weekAgo.setDate(weekAgo.getDate() - 14);
  weekAgo.setHours(0, 0, 0, 0);

  const recentCandidates: Array<{ d: Date; a: (typeof assignments)[number] }> = [];
  for (const a of assignments) {
    if (a.score === null) continue;
    const d = parseShortDate(a.posted_at) || parseShortDate(a.due_date);
    if (!d) continue;
    if (d >= weekAgo && d <= today) {
      recentCandidates.push({ d, a });
    }
  }
  recentCandidates.sort((x, y) => {
    const diff = y.d.getTime() - x.d.getTime();
    return diff !== 0 ? diff : y.a.id - x.a.id;
  });

  const recentlyPosted = recentCandidates.slice(0, 8).map(({ a }) => ({
    id: a.id,
    title: a.title,
    class_name: (a.class_id && classLookup.get(a.class_id)?.name) || "Class",
    score: a.score,
    total_points: a.total_points,
    posted_at: a.posted_at || a.due_date || "",
  }));

  const missingWork = assignments
    .filter((a) => a.is_missing && !a.completed)
    .map((a) => ({
      id: a.id,
      title: a.title,
      class_name: (a.class_id && classLookup.get(a.class_id)?.name) || "Class",
      due_date: a.due_date,
    }));

  const upcomingWork = assignments
    .filter((a) => !a.completed)
    .map((a) => ({
      id: a.id,
      title: a.title,
      class_name: (a.class_id && classLookup.get(a.class_id)?.name) || "Class",
      due_date: a.due_date,
    }));

  res.json({
    weighted_gpa: gpa.weighted,
    unweighted_gpa: gpa.unweighted,
    weighted_gpa_5dp: gpa.weighted_5dp,
    unweighted_gpa_3dp: gpa.unweighted_3dp,
    frisco_summary: friscoSummary,
    gpa_engine: gpa.engine,
    official_gpa: user.official_gpa,
    class_rank: user.class_rank || "N/A",
    recently_posted: recentlyPosted,
    missing_work: missingWork,
    upcoming_work: upcomingWork,
    classes: classes.map((c) => ({
      ...c,
      assignment_count: assignCounts.get(c.id) || 0,
    })),
    last_synced_at: user.last_synced_at,
  });
});

// ---------- Grades ----------

gradesRouter.get("/grades", async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const uid = user.id;
  const rawQ = String(req.query.quarter || "q2").toLowerCase();
  const q: "q1" | "q2" | "q3" | "q4" =
    rawQ === "q1" || rawQ === "q2" || rawQ === "q3" || rawQ === "q4"
      ? rawQ
      : "q2";

  const classes = filterNonAdvisoryClasses(
    store.classes
      .filter((c) => c.user_id === uid)
      .sort((a, b) => a.name.localeCompare(b.name))
  );
  const assignments = store.assignments
    .filter((a) => a.user_id === uid && a.source !== "whatif")
    .sort((a, b) => b.id - a.id);

  const byClass = new Map<number, typeof assignments>();
  for (const a of assignments) {
    if (a.class_id) {
      const list = byClass.get(a.class_id) ?? [];
      list.push(a);
      byClass.set(a.class_id, list);
    }
  }

  const enrichedClasses = classes.map((c) => {
    const qVal = c[q];
    const cItems = byClass.get(c.id) ?? [];
    const assess = cItems
      .filter((a) => a.score !== null && a.category === "Assessments")
      .map((a) => ((a.score ?? 0) / (a.total_points || 100)) * 100);
    const prog = cItems
      .filter((a) => a.score !== null && a.category !== "Assessments")
      .map((a) => ((a.score ?? 0) / (a.total_points || 100)) * 100);

    return {
      ...c,
      ...computeCourseSemesterAverages(c),
      active_percent: qVal,
      active_letter: letterFromPercent(qVal),
      assignments: cItems,
      assignment_count: cItems.length,
      assessments_avg:
        assess.length > 0
          ? Math.round((assess.reduce((s, v) => s + v, 0) / assess.length) * 10) / 10
          : null,
      progress_avg:
        prog.length > 0
          ? Math.round((prog.reduce((s, v) => s + v, 0) / prog.length) * 10) / 10
          : null,
    };
  });

  const qGpa = await computeExactQuarterGpa(classes, q);

  res.json({
    quarter: q,
    quarter_weighted_gpa: qGpa.weighted,
    quarter_unweighted_gpa: Math.round(qGpa.unweighted * 100) / 100,
    quarter_weighted_5dp: qGpa.weighted_5dp,
    quarter_unweighted_3dp: qGpa.unweighted_3dp,
    gpa_engine: qGpa.engine,
    classes: enrichedClasses,
    last_synced_at: user.last_synced_at,
  });
});

gradesRouter.patch("/grades/assignments/:assignmentId", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  res.status(410).json({
    detail:
      "What-If score edits are now temporary. Please refresh the page to load the latest version.",
  });
});

gradesRouter.post("/grades/classes/:classId/assignments", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  res.status(410).json({
    detail:
      "What-If grades are now temporary. Please refresh the page to load the latest version.",
  });
});

gradesRouter.delete("/grades/assignments/:assignmentId", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const aid = Number(req.params.assignmentId);
  const idx = store.assignments.findIndex(
    (a) => a.id === aid && a.user_id === user.id
  );
  if (idx === -1) {
    res.status(404).json({ detail: "Assignment not found." });
    return;
  }
  const item = store.assignments[idx];
  if (item.source !== "whatif") {
    res
      .status(400)
      .json({ detail: "Only What-If assignments can be deleted." });
    return;
  }
  store.assignments.splice(idx, 1);
  const updatedClass = item.class_id ? recalcClassAverage(item.class_id) : null;
  res.json({ ok: true, class: updatedClass });
});

// ---------- GPA Calculator ----------

gradesRouter.get("/gpa", async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const settings = { ...DEFAULT_SETTINGS, ...(user.settings || {}) };
  const countEa = Boolean(settings.count_ea_courses);
  const uid = user.id;

  const classes = filterNonAdvisoryClasses(
    store.classes
      .filter((c) => c.user_id === uid)
      .sort((a, b) => a.name.localeCompare(b.name))
  );
  const transcript = store.transcriptCourses
    .filter((t) => t.user_id === uid)
    .sort((a, b) => {
      const yr = b.school_year.localeCompare(a.school_year);
      return yr !== 0 ? yr : a.name.localeCompare(b.name);
    });
  const scenarios = store.gpaScenarios
    .filter((s) => s.user_id === uid)
    .sort((a, b) => b.id - a.id);

  const [cum, sem] = await Promise.all([
    computeExactGpaSummary(classes, transcript, countEa),
    computeExactGpaSummary(classes, [], countEa),
  ]);
  const friscoSummary = adjustFriscoSummary(
    cum.frisco_summary,
    user,
    classes,
    transcript
  );

  res.json({
    cumulative_weighted: cum.weighted,
    cumulative_unweighted: cum.unweighted,
    cumulative_weighted_5dp: cum.weighted_5dp,
    cumulative_unweighted_3dp: cum.unweighted_3dp,
    cumulative_credits: cum.credits,
    semester_weighted: sem.weighted,
    semester_unweighted: sem.unweighted,
    semester_weighted_5dp: sem.weighted_5dp,
    semester_unweighted_3dp: sem.unweighted_3dp,
    semester_credits: sem.credits,
    grade_level: user.grade_level,
    frisco_summary: friscoSummary,
    terms: cum.terms,
    audit: cum.audit,
    gpa_engine: cum.engine,
    count_ea_courses: countEa,
    classes: classes.map((c) => ({ ...c, ...computeCourseSemesterAverages(c) })),
    transcript: transcript.map((t) => ({
      ...t,
      computed_final: computeTranscriptFinal(t),
    })),
    scenarios,
  });
});

gradesRouter.post("/gpa/target", async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const settings = { ...DEFAULT_SETTINGS, ...(user.settings || {}) };
  const countEa = Boolean(settings.count_ea_courses);
  const uid = user.id;

  const body = req.body || {};
  const isUnweighted =
    String(body.scale_mode || "weighted").trim().toLowerCase() === "unweighted";
  const scaleMax = isUnweighted ? 4.0 : 6.0;

  let curGpa = body.current_gpa;
  let curCredits = body.current_gpa_credits;
  if (curGpa === undefined || curGpa === null || curCredits === undefined || curCredits === null) {
    const classes = filterNonAdvisoryClasses(
      store.classes.filter((c) => c.user_id === uid)
    );
    const transcript = store.transcriptCourses.filter((t) => t.user_id === uid);
    const cum = await computeExactGpaSummary(classes, transcript, countEa);
    if (curGpa === undefined || curGpa === null) {
      curGpa = isUnweighted
        ? Number(cum.unweighted_3dp || cum.unweighted)
        : Number(cum.weighted_5dp || cum.weighted);
    }
    if (curCredits === undefined || curCredits === null) {
      curCredits = cum.credits;
    }
  }

  const result = await solveTargetGpaExact({
    currentGpa: curGpa,
    currentGpaCredits: curCredits,
    targetGpa: body.target_gpa,
    plannedCredits: body.planned_credits,
    scaleMax,
    expectedFutureGpa: body.expected_future_gpa ?? null,
    precision: 5,
  });
  res.json(result);
});

gradesRouter.patch("/gpa/classes/:classId", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const cid = Number(req.params.classId);
  const c = store.classes.find((x) => x.id === cid && x.user_id === user.id);
  if (!c) {
    res.status(404).json({ detail: "Class not found." });
    return;
  }
  const body = req.body || {};
  const normQ = (field: "q1" | "q2" | "q3" | "q4") => {
    if (!(field in body)) return c[field];
    const clamped = clampGrade(body[field]);
    return clamped !== null ? roundHalfUpInt(clamped) : null;
  };
  c.q1 = normQ("q1");
  c.q2 = normQ("q2");
  c.q3 = normQ("q3");
  c.q4 = normQ("q4");
  if (
    "tier" in body &&
    ["AP", "Adv", "Reg", "Not Counted"].includes(body.tier)
  ) {
    c.tier = body.tier;
  }
  if ("is_included" in body && body.is_included !== null && body.is_included !== undefined) {
    c.is_included = body.is_included ? 1 : 0;
  }
  if (["q1", "q2", "q3", "q4"].some((k) => k in body)) {
    const latest = [c.q4, c.q3, c.q2, c.q1].find((v) => v !== null) ?? null;
    c.percent = latest;
    c.letter_grade = letterFromPercent(latest);
  }
  res.json({ ok: true });
});

gradesRouter.patch("/gpa/transcript/:rowId", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const rid = Number(req.params.rowId);
  const t = store.transcriptCourses.find(
    (x) => x.id === rid && x.user_id === user.id
  );
  if (!t) {
    res.status(404).json({ detail: "Transcript course not found." });
    return;
  }
  const body = req.body || {};
  const normSem = (field: "sem1" | "sem2") => {
    if (!(field in body)) return t[field];
    const clamped = clampGrade(body[field]);
    return clamped !== null ? roundHalfUpInt(clamped) : null;
  };
  t.sem1 = normSem("sem1");
  t.sem2 = normSem("sem2");
  if ("final_grade" in body) {
    const clamped = clampGrade(body.final_grade);
    t.final_grade = clamped !== null ? roundHalfUpInt(clamped) : null;
  } else if ("sem1" in body || "sem2" in body) {
    t.final_grade = computeTranscriptFinal({
      sem1: t.sem1,
      sem2: t.sem2,
      final_grade: null,
    });
  }
  if (
    "tier" in body &&
    ["AP", "Adv", "Reg", "Not Counted"].includes(body.tier)
  ) {
    t.tier = body.tier;
  }
  if ("is_included" in body && body.is_included !== null && body.is_included !== undefined) {
    t.is_included = body.is_included ? 1 : 0;
  }
  res.json({ ok: true });
});

gradesRouter.post("/gpa/courses", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const body = req.body || {};
  const tier = ["AP", "Adv", "Reg"].includes(body.tier) ? body.tier : "Reg";
  const grade = Number(body.grade ?? 95);
  const credits = Number(body.credits ?? 1.0);
  const id = nextId("classes");
  store.classes.push({
    id,
    user_id: user.id,
    course_code: "CUSTOM",
    name: String(body.name || "").trim() || "Custom Course",
    teacher_name: "",
    teacher_email: "",
    room: "",
    period: "EXT",
    day_type: "A",
    semester: "SUM",
    tier,
    credits,
    q1: grade,
    q2: grade,
    q3: null,
    q4: null,
    percent: grade,
    letter_grade: letterFromPercent(grade),
    is_included: 1,
  });
  res.json({ id });
});

gradesRouter.post("/gpa/scenarios", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const body = req.body || {};
  const id = nextId("gpa_scenarios");
  store.gpaScenarios.push({
    id,
    user_id: user.id,
    name: String(body.name || "").trim() || "What-If Scenario",
    overrides_json: JSON.stringify(body.overrides || {}),
    created_at: new Date().toISOString(),
  });
  res.json({ id });
});

// ---------- Trends & School Records ----------

gradesRouter.get("/trends", async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const uid = user.id;
  const classes = filterNonAdvisoryClasses(
    store.classes
      .filter((c) => c.user_id === uid)
      .sort((a, b) => a.name.localeCompare(b.name))
  );
  const assignments = store.assignments.filter(
    (a) => a.user_id === uid && a.source !== "whatif" && a.score !== null
  );

  const byClass = new Map<number, typeof assignments>();
  for (const a of assignments) {
    if (a.class_id) {
      const list = byClass.get(a.class_id) ?? [];
      list.push(a);
      byClass.set(a.class_id, list);
    }
  }

  const q1Vals = classes.map((c) => c.q1).filter((v): v is number => v !== null);
  const q2Vals = classes.map((c) => c.q2).filter((v): v is number => v !== null);
  const q1Avg =
    q1Vals.length > 0
      ? Math.round((q1Vals.reduce((s, v) => s + v, 0) / q1Vals.length) * 10) / 10
      : 0;
  const q2Avg =
    q2Vals.length > 0
      ? Math.round((q2Vals.reduce((s, v) => s + v, 0) / q2Vals.length) * 10) / 10
      : 0;

  const deltas: Array<[number, string]> = [];
  const classCards = classes.map((c) => {
    const delta =
      c.q1 !== null && c.q2 !== null
        ? Math.round((c.q2 - c.q1) * 10) / 10
        : 0;
    if (c.q1 !== null && c.q2 !== null) deltas.push([delta, c.name]);
    const items = byClass.get(c.id) ?? [];
    const tests = items
      .filter((a) => a.category === "Assessments" && a.score !== null)
      .map((a) => a.score!);
    const prac = items
      .filter((a) => a.category !== "Assessments" && a.score !== null)
      .map((a) => a.score!);
    return {
      name: c.name,
      q1: c.q1,
      q2: c.q2,
      q3: c.q3,
      q4: c.q4,
      delta,
      tests_avg:
        tests.length > 0
          ? Math.round((tests.reduce((s, v) => s + v, 0) / tests.length) * 10) / 10
          : null,
      practice_avg:
        prac.length > 0
          ? Math.round((prac.reduce((s, v) => s + v, 0) / prac.length) * 10) / 10
          : null,
    };
  });

  const mostImproved =
    deltas.length > 0
      ? deltas.reduce((best, cur) => (cur[0] > best[0] ? cur : best))
      : ([0, "—"] as [number, string]);
  const biggestDrop =
    deltas.length > 0
      ? deltas.reduce((worst, cur) => (cur[0] < worst[0] ? cur : worst))
      : ([0, "—"] as [number, string]);

  const sem = await computeExactGpaSummary(classes, []);

  res.json({
    semester_gpa: sem.weighted,
    q1_avg: q1Avg,
    q2_avg: q2Avg,
    avg_delta: Math.round((q2Avg - q1Avg) * 10) / 10,
    most_improved: { name: mostImproved[1], delta: mostImproved[0] },
    biggest_drop: { name: biggestDrop[1], delta: biggestDrop[0] },
    classes: classCards,
  });
});

gradesRouter.get("/records", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const uid = user.id;

  const classes = store.classes
    .filter((c) => c.user_id === uid)
    .sort(periodSortCompare);
  const interim = store.interimProgress
    .filter((i) => i.user_id === uid)
    .sort((a, b) => {
      const d = b.report_date.localeCompare(a.report_date);
      return d !== 0 ? d : a.period.localeCompare(b.period);
    });
  const transcript = store.transcriptCourses
    .filter((t) => t.user_id === uid)
    .sort((a, b) => {
      const yr = b.school_year.localeCompare(a.school_year);
      return yr !== 0 ? yr : a.name.localeCompare(b.name);
    });
  const attendance = store.attendanceEvents
    .filter((a) => a.user_id === uid)
    .sort((a, b) => b.event_date.localeCompare(a.event_date));

  const teacherMap = new Map<
    string,
    { name: string; email: string; courses: string[] }
  >();
  for (const c of classes) {
    const tname = (c.teacher_name || "").trim();
    if (!tname) continue;
    const entry = teacherMap.get(tname) ?? {
      name: tname,
      email: c.teacher_email || "",
      courses: [],
    };
    entry.courses.push(
      `${c.name} · Period ${c.period} · ${c.day_type} Day · Room ${c.room}`
    );
    teacherMap.set(tname, entry);
  }

  const today = new Date();
  const syYear = today.getMonth() >= 7 ? today.getFullYear() : today.getFullYear() - 1;
  const schoolYearStart = new Date(syYear, 7, 12);
  const semStart =
    today.getMonth() <= 5 ? new Date(today.getFullYear(), 0, 6) : schoolYearStart;

  const fisdClosedSet = new Set<string>([
    `${syYear}-09-07`,
    `${syYear}-09-08`,
    `${syYear}-10-09`,
    `${syYear}-10-12`,
    `${syYear}-10-13`,
    `${syYear}-11-23`,
    `${syYear}-11-24`,
    `${syYear}-11-25`,
    `${syYear}-11-26`,
    `${syYear}-11-27`,
  ]);
  for (let d = 21; d <= 31; d++) {
    fisdClosedSet.add(`${syYear}-12-${String(d).padStart(2, "0")}`);
  }

  let schoolDaysElapsed = 0;
  const cur = new Date(schoolYearStart);
  while (cur <= today) {
    const dow = cur.getDay();
    const iso = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, "0")}-${String(cur.getDate()).padStart(2, "0")}`;
    if (dow >= 1 && dow <= 5 && !fisdClosedSet.has(iso)) {
      schoolDaysElapsed++;
    }
    cur.setDate(cur.getDate() + 1);
  }
  schoolDaysElapsed = Math.max(1, schoolDaysElapsed);

  const excusedDates = new Set<string>();
  const unexcusedDates = new Set<string>();
  const semAbsenceDates = new Set<string>();
  let tardies = 0;
  let earlyDismissals = 0;
  let schoolActivities = 0;

  for (const a of attendance) {
    const cat = (a.category || "").trim().toLowerCase();
    const ed = (a.event_date || "").trim();
    const parsedD = parseShortDate(ed);
    if (
      cat.includes("activity") ||
      cat.includes("field") ||
      cat.includes("school") ||
      cat.includes("present")
    ) {
      schoolActivities++;
    } else if (cat.includes("tardy") || cat.includes("late") || cat.includes("bus")) {
      tardies++;
    } else if (
      cat.includes("early") ||
      cat.includes("leaving") ||
      cat.includes("dismiss")
    ) {
      earlyDismissals++;
    } else if (
      cat.includes("unexcused") ||
      cat.includes("unresolved") ||
      cat.includes("truant")
    ) {
      unexcusedDates.add(ed);
      if (!parsedD || parsedD >= semStart) semAbsenceDates.add(ed);
    } else if (cat.includes("excused")) {
      excusedDates.add(ed);
      if (!parsedD || parsedD >= semStart) semAbsenceDates.add(ed);
    } else {
      unexcusedDates.add(ed);
      if (!parsedD || parsedD >= semStart) semAbsenceDates.add(ed);
    }
  }

  const allAbsenceDates = new Set([...excusedDates, ...unexcusedDates]);
  const absencesCount = allAbsenceDates.size;
  const semAbsences = semAbsenceDates.size;
  const presentDays = Math.max(0, schoolDaysElapsed - absencesCount);
  const attendanceRate =
    Math.round((presentDays / schoolDaysElapsed) * 1000) / 10;
  const texasMaxAbsencesSem = 8;

  res.json({
    a_day: classes.filter((c) =>
      ["A", "AB"].includes((c.day_type || "A").trim().toUpperCase())
    ),
    b_day: classes.filter((c) =>
      ["B", "AB"].includes((c.day_type || "").trim().toUpperCase())
    ),
    teachers: [...teacherMap.values()],
    interim,
    transcript,
    attendance,
    school_closed_dates: [...fisdClosedSet].sort(),
    attendance_summary: {
      school_days_elapsed: schoolDaysElapsed,
      present_days: presentDays,
      absences: absencesCount,
      excused_absences: excusedDates.size,
      unexcused_absences: unexcusedDates.size,
      sem_absences: semAbsences,
      tardies,
      early_dismissals: earlyDismissals,
      school_activities: schoolActivities,
      attendance_rate: attendanceRate,
      texas_max_absences_sem: texasMaxAbsencesSem,
      texas_on_track: semAbsences <= texasMaxAbsencesSem,
      is_demo: Boolean(user.is_demo),
      last_synced_at: user.last_synced_at || "",
    },
  });
});

gradesRouter.post("/records/attendance", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const body = req.body || {};
  const ed = String(body.event_date || "").trim();
  const parsed = parseShortDate(ed);
  if (!parsed || !/^\d{4}-\d{2}-\d{2}$/.test(ed)) {
    res.status(400).json({ detail: "Date must be YYYY-MM-DD." });
    return;
  }
  const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const cat = String(body.category || "Absence").trim() || "Absence";
  const periods = String(body.periods || "all").trim() || "all";
  const color =
    cat === "Absence" ? "red" : cat === "School Activity" ? "indigo" : "amber";
  const cleanDet =
    String(body.details || "").trim() ||
    `${cat} (${periods === "all" ? "All Periods" : `Period ${periods}`})`;
  const fullDet = `${cleanDet} [periods:${periods},color:${color},source:manual]`;

  const id = nextId("attendance_events");
  store.attendanceEvents.push({
    id,
    user_id: user.id,
    event_date: ed,
    day_label: dayNames[parsed.getDay()],
    details: fullDet,
    category: cat,
  });
  res.json({ id });
});

gradesRouter.delete("/records/attendance/:eventId", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const eid = Number(req.params.eventId);
  store.attendanceEvents = store.attendanceEvents.filter(
    (e) => !(e.id === eid && e.user_id === user.id)
  );
  res.json({ ok: true });
});
