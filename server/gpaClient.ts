import { GPA_API_URL } from "./config.js";
import type { ClassRecord, TranscriptRecord } from "./store.js";

const TIER_TO_LEVEL: Record<string, string> = {
  AP: "ap",
  Adv: "honors",
  Reg: "regular",
};

// Exact BigInt rational arithmetic (zero float drift)
interface Rational {
  num: bigint;
  den: bigint;
}

function gcdBig(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

function rat(num: bigint, den = 1n): Rational {
  if (den < 0n) {
    num = -num;
    den = -den;
  }
  const g = gcdBig(num, den);
  return { num: num / g, den: den / g };
}

function ratFromNumber(val: number | string): Rational {
  const s = String(val).trim();
  const neg = s.startsWith("-");
  const clean = neg ? s.slice(1) : s;
  const parts = clean.split(".");
  if (parts.length === 1) {
    const n = BigInt(parts[0] || "0");
    return rat(neg ? -n : n, 1n);
  }
  const decimals = parts[1].length;
  const den = 10n ** BigInt(decimals);
  const num = BigInt((parts[0] || "0") + parts[1]);
  return rat(neg ? -num : num, den);
}

function ratAdd(a: Rational, b: Rational): Rational {
  return rat(a.num * b.den + b.num * a.den, a.den * b.den);
}

function ratSub(a: Rational, b: Rational): Rational {
  return rat(a.num * b.den - b.num * a.den, a.den * b.den);
}

function ratMul(a: Rational, b: Rational): Rational {
  return rat(a.num * b.num, a.den * b.den);
}

function ratDiv(a: Rational, b: Rational): Rational {
  return rat(a.num * b.den, a.den * b.num);
}

export function roundHalfUpInt(val: number | string | Rational): number {
  const r =
    typeof val === "object" && "num" in val ? val : ratFromNumber(val);
  if (r.num >= 0n) {
    return Number((r.num * 2n + r.den) / (2n * r.den));
  }
  return -Number(((-r.num) * 2n + r.den) / (2n * r.den));
}

function roundHalfUpStr(r: Rational, places: number): string {
  const neg = r.num < 0n;
  const absNum = neg ? -r.num : r.num;
  const factor = 10n ** BigInt(places);
  const scaled = (absNum * factor * 2n + r.den) / (2n * r.den);
  const str = scaled.toString().padStart(places + 1, "0");
  if (places === 0) {
    return (neg && scaled !== 0n ? "-" : "") + str;
  }
  const intPart = str.slice(0, str.length - places);
  const fracPart = str.slice(str.length - places);
  return `${neg && scaled !== 0n ? "-" : ""}${intPart}.${fracPart}`;
}

const LEVEL_MAX_WEIGHTED: Record<string, Rational> = {
  ap: rat(6n, 1n),
  ib: rat(6n, 1n),
  honors: rat(11n, 2n),
  dual_enrollment: rat(11n, 2n),
  regular: rat(5n, 1n),
};

export function clampGrade(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  const num = Number(val);
  if (Number.isNaN(num)) return null;
  const clamped = Math.min(100, Math.max(0, num));
  return Math.round(clamped * 10000) / 10000;
}

export function computeCourseSemesterAverages(course: {
  q1?: number | null;
  q2?: number | null;
  q3?: number | null;
  q4?: number | null;
  percent?: number | null;
}) {
  const q1 = clampGrade(course.q1);
  const q2 = clampGrade(course.q2);
  const q3 = clampGrade(course.q3);
  const q4 = clampGrade(course.q4);

  let s1Avg: number | null = null;
  if (q1 !== null && q2 !== null) {
    s1Avg = roundHalfUpInt(
      rat(BigInt(roundHalfUpInt(q1) + roundHalfUpInt(q2)), 2n)
    );
  } else if (q1 !== null) {
    s1Avg = roundHalfUpInt(q1);
  } else if (q2 !== null) {
    s1Avg = roundHalfUpInt(q2);
  }

  let s2Avg: number | null = null;
  if (q3 !== null && q4 !== null) {
    s2Avg = roundHalfUpInt(
      rat(BigInt(roundHalfUpInt(q3) + roundHalfUpInt(q4)), 2n)
    );
  } else if (q3 !== null) {
    s2Avg = roundHalfUpInt(q3);
  } else if (q4 !== null) {
    s2Avg = roundHalfUpInt(q4);
  }

  let semAvg: number | null = null;
  let display = "—";
  if (s1Avg !== null && s2Avg !== null) {
    semAvg = roundHalfUpInt(rat(BigInt(s1Avg + s2Avg), 2n));
    display = `${s1Avg} / ${s2Avg}`;
  } else if (s1Avg !== null) {
    semAvg = s1Avg;
    display = String(s1Avg);
  } else if (s2Avg !== null) {
    semAvg = s2Avg;
    display = String(s2Avg);
  } else {
    const pct = clampGrade(course.percent);
    semAvg = pct !== null ? roundHalfUpInt(pct) : null;
    display = semAvg !== null ? String(semAvg) : "—";
  }

  return {
    s1_avg: s1Avg,
    s2_avg: s2Avg,
    sem_avg: semAvg,
    sem_avg_display: display,
  };
}

export function computeTranscriptFinal(row: {
  sem1?: number | null;
  sem2?: number | null;
  final_grade?: number | null;
}): number | null {
  const s1 = clampGrade(row.sem1);
  const s2 = clampGrade(row.sem2);
  const fin = clampGrade(row.final_grade);
  if (s1 !== null && s2 !== null) {
    return roundHalfUpInt(
      rat(BigInt(roundHalfUpInt(s1) + roundHalfUpInt(s2)), 2n)
    );
  }
  if (s1 !== null) return roundHalfUpInt(s1);
  if (s2 !== null) return roundHalfUpInt(s2);
  if (fin !== null) return roundHalfUpInt(fin);
  return null;
}

interface CoursePayload {
  id: string;
  courseCode: string;
  name: string;
  term: string;
  credits: number;
  level: string;
  grade?: number;
  q1Grade?: number;
  q2Grade?: number;
}

export function buildSemesterCoursesPayload(
  classes: ClassRecord[],
  transcript: TranscriptRecord[],
  countEa = false
): CoursePayload[] {
  const courses: CoursePayload[] = [];

  classes.forEach((c, idx) => {
    if (!c.is_included) return;
    const level = TIER_TO_LEVEL[(c.tier || "").trim()];
    if (!level) return;
    const name = (c.name || "Course").trim();
    if (name.toLowerCase().includes("advisory")) return;

    const baseCode = (c.course_code || `CLS-${c.id ?? idx}`).trim();
    const totalCr = Number(c.credits || 1.0);
    if (totalCr <= 0) return;

    const q1 = clampGrade(c.q1);
    const q2 = clampGrade(c.q2);
    const q3 = clampGrade(c.q3);
    const q4 = clampGrade(c.q4);

    const hasS1 = q1 !== null || q2 !== null;
    const hasS2 = q3 !== null || q4 !== null;

    if (hasS1 || hasS2) {
      const semCr = totalCr > 0.5 ? 0.5 : totalCr;
      if (hasS1) {
        const entry: CoursePayload = {
          id: `class_${c.id ?? idx}_s1`,
          courseCode: `${baseCode}-S1`,
          name: `${name} (S1)`,
          term: "Current S1",
          credits: semCr,
          level,
        };
        if (q1 !== null) entry.q1Grade = q1;
        if (q2 !== null) entry.q2Grade = q2;
        courses.push(entry);
      }
      if (hasS2) {
        const entry: CoursePayload = {
          id: `class_${c.id ?? idx}_s2`,
          courseCode: `${baseCode}-S2`,
          name: `${name} (S2)`,
          term: "Current S2",
          credits: semCr,
          level,
        };
        if (q3 !== null) entry.q1Grade = q3;
        if (q4 !== null) entry.q2Grade = q4;
        courses.push(entry);
      }
    } else {
      const pct = clampGrade(c.percent);
      if (pct !== null) {
        courses.push({
          id: `class_${c.id ?? idx}`,
          courseCode: `${baseCode}-CUR`,
          name,
          term: "Current S1",
          credits: totalCr,
          grade: pct,
          level,
        });
      }
    }
  });

  transcript.forEach((t, idx) => {
    if (!t.is_included) return;
    if (t.is_ea && !countEa) return;
    const level = TIER_TO_LEVEL[(t.tier || "").trim()];
    if (!level) return;
    const cr = Number(t.credits || 1.0);
    if (cr <= 0) return;

    const name = (t.name || "Transcript Course").trim();
    const yearLabel = (t.school_year || "Transcript").trim();
    const baseCode = (t.course_code || `TR-${t.id ?? idx}`).trim();
    const s1 = clampGrade(t.sem1);
    const s2 = clampGrade(t.sem2);
    const fin = clampGrade(t.final_grade);

    if (s1 !== null && s2 !== null) {
      const semCr = cr > 0.5 ? Math.round((cr / 2) * 10000) / 10000 : cr;
      courses.push({
        id: `tr_${t.id ?? idx}_s1`,
        courseCode: `${baseCode}-${yearLabel}-S1`,
        name: `${name} (S1)`,
        term: `${yearLabel} S1`,
        credits: semCr,
        grade: s1,
        level,
      });
      courses.push({
        id: `tr_${t.id ?? idx}_s2`,
        courseCode: `${baseCode}-${yearLabel}-S2`,
        name: `${name} (S2)`,
        term: `${yearLabel} S2`,
        credits: semCr,
        grade: s2,
        level,
      });
    } else if (s1 !== null || s2 !== null) {
      const semCr = cr > 0.5 ? 0.5 : cr;
      const val = s1 !== null ? s1 : s2!;
      const semTag = s1 !== null ? "S1" : "S2";
      courses.push({
        id: `tr_${t.id ?? idx}_${semTag.toLowerCase()}`,
        courseCode: `${baseCode}-${yearLabel}-${semTag}`,
        name: `${name} (${semTag})`,
        term: `${yearLabel} ${semTag}`,
        credits: semCr,
        grade: val,
        level,
      });
    } else if (fin !== null) {
      courses.push({
        id: `tr_${t.id ?? idx}`,
        courseCode: `${baseCode}-${yearLabel}`,
        name,
        term: yearLabel,
        credits: cr,
        grade: fin,
        level,
      });
    }
  });

  return courses;
}

export function buildQuarterCoursesPayload(
  classes: ClassRecord[],
  quarter: string
): CoursePayload[] {
  const q = ["q1", "q2", "q3", "q4"].includes(quarter.toLowerCase())
    ? (quarter.toLowerCase() as "q1" | "q2" | "q3" | "q4")
    : "q2";
  const courses: CoursePayload[] = [];
  classes.forEach((c, idx) => {
    if (!c.is_included) return;
    const level = TIER_TO_LEVEL[(c.tier || "").trim()];
    if (!level) return;
    const name = (c.name || "Course").trim();
    if (name.toLowerCase().includes("advisory")) return;
    const val = clampGrade(c[q]);
    const cr = Number(c.credits || 1.0);
    if (val === null || cr <= 0) return;
    const baseCode = (c.course_code || `CLS-${c.id ?? idx}`).trim();
    courses.push({
      id: `class_${c.id ?? idx}_${q}`,
      courseCode: `${baseCode}-${q.toUpperCase()}`,
      name,
      term: q.toUpperCase(),
      credits: cr,
      grade: val,
      level,
    });
  });
  return courses;
}

export interface GpaCalculationResult {
  weighted: number;
  unweighted: number;
  credits: number;
  weighted_5dp: string;
  unweighted_3dp: string;
  exact_weighted_fraction?: string;
  exact_unweighted_fraction?: string;
  weighted_quality_points?: string;
  unweighted_quality_points?: string;
  frisco_summary: Record<string, unknown> | null;
  terms: unknown[];
  audit: unknown[];
  engine: string;
}

function localExactRationalCalculate(
  courses: CoursePayload[]
): GpaCalculationResult {
  let wQp = rat(0n);
  let uwQp = rat(0n);
  let totalCr = rat(0n);
  const audit: Record<string, unknown>[] = [];

  courses.forEach((c, idx) => {
    const cr = ratFromNumber(c.credits);
    const level = c.level || "regular";
    const tierMax = LEVEL_MAX_WEIGHTED[level] ?? rat(5n);

    let whole: number;
    let inputLabel: string;
    let qInfo: Record<string, string | null> | null = null;

    if (c.grade !== undefined && c.grade !== null) {
      whole = roundHalfUpInt(c.grade);
      inputLabel = String(c.grade);
    } else if (c.q1Grade !== undefined && c.q2Grade !== undefined) {
      const q1W = roundHalfUpInt(c.q1Grade);
      const q2W = roundHalfUpInt(c.q2Grade);
      whole = roundHalfUpInt(rat(BigInt(q1W + q2W), 2n));
      inputLabel = String(whole);
      qInfo = {
        q1: String(q1W),
        q2: String(q2W),
        derivedSemester: String(whole),
      };
    } else if (c.q1Grade !== undefined || c.q2Grade !== undefined) {
      const only = roundHalfUpInt(
        c.q1Grade !== undefined ? c.q1Grade : c.q2Grade!
      );
      whole = only;
      inputLabel = String(whole);
      qInfo = {
        q1: c.q1Grade !== undefined ? String(only) : null,
        q2: c.q2Grade !== undefined ? String(only) : null,
        derivedSemester: String(whole),
      };
    } else {
      return;
    }

    const uwPts =
      whole >= 90
        ? rat(4n)
        : whole >= 80
          ? rat(3n)
          : whole >= 70
            ? rat(2n)
            : rat(0n);
    const wPts =
      whole < 70
        ? rat(0n)
        : ratSub(tierMax, rat(BigInt(100 - whole), 10n));

    wQp = ratAdd(wQp, ratMul(wPts, cr));
    uwQp = ratAdd(uwQp, ratMul(uwPts, cr));
    totalCr = ratAdd(totalCr, cr);

    const letter =
      whole >= 90 ? "A" : whole >= 80 ? "B" : whole >= 70 ? "C" : "F";
    audit.push({
      index: idx,
      id: c.id || `course_${idx + 1}`,
      courseCode: c.courseCode,
      name: c.name || "Course",
      term: c.term || "Current",
      inputGrade: inputLabel,
      quarterGrades: qInfo,
      resolvedLetter: `${whole} (${letter})`,
      level,
      credits: roundHalfUpStr(cr, 2),
      status: "included",
      statusReason: "Counted in GPA (exact rational engine)",
      unweightedPoints: roundHalfUpStr(uwPts, 1),
      weightedPoints: roundHalfUpStr(wPts, 1),
    });
  });

  if (totalCr.num === 0n) {
    return {
      weighted: 0,
      unweighted: 0,
      credits: 0,
      weighted_5dp: "0.00000",
      unweighted_3dp: "0.000",
      frisco_summary: null,
      terms: [],
      audit: [],
      engine: "local-exact-rational",
    };
  }

  const wRatio = ratDiv(wQp, totalCr);
  const uwRatio = ratDiv(uwQp, totalCr);
  const w5dp = roundHalfUpStr(wRatio, 5);
  const uw3dp = roundHalfUpStr(uwRatio, 3);
  const w4dp = Number(roundHalfUpStr(wRatio, 4));
  const uw4dp = Number(roundHalfUpStr(uwRatio, 4));
  const cr2dp = Number(roundHalfUpStr(totalCr, 2));

  const weightedMet = w4dp >= 4.5;
  const friscoSummary: Record<string, unknown> = {
    weightedGpa5dp: w5dp,
    unweightedGpa3dp: uw3dp,
    academicLettering: {
      minSemestersRequired: 5,
      minWeightedGpaRequired: "4.50",
      weightedGpaMet: weightedMet,
      semestersCompleted: 1,
      eligible: false,
      statusText: weightedMet
        ? "GPA met (≥ 4.50)"
        : "Need ≥ 4.50 GPA",
    },
  };

  return {
    weighted: w4dp,
    unweighted: uw4dp,
    credits: cr2dp,
    weighted_5dp: w5dp,
    unweighted_3dp: uw3dp,
    frisco_summary: friscoSummary,
    terms: [],
    audit,
    engine: "local-exact-rational",
  };
}

export async function calculateGpaExact(
  courses: CoursePayload[],
  calculationMode: "semester" | "quarter" = "semester",
  precision = 5
): Promise<GpaCalculationResult> {
  if (courses.length === 0) {
    return {
      weighted: 0,
      unweighted: 0,
      credits: 0,
      weighted_5dp: "0.00000",
      unweighted_3dp: "0.000",
      frisco_summary: null,
      terms: [],
      audit: [],
      engine: GPA_API_URL ? "gradepoint-api" : "local-exact-rational",
    };
  }

  if (GPA_API_URL) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const resp = await fetch(`${GPA_API_URL}/api/v1/gpa/calculate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scale: "frisco_isd_2026",
          calculationMode,
          rounding: "half_up",
          precision,
          repeatPolicy: "first_passing",
          courses,
        }),
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (resp.ok) {
        const data = (await resp.json()) as Record<string, any>;
        const cum = data?.summary?.cumulative ?? {};
        const wMetric = cum.weighted ?? {};
        const uwMetric = cum.unweighted ?? {};
        const crInfo = data?.summary?.credits ?? {};
        const fs = data?.friscoSummary ?? null;

        const wStr = wMetric.formatted;
        const uwStr = uwMetric.formatted;
        const crStr = crInfo.gpa ?? wMetric.gpaCredits ?? "0";

        const wVal =
          wStr !== undefined && wStr !== null
            ? Math.round(Number(wStr) * 10000) / 10000
            : 0;
        const uwVal =
          uwStr !== undefined && uwStr !== null
            ? Math.round(Number(uwStr) * 10000) / 10000
            : 0;
        const crVal = Math.round(Number(crStr) * 100) / 100;

        return {
          weighted: wVal,
          unweighted: uwVal,
          credits: crVal,
          weighted_5dp:
            fs?.weightedGpa5dp ??
            (wStr !== undefined ? Number(wStr).toFixed(5) : "0.00000"),
          unweighted_3dp:
            fs?.unweightedGpa3dp ??
            (uwStr !== undefined ? Number(uwStr).toFixed(3) : "0.000"),
          exact_weighted_fraction: wMetric.exactFraction,
          exact_unweighted_fraction: uwMetric.exactFraction,
          weighted_quality_points: wMetric.qualityPoints,
          unweighted_quality_points: uwMetric.qualityPoints,
          frisco_summary: fs,
          terms: data.terms ?? [],
          audit: data.audit ?? [],
          engine: "gradepoint-api",
        };
      }
    } catch {
      // Fall through to exact rational calculation
    }
  }

  return localExactRationalCalculate(courses);
}

export async function computeExactGpaSummary(
  classes: ClassRecord[],
  transcript: TranscriptRecord[],
  countEa = false
): Promise<GpaCalculationResult> {
  const courses = buildSemesterCoursesPayload(classes, transcript, countEa);
  return calculateGpaExact(courses, "semester", 5);
}

export async function computeExactQuarterGpa(
  classes: ClassRecord[],
  quarter = "q2"
): Promise<GpaCalculationResult> {
  const courses = buildQuarterCoursesPayload(classes, quarter);
  return calculateGpaExact(courses, "quarter", 5);
}

export async function solveTargetGpaExact(opts: {
  currentGpa: number | string;
  currentGpaCredits: number | string;
  targetGpa: number | string;
  plannedCredits: number | string;
  scaleMax?: number | string;
  expectedFutureGpa?: number | string | null;
  precision?: number;
}): Promise<Record<string, unknown>> {
  const scaleMax = opts.scaleMax ?? 6.0;
  const precision = opts.precision ?? 5;
  const payload: Record<string, unknown> = {
    currentGpa: String(opts.currentGpa),
    currentGpaCredits: String(opts.currentGpaCredits),
    targetGpa: String(opts.targetGpa),
    plannedCredits: String(opts.plannedCredits),
    scaleMax: String(scaleMax),
    rounding: "half_up",
    precision,
  };
  if (
    opts.expectedFutureGpa !== null &&
    opts.expectedFutureGpa !== undefined &&
    String(opts.expectedFutureGpa).trim() !== ""
  ) {
    payload.expectedFutureGpa = String(opts.expectedFutureGpa);
  }

  if (GPA_API_URL) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const resp = await fetch(`${GPA_API_URL}/api/v1/gpa/target`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (resp.status === 200) {
        const out = (await resp.json()) as Record<string, unknown>;
        out.engine = "gradepoint-api";
        return out;
      }
    } catch {
      // Fallback below
    }
  }

  const curG = ratFromNumber(opts.currentGpa);
  const curC = ratFromNumber(opts.currentGpaCredits);
  const tgtG = ratFromNumber(opts.targetGpa);
  const planC = ratFromNumber(opts.plannedCredits);
  const sMax = ratFromNumber(scaleMax);

  if (planC.num <= 0n) {
    return {
      ok: false,
      error: "Planned credits must be greater than 0.",
      issues: [],
      engine: "local-exact-rational",
    };
  }

  const totalC = ratAdd(curC, planC);
  const reqQp = ratSub(ratMul(tgtG, totalC), ratMul(curG, curC));
  const reqG = ratDiv(reqQp, planC);
  const maxPos = ratDiv(
    ratAdd(ratMul(curG, curC), ratMul(sMax, planC)),
    totalC
  );
  const achievable = reqG.num * sMax.den <= sMax.num * reqG.den;
  const already = reqG.num <= 0n;
  const planNum = Number(opts.plannedCredits);

  const verdict = already
    ? "Target is already mathematically locked in."
    : achievable
      ? `Achievable — average ${roundHalfUpStr(reqG, 4)} over your next ${planNum} credits.`
      : `Not achievable within ${planNum} credits (max possible is ${roundHalfUpStr(maxPos, 4)}).`;

  return {
    ok: true,
    engine: "local-exact-rational",
    result: {
      requiredGpa: roundHalfUpStr(reqG, precision),
      achievable,
      alreadyAchieved: already,
      verdict,
      totalCreditsAfterPlan: roundHalfUpStr(totalC, 2),
      maxPossibleGpaWithPlan: roundHalfUpStr(maxPos, precision),
      minCreditsNeededAtExpectedGpa: null,
    },
    scenarios: [],
  };
}
