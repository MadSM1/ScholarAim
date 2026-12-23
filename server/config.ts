import dotenv from "dotenv";
import path from "node:path";
import { classifyTierFromCatalog } from "./fisdCatalog.js";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

export const APP_NAME = process.env.APP_NAME || "ScholarAim";
export const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || "").trim();
export const AP_API_URL = (
  process.env.AP_API_URL ||
  process.env.AP_QUESTION_API_URL ||
  "https://ap-question-api-2r4kismoha-uc.a.run.app"
)
  .trim()
  .replace(/\/+$/, "");
export const AP_API_KEY = (
  process.env.AP_API_KEY ||
  process.env.AP_QUESTION_API_KEY ||
  ""
).trim();
export const DIGEST_TOKEN = (process.env.DIGEST_TOKEN || "").trim();
export const SESSION_SECRET =
  process.env.SESSION_SECRET || "scholaraim-dev-secret";
export const DEFAULT_HAC_URL =
  process.env.DEFAULT_HAC_URL || "https://hac.friscoisd.org";
export const GPA_API_URL = (
  process.env.GPA_API_URL ||
  "https://gradepoint-gpa-api-950224768853.us-central1.run.app"
)
  .trim()
  .replace(/\/+$/, "");
export const GOOGLE_DRIVE_CLIENT_ID = (
  process.env.GOOGLE_DRIVE_CLIENT_ID || ""
).trim();

export interface UserSettings {
  theme: string;
  accent: string;
  accent_secondary: string;
  custom_bg: string;
  custom_surface: string;
  custom_text: string;
  sidebar_nav: boolean;
  show_gpa_on_dashboard: boolean;
  show_recently_posted: boolean;
  show_missing_work: boolean;
  class_rank_card: string;
  reduce_blur: boolean;
  reduce_motion: boolean;
  grade_notifications: boolean;
  notify_scope: string;
  count_ea_courses: boolean;
  blur_grades: boolean;
  [key: string]: unknown;
}

export const DEFAULT_SETTINGS: UserSettings = {
  theme: "light",
  accent: "#4f46e5",
  accent_secondary: "#f59e0b",
  custom_bg: "#f8fafc",
  custom_surface: "#ffffff",
  custom_text: "#0f172a",
  sidebar_nav: false,
  show_gpa_on_dashboard: false,
  show_recently_posted: true,
  show_missing_work: true,
  class_rank_card: "hide_rank",
  reduce_blur: false,
  reduce_motion: false,
  grade_notifications: false,
  notify_scope: "assessments",
  count_ea_courses: false,
  blur_grades: false,
};

export const TIER_MAX_POINTS: Record<string, number> = {
  AP: 6.0,
  Adv: 5.5,
  Reg: 5.0,
};

export function classifyCourseTier(
  courseName: string,
  courseCode = "",
  gradeLevel: string | number = ""
): "AP" | "Adv" | "Reg" {
  try {
    const catalogTier = classifyTierFromCatalog(
      courseName,
      courseCode,
      gradeLevel
    );
    if (
      catalogTier === "AP" ||
      catalogTier === "Adv" ||
      catalogTier === "Reg"
    ) {
      return catalogTier;
    }
  } catch {
    // fallback below
  }

  const text = `${courseName} ${courseCode}`.toUpperCase();
  if (
    [
      "AP ",
      " AP",
      "IB ",
      "MULTIVARIABLE CALCULUS",
      "COMPUTER SCIENCE 3",
    ].some((k) => text.includes(k))
  ) {
    return "AP";
  }
  if (
    [
      "ADV",
      "GT ",
      "PRE-AP",
      "PREAP",
      "HONORS",
      "DUAL",
      "DC ",
      "ACADEMIC DECATHLON",
      "INDEPENDENT STUDY AND MENTORSHIP",
    ].some((k) => text.includes(k))
  ) {
    return "Adv";
  }

  const gl = String(gradeLevel || "")
    .trim()
    .replace(/^0+/, "");
  if (gl === "7" || gl === "8") {
    if (
      [
        "ALG 1",
        "ALGEBRA 1",
        "ALGEBRA I",
        "03100500",
        "GEOM",
        "03100700",
      ].some((k) => text.includes(k))
    ) {
      return "Adv";
    }
  }
  return "Reg";
}

export function letterFromPercent(pct: number | null | undefined): string {
  if (pct === null || pct === undefined || Number.isNaN(pct)) {
    return "N/A";
  }
  if (pct >= 97) return "A+";
  if (pct >= 93) return "A";
  if (pct >= 90) return "A-";
  if (pct >= 87) return "B+";
  if (pct >= 83) return "B";
  if (pct >= 80) return "B-";
  if (pct >= 77) return "C+";
  if (pct >= 73) return "C";
  if (pct >= 70) return "C-";
  return "F";
}
