import fs from "node:fs";
import path from "node:path";

export interface FisdCatalogCourse {
  course_code: string;
  base_code?: string;
  name: string;
  short_description?: string;
  department?: string;
  subject_area?: string;
  pathway?: string;
  prerequisites?: string;
  tier?: "AP" | "Adv" | "Reg" | string;
  credits?: number;
  grades?: number[];
  years?: string[];
  [key: string]: unknown;
}

interface CatalogIndex {
  courses: FisdCatalogCourse[];
  by_code: Map<string, FisdCatalogCourse>;
  by_base: Map<string, FisdCatalogCourse[]>;
  by_name: Map<string, FisdCatalogCourse[]>;
  meta: {
    source?: string;
    catalog_page?: string;
    years: string[];
    total_courses: number;
  };
}

let cachedIndex: CatalogIndex | null = null;

function normCode(raw?: string | null): string {
  if (!raw) return "";
  const head = String(raw).split("-")[0].trim().toUpperCase();
  let c = head.replace(/[^A-Z0-9]/g, "");
  c = c.replace(/(?:HY|YM|SM|SY|Y12|Y22)$/, "");
  if (c.length > 8 && ["Y", "S", "A", "B"].includes(c[c.length - 1])) {
    c = c.slice(0, -1);
  }
  return c;
}

function normName(raw?: string | null): string {
  let s = String(raw || "").toUpperCase();
  s = s.replace(/\bS[12]\b/g, " ");
  s = s.replace(/@VL\b|@CTEC\b|@CC\b|@CE\b/g, " ");
  s = s.replace(/\bII\b/g, "2");
  s = s.replace(/\bIII\b/g, "3");
  s = s.replace(/\bIV\b/g, "4");
  s = s.replace(/\bI\b/g, "1");
  s = s.replace(/\bADV\b/g, "ADVANCED");
  s = s.replace(/\bALG\b/g, "ALGEBRA");
  s = s.replace(/\bGEOM\b/g, "GEOMETRY");
  s = s.replace(/\bPRIN\b/g, "PRINCIPLES");
  s = s.replace(/[^A-Z0-9]+/g, " ").trim();
  return s;
}

function resolveCatalogPath(): string | null {
  const candidates = [
    path.resolve(process.cwd(), "data/fisd_catalog.json"),
    path.resolve(process.cwd(), "backend/data/fisd_catalog.json"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function loadCatalogIndex(): CatalogIndex {
  if (cachedIndex) return cachedIndex;

  const catalogPath = resolveCatalogPath();
  if (!catalogPath) {
    cachedIndex = {
      courses: [],
      by_code: new Map(),
      by_base: new Map(),
      by_name: new Map(),
      meta: { years: [], total_courses: 0 },
    };
    return cachedIndex;
  }

  const raw = JSON.parse(fs.readFileSync(catalogPath, "utf-8")) as {
    source?: string;
    catalog_page?: string;
    years?: string[];
    courses?: FisdCatalogCourse[];
  };

  const courses = raw.courses ?? [];
  const by_code = new Map<string, FisdCatalogCourse>();
  const by_base = new Map<string, FisdCatalogCourse[]>();
  const by_name = new Map<string, FisdCatalogCourse[]>();

  for (const c of courses) {
    const codeU = String(c.course_code || "")
      .trim()
      .toUpperCase();
    if (codeU) by_code.set(codeU, c);

    const bc = String(c.base_code || normCode(codeU));
    if (bc) {
      const list = by_base.get(bc) ?? [];
      list.push(c);
      by_base.set(bc, list);
    }

    const nn = normName(c.name);
    if (nn) {
      const list = by_name.get(nn) ?? [];
      list.push(c);
      by_name.set(nn, list);
    }

    const sd = normName(c.short_description);
    if (sd && sd !== nn) {
      const list = by_name.get(sd) ?? [];
      list.push(c);
      by_name.set(sd, list);
    }
  }

  cachedIndex = {
    courses,
    by_code,
    by_base,
    by_name,
    meta: {
      source: raw.source,
      catalog_page: raw.catalog_page,
      years: raw.years ?? [],
      total_courses: courses.length,
    },
  };
  return cachedIndex;
}

function pickBestCandidate(
  candidates: FisdCatalogCourse[],
  gradeInt: number | null
): FisdCatalogCourse {
  if (candidates.length === 1) return candidates[0];
  if (gradeInt !== null) {
    const gradeMatches = candidates.filter((c) =>
      (c.grades ?? []).includes(gradeInt)
    );
    if (gradeMatches.length > 0) {
      const nonVl = gradeMatches.filter(
        (c) => !String(c.name || "").toUpperCase().includes("@VL")
      );
      return nonVl[0] ?? gradeMatches[0];
    }
  }
  const nonVl = candidates.filter(
    (c) => !String(c.name || "").toUpperCase().includes("@VL")
  );
  return nonVl[0] ?? candidates[0];
}

export function lookupCourse(
  courseName = "",
  courseCode = "",
  gradeLevel: string | number = ""
): FisdCatalogCourse | null {
  const idx = loadCatalogIndex();
  if (idx.courses.length === 0) return null;

  const glStr = String(gradeLevel || "")
    .trim()
    .replace(/^0+/, "");
  const gradeInt = /^\d+$/.test(glStr) ? Number(glStr) : null;

  const rawCode = String(courseCode || "")
    .split("-")[0]
    .trim()
    .toUpperCase();
  if (rawCode && idx.by_code.has(rawCode)) {
    return idx.by_code.get(rawCode)!;
  }

  const nn = normName(courseName);
  if (gradeInt === 7 || gradeInt === 8) {
    if (rawCode === "03100500" || nn === "ALGEBRA 1") {
      return idx.by_code.get("MTH11100HY") ?? null;
    }
    if (rawCode === "03100700" || nn === "GEOMETRY") {
      return idx.by_code.get("MTH23200HY") ?? null;
    }
  }

  const bc = normCode(courseCode);
  if (bc && idx.by_base.has(bc)) {
    return pickBestCandidate(idx.by_base.get(bc)!, gradeInt);
  }

  if (nn && idx.by_name.has(nn)) {
    return pickBestCandidate(idx.by_name.get(nn)!, gradeInt);
  }

  return null;
}

export function classifyTierFromCatalog(
  courseName = "",
  courseCode = "",
  gradeLevel: string | number = ""
): "AP" | "Adv" | "Reg" | null {
  const hit = lookupCourse(courseName, courseCode, gradeLevel);
  if (hit && (hit.tier === "AP" || hit.tier === "Adv" || hit.tier === "Reg")) {
    return hit.tier;
  }
  return null;
}

export function searchCatalog(opts: {
  q?: string;
  subject_area?: string;
  grade_level?: number | null;
  tier?: string;
  year?: string;
  high_school_only?: boolean;
  limit?: number;
}) {
  const idx = loadCatalogIndex();
  const q = (opts.q || "").trim().toLowerCase();
  const queryTerms = q ? q.split(/\s+/).filter(Boolean) : [];
  const subjLow = (opts.subject_area || "").trim().toLowerCase();
  const tierNorm = (opts.tier || "").trim();
  const yearNorm = (opts.year || "").trim();
  const highSchoolOnly = opts.high_school_only ?? true;
  const limit = Math.max(1, Math.min(100, Number(opts.limit ?? 30)));

  const results: Array<[number, FisdCatalogCourse]> = [];

  for (const c of idx.courses) {
    const grades = c.grades ?? [];
    if (highSchoolOnly && grades.length > 0 && !grades.some((g) => g >= 9)) {
      continue;
    }
    if (
      opts.grade_level !== undefined &&
      opts.grade_level !== null &&
      grades.length > 0 &&
      !grades.includes(opts.grade_level)
    ) {
      continue;
    }
    if (
      subjLow &&
      String(c.subject_area || "").toLowerCase() !== subjLow
    ) {
      continue;
    }
    if (tierNorm && String(c.tier || "") !== tierNorm) {
      continue;
    }
    if (yearNorm && !(c.years ?? []).includes(yearNorm)) {
      continue;
    }

    const nameLow = String(c.name || "").toLowerCase();
    if (
      nameLow.includes("@vl") &&
      !["@vl", "virtual", "online"].some((k) => q.includes(k))
    ) {
      continue;
    }

    let score = 0;
    if (queryTerms.length > 0) {
      const haystack = [
        nameLow,
        String(c.course_code || "").toLowerCase(),
        String(c.department || "").toLowerCase(),
        String(c.pathway || "").toLowerCase(),
        String(c.prerequisites || "").toLowerCase(),
      ].join(" ");
      if (!queryTerms.every((t) => haystack.includes(t))) {
        continue;
      }
      if (queryTerms.every((t) => nameLow.includes(t))) {
        score += 20;
      }
      if (nameLow.startsWith(queryTerms[0])) {
        score += 10;
      }
    }
    if (c.tier === "AP") score += 3;
    else if (c.tier === "Adv") score += 2;
    results.push([score, c]);
  }

  results.sort((a, b) => {
    if (b[0] !== a[0]) return b[0] - a[0];
    return String(a[1].name || "").localeCompare(String(b[1].name || ""));
  });

  return {
    meta: idx.meta,
    total_matches: results.length,
    courses: results.slice(0, limit).map(([, c]) => c),
  };
}

export function buildCatalogPromptContext(gradeLevel = 9): string {
  const idx = loadCatalogIndex();
  if (idx.courses.length === 0) return "";

  const minG = Math.max(9, Number(gradeLevel) || 9);
  const bySubj = new Map<string, string[]>();

  for (const c of idx.courses) {
    if (c.tier !== "AP" && c.tier !== "Adv") continue;
    const name = String(c.name || "");
    const upper = name.toUpperCase();
    if (upper.includes("@VL") || upper.includes("IB ")) continue;
    const grades = c.grades ?? [];
    if (grades.length > 0 && !grades.some((g) => g >= minG && g <= 12)) {
      continue;
    }
    const subj = String(c.subject_area || "Electives");
    const tierLbl = c.tier === "AP" ? "6.0 AP" : "5.5 Adv";
    const entry = `${name} [${c.course_code}, ${tierLbl}, ${c.credits ?? 1} cr]`;
    const list = bySubj.get(subj) ?? [];
    if (list.length < 12 && !list.includes(entry)) {
      list.push(entry);
      bySubj.set(subj, list);
    }
  }

  const lines = [
    "OFFICIAL FRISCO ISD 2026-2027 & 2027-2028 COURSE CATALOG (GROUND COURSE RECOMMENDATIONS HERE):",
  ];
  for (const subj of [
    "Mathematics",
    "Science",
    "Technology",
    "Language Arts",
    "Social Studies",
    "Electives",
  ]) {
    const items = bySubj.get(subj);
    if (items && items.length > 0) {
      lines.push(`- ${subj}: ${items.join("; ")}`);
    }
  }
  return lines.join("\n");
}
