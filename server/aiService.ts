import { GoogleGenAI } from "@google/genai";
import { GEMINI_API_KEY } from "./config.js";
import { buildCatalogPromptContext } from "./fisdCatalog.js";

export const DEFAULT_AI_MODEL = "gemini-helium";

let aiClient: GoogleGenAI | null = null;
let cachedApiKey = "";

function getAiClient(): GoogleGenAI | null {
  const key = (process.env.GEMINI_API_KEY || GEMINI_API_KEY || "").trim();
  if (!key) return null;
  if (!aiClient || cachedApiKey !== key) {
    aiClient = new GoogleGenAI({
      apiKey: key,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });
    cachedApiKey = key;
  }
  return aiClient;
}

function resolveFreeTierModel(requested?: string): string {
  const m = (requested || "").trim().toLowerCase();
  if (m === "gemini-4-hydrogen" || m === "gemini-helium" || m === "gemini-3.5-flash-lite") {
    return m;
  }
  return DEFAULT_AI_MODEL;
}

async function runGeminiText(
  prompt: string,
  opts?: { systemInstruction?: string; model?: string; useGoogleSearch?: boolean }
): Promise<string> {
  const ai = getAiClient();
  if (!ai) {
    throw new Error("GEMINI_API_KEY is not configured.");
  }
  const model = resolveFreeTierModel(opts?.model);
  const baseParams: Record<string, any> = {
    model,
    input: prompt,
    store: false,
  };
  if (opts?.systemInstruction) {
    baseParams.system_instruction = opts.systemInstruction;
  }
  if (opts?.useGoogleSearch) {
    baseParams.tools = [{ type: "google_search" }];
  }

  try {
    const interaction = await ai.interactions.create(baseParams as any);
    return (interaction.output_text || "").trim();
  } catch (err) {
    if (baseParams.tools) {
      delete baseParams.tools;
      const interaction = await ai.interactions.create(baseParams as any);
      return (interaction.output_text || "").trim();
    }
    throw err;
  }
}

const WORLD_LANG_KEYWORDS = [
  "OTHR FL",
  "OTHER FL",
  "FOREIGN LANG",
  "WORLD LANG",
  "LOTE",
  "SPANISH",
  "FRENCH",
  "CHINESE",
  "MANDARIN",
  "GERMAN",
  "LATIN",
  "ASL",
  "SIGN LANG",
  "JAPANESE",
  "KOREAN",
  "ARABIC",
  "HINDI",
  "TAMIL",
  "TELUGU",
  "VIETNAMESE",
  "ITALIAN",
];

export function isWorldLangCourse(
  courseCode?: string | null,
  courseName?: string | null,
  subjectArea?: string | null
): [boolean, number] {
  const code = (courseCode || "").toUpperCase().trim();
  const name = (courseName || "").toUpperCase().trim();
  const subj = (subjectArea || "").toUpperCase().trim();

  const isLang =
    subj.includes("WORLD LANG") ||
    subj.includes("FOREIGN LANG") ||
    [
      "FLG", "WL", "LOTE", "0399", "0341", "0342", "0343", "0344",
      "0345", "0346", "0347", "0348", "0349", "114",
    ].some((p) => code.startsWith(p)) ||
    /\b(OTHR|OTHER)\s*FL\s*[1-6]?\b/.test(name) ||
    WORLD_LANG_KEYWORDS.some((k) => name.includes(k));

  if (!isLang) return [false, 0];

  let level = 1;
  if (name.includes("AP ") || name.includes("IB ")) {
    level = 4;
  } else {
    const m = name.match(
      /(?:FL|LANG(?:UAGE)?|SPANISH|FRENCH|CHINESE|GERMAN|LATIN|ASL|JAPANESE|LEVEL)\s*([1-6]|IV|III|II|I)\b/
    );
    if (m) {
      const roman: Record<string, number> = { I: 1, II: 2, III: 3, IV: 4 };
      level = roman[m[1]] ?? (Number(m[1]) || 1);
    } else if (code.startsWith("039960")) level = 4;
    else if (code.startsWith("039934")) level = 3;
    else if (code.startsWith("039933")) level = 2;
    else if (code.startsWith("039932")) level = 1;
  }
  return [true, level];
}

export function analyzeWorldLanguageCredits(
  courses: Array<Record<string, any>>,
  currentClasses?: Array<Record<string, any>>
) {
  const langLabels: string[] = [];
  const seenKeys = new Set<string>();
  let totalCredits = 0;
  let maxLevel = 0;

  for (const c of courses) {
    const cname = String(c.course_name || "").trim();
    const ccode = String(c.course_code || "").trim();
    const [isWl, lvl] = isWorldLangCourse(ccode, cname, c.subject_area);
    if (!isWl) continue;
    const key = (ccode.split("-")[0] || cname)
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "");
    if (key && seenKeys.has(key)) continue;
    if (key) seenKeys.add(key);
    const cr = Number(c.credits ?? 1.0);
    totalCredits += cr;
    maxLevel = Math.max(maxLevel, lvl);
    langLabels.push(`${cname} (Level ${lvl}, ${cr} cr)`);
  }

  for (const cl of currentClasses || []) {
    const cname = String(cl.name || "").trim();
    const ccode = String(cl.course_code || "").trim();
    const [isWl, lvl] = isWorldLangCourse(ccode, cname);
    if (!isWl) continue;
    const key = (ccode.split("-")[0] || cname)
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "");
    if (key && seenKeys.has(key)) continue;
    if (key) seenKeys.add(key);
    const cr = Number(cl.credits ?? 0.5);
    totalCredits += cr;
    maxLevel = Math.max(maxLevel, lvl);
    langLabels.push(`${cname} (Level ${lvl}, ${cr} cr)`);
  }

  return {
    has_lang: totalCredits > 0 || langLabels.length > 0,
    has_advanced_lang: maxLevel >= 3 || totalCredits >= 3.0,
    credits: Math.round(totalCredits * 100) / 100,
    max_level: maxLevel,
    courses: langLabels,
  };
}

export function isFalseMissingLanguageTip(tip: string): boolean {
  const t = (tip || "").toLowerCase();
  const mentionsLang = [
    "world language",
    "foreign language",
    "lote",
    "spanish",
    "french",
    "second language",
    "language credit",
    "years of a language",
    "years of language",
  ].some((w) => t.includes(w));
  if (!mentionsLang) return false;
  return [
    "missing", "lack", "no world", "no foreign", "add ", "take ", "include ",
    "enroll", "continue ", "complete ", "at least 2", "2-3 years", "2–3 years",
    "3-4 years", "3–4 years", "expects foreign", "expects world",
  ].some((w) => t.includes(w));
}

function collegeSpecificGapTips(opts: {
  targetCollege: string;
  endorsement: string;
  courses: Array<Record<string, any>>;
  activities: Array<Record<string, any>>;
  currentClasses?: Array<Record<string, any>>;
  weightedGpa?: number | null;
}): { do: string[]; skip: string[] } {
  const college = (opts.targetCollege || "Your Target College").trim();
  const cl = college.toLowerCase();

  const allCourseNames = [
    ...opts.courses.map((c) => `${c.course_name || ""} (${c.tier || ""})`),
    ...(opts.currentClasses || []).map((c) => `${c.name || ""} (${c.tier || ""})`),
  ]
    .join(" | ")
    .toUpperCase();

  const wlInfo = analyzeWorldLanguageCredits(opts.courses, opts.currentClasses);
  const hasCalc = ["CALCULUS", "CALC AB", "CALC BC"].some((k) =>
    allCourseNames.includes(k)
  );
  const hasPhysics = allCourseNames.includes("PHYSICS");
  const hasChem = allCourseNames.includes("CHEMISTRY");
  const apCount = opts.courses.filter(
    (c) => String(c.tier || "").toUpperCase() === "AP"
  ).length;
  const hasLeadership = opts.activities.some((a) =>
    [
      "captain", "president", "lead", "officer",
      "founder", "chair", "director", "section",
    ].some((w) =>
      `${a.name || ""} ${a.role || ""}`.toLowerCase().includes(w)
    )
  );

  const doTips: string[] = [];
  const skipTips: string[] = [];

  if (cl.includes("michigan") || cl.includes("umich")) {
    doTips.push(
      `Target high SAT/ACT scores and strong AP/Adv rigor, as ${college} values academic depth and testing even when test-optional.`
    );
    skipTips.push(
      `Stop worrying about tracking demonstrated interest, as ${college} does not factor it into admissions decisions.`
    );
  } else if (cl.includes("ut austin") || cl.includes("texas at austin") || cl === "ut") {
    doTips.push(
      `Keep your weighted GPA and core grades as high as possible for Texas Top 5–6% auto-admit and ${college} major-fit review.`
    );
    skipTips.push(
      `Do not pick random electives outside your intended major — ${college} admits directly by major and looks for clear academic alignment.`
    );
  } else if (cl.includes("a&m") || cl.includes("tamu")) {
    doTips.push(
      `Build strong math and science foundations (Calculus + Physics/Chemistry) to prepare for ${college}'s competitive major entry (ETAM).`
    );
    skipTips.push(
      `Do not overload on unrelated electives at the expense of keeping your core STEM grades high for ${college}.`
    );
  } else if (
    ["mit", "stanford", "harvard", "princeton", "yale", "caltech", "rice", "berkeley", "cmu", "georgia tech"].some(
      (k) => cl.includes(k)
    )
  ) {
    doTips.push(
      `Pair top-tier AP rigor in your ${opts.endorsement || "target"} track with a standout, measurable project, research, or state/national competition for ${college}.`
    );
    skipTips.push(
      `Skip padding your resume with passive club memberships — ${college} looks for deep, verifiable impact rather than long club lists.`
    );
  } else {
    doTips.push(
      `Align your 11th–12th grade AP selections and essays directly with what ${college} values most in your ${opts.endorsement || "chosen"} track.`
    );
    skipTips.push(
      `Avoid taking unchallenging filler classes in senior year when ${college} evaluates your upward rigor trend.`
    );
  }

  if (!hasCalc) {
    doTips.push(
      `Map your 4-year math track through AP Calculus AB/BC or AP Precalculus + AP Statistics — ${college} expects 4 full years of progressive math.`
    );
  }
  if (!wlInfo.has_lang) {
    doTips.push(
      `Add at least 2–3 years of a World Language (e.g., Spanish I–III) to your 4-year plan, since ${college} expects foreign language credits that are currently missing.`
    );
  } else if (!wlInfo.has_advanced_lang) {
    doTips.push(
      `Continue your World Language through Level 3 or AP rather than stopping early to strengthen your ${college} academic profile.`
    );
  }
  if (!hasPhysics || !hasChem) {
    const missingSci = !hasChem ? "AP Chemistry" : "AP Physics 1";
    doTips.push(
      `Include ${missingSci} in your 11th/12th grade requests so your transcript covers Biology, Chemistry, and Physics for ${college}.`
    );
  }

  if (opts.activities.length === 0) {
    doTips.push(
      `Log 2–3 core extracurriculars and aim for a leadership role to show ${college} sustained commitment.`
    );
    skipTips.push(
      "Do not wait until junior year to start tracking your clubs, hours, and leadership impact."
    );
  } else if (!hasLeadership) {
    const topAct = opts.activities[0]?.name || "your main activity";
    doTips.push(
      `Pursue a leadership, captain, or officer role in ${topAct} to demonstrate initiative and impact to ${college}.`
    );
    skipTips.push(
      "Drop low-impact activities so you can go deeper on leadership and measurable outcomes in your top 2–3 commitments."
    );
  } else {
    skipTips.push(
      "Drop low-impact extracurriculars to focus deeply on leadership and sustained growth within your core activities."
    );
  }

  if (apCount < 4) {
    doTips.push(
      `Gradually build toward 4–6+ AP courses across 10th–12th grade in your strongest subjects to match competitive ${college} applicants.`
    );
  }
  if (opts.weightedGpa && opts.weightedGpa > 0) {
    doTips.push(
      `Build on your current ${opts.weightedGpa.toFixed(2)} weighted GPA by keeping core assessment grades consistent each quarter.`
    );
  }

  return { do: doTips.slice(0, 5), skip: skipTips.slice(0, 3) };
}

const US_STATE_ABBR: Record<string, string> = {
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA",
  colorado: "CO", connecticut: "CT", delaware: "DE", "district of columbia": "DC",
  florida: "FL", georgia: "GA", hawaii: "HI", idaho: "ID", illinois: "IL",
  indiana: "IN", iowa: "IA", kansas: "KS", kentucky: "KY", louisiana: "LA",
  maine: "ME", maryland: "MD", massachusetts: "MA", michigan: "MI", minnesota: "MN",
  mississippi: "MS", missouri: "MO", montana: "MT", nebraska: "NE", nevada: "NV",
  "new hampshire": "NH", "new jersey": "NJ", "new mexico": "NM", "new york": "NY",
  "north carolina": "NC", "north dakota": "ND", ohio: "OH", oklahoma: "OK", oregon: "OR",
  pennsylvania: "PA", "rhode island": "RI", "south carolina": "SC", "south dakota": "SD",
  tennessee: "TN", texas: "TX", utah: "UT", vermont: "VT", virginia: "VA",
  washington: "WA", "west virginia": "WV", wisconsin: "WI", wyoming: "WY",
  "puerto rico": "PR",
};

function formatCollegeLocation(city: string, state: string, country: string): string {
  const c = (city || "").trim();
  const s = (state || "").trim();
  const co = (country || "").trim();
  const sAbbr = US_STATE_ABBR[s.toLowerCase()] || s;
  if (["US", "USA", "UNITED STATES", ""].includes(co.toUpperCase())) {
    return [c, sAbbr].filter(Boolean).join(", ");
  }
  return [
    c,
    sAbbr && sAbbr.toLowerCase() !== c.toLowerCase() ? sAbbr : "",
    co,
  ]
    .filter(Boolean)
    .join(", ");
}

function finalizeCollegeResults(
  items: Array<Record<string, any>>,
  source: string,
  limit: number
) {
  const deduped: Array<Record<string, any>> = [];
  const seenKeys = new Set<string>();
  const nameCounts = new Map<string, number>();

  for (const raw of items) {
    const name = String(raw.name || "").trim();
    if (!name) continue;
    const city = String(raw.city || "").trim();
    const state = String(raw.state || "").trim();
    const country = String(raw.country || "US").trim();
    const location =
      String(raw.location || "").trim() ||
      formatCollegeLocation(city, state, country);
    const key = `${name.toLowerCase()}||${location.toLowerCase()}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const baseNorm = name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    nameCounts.set(baseNorm, (nameCounts.get(baseNorm) || 0) + 1);
    deduped.push({
      name,
      city,
      state: US_STATE_ABBR[state.toLowerCase()] || state,
      country,
      location,
      website: String(raw.website || "").trim(),
      note: String(raw.note || "").trim(),
      display_value: location ? `${name} (${location})` : name,
    });
    if (deduped.length >= limit) break;
  }

  const hasMultiple = deduped.length > 1;
  const hasSameName = [...nameCounts.values()].some((cnt) => cnt > 1);
  for (const item of deduped) {
    const baseNorm = String(item.name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
    item.is_ambiguous =
      hasSameName || (nameCounts.get(baseNorm) || 0) > 1 || hasMultiple;
  }

  return { source, has_multiple: hasMultiple, colleges: deduped };
}

export async function searchCollegesWithGoogle(query: string, limit = 8) {
  const q = (query || "").trim();
  if (q.length < 2) {
    return { source: "none", has_multiple: false, colleges: [] };
  }

  // 1. Primary: Gemini with Google Search grounding
  try {
    const prompt =
      `Use Google Search to find real colleges and universities matching the search query: "${q}".\n` +
      `Return up to ${limit} distinct accredited colleges/universities (do NOT include K-12 schools or departments).\n` +
      `Return ONLY a valid JSON array with no markdown fences:\n` +
      `[{"name":"Official College Name","city":"City","state":"ST","country":"US","website":"https://...","note":"Public/Private · brief campus distinction"}]`;
    let rawText = await runGeminiText(prompt, { useGoogleSearch: true });
    rawText = rawText.replace(/^```(?:json)?\s*|\s*```$/gi, "").trim();
    const m = rawText.match(/\[[\s\S]*\]/);
    if (m) {
      const parsed = JSON.parse(m[0]);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return finalizeCollegeResults(parsed, "google_search", limit);
      }
    }
  } catch {
    // Fall back to OpenAlex / ROR
  }

  const politeHeaders = {
    "User-Agent": "ScholarAim/1.0 (https://scholaraim.app; mailto:support@scholaraim.app)",
  };
  const badTerms = [
    "public school", "school district", "high school", "elementary",
    "middle school", "unified school", "independent school district",
    "glee club", "university system", "materials institute", "frost institute",
    "alumni", "athletics", "hospital", "medical center",
  ];
  const goodTerms = [
    "university", "college", "institute of technology", "polytechnic",
    "academy", "school of", "conservatory", "seminary", "institut",
  ];
  const qLow = q.toLowerCase();
  const preferUs = ![
    "uk", "london", "canada", "toronto", "oxford", "cambridge",
    "india", "australia", "germany", "france",
  ].some((k) => qLow.includes(k));

  try {
    const qs = new URLSearchParams({
      search: q,
      filter: "type:education",
      "per-page": String(Math.max(15, limit * 2)),
      mailto: "support@scholaraim.app",
    });
    const resp = await fetch(
      `https://api.openalex.org/institutions?${qs.toString()}`,
      { headers: politeHeaders }
    );
    if (resp.ok) {
      const data = (await resp.json()) as { results?: Array<Record<string, any>> };
      const filtered: Array<Record<string, any>> = [];
      for (const item of data.results || []) {
        const name = String(item.display_name || "").trim();
        const low = name.toLowerCase();
        if (!name || badTerms.some((b) => low.includes(b))) continue;
        if (!goodTerms.some((g) => low.includes(g))) continue;
        const geo = item.geo || {};
        const country = String(geo.country_code || "US").trim();
        filtered.push({
          name,
          city: String(geo.city || "").trim(),
          state: String(geo.region || "").trim(),
          country,
          website: String(item.homepage_url || "").trim(),
          note:
            country === "US"
              ? "US Institution"
              : `International (${geo.country || country})`,
        });
      }
      if (preferUs) {
        filtered.sort((a, b) => (a.country === "US" ? 0 : 1) - (b.country === "US" ? 0 : 1));
      }
      if (filtered.length > 0) {
        return finalizeCollegeResults(filtered, "higher_ed_directory", limit);
      }
    }
  } catch {
    // ignore
  }

  return { source: "none", has_multiple: false, colleges: [] };
}

export async function generateCollegeFitTips(opts: {
  targetCollege: string;
  endorsement: string;
  courses: Array<Record<string, any>>;
  activities: Array<Record<string, any>>;
  currentClasses?: Array<Record<string, any>>;
  weightedGpa?: number | null;
}): Promise<{ do: string[]; skip: string[] }> {
  const wlInfo = analyzeWorldLanguageCredits(opts.courses, opts.currentClasses);
  const fallback = collegeSpecificGapTips(opts);

  try {
    const formattedCourses = opts.courses.slice(0, 60).map((c) => {
      const cname = String(c.course_name || "");
      const ccode = String(c.course_code || "");
      const [isWl, lvl] = isWorldLangCourse(ccode, cname, c.subject_area);
      const wlTag = isWl
        ? ` [World Language Level ${lvl}, ${c.credits ?? 1} cr]`
        : ` [${c.credits ?? 1} cr]`;
      return `Grade ${c.grade_level ?? "?"}: ${cname}${wlTag} (${c.tier || "Reg"}, ${c.status || ""})`;
    });
    const currentSummary = (opts.currentClasses || [])
      .map((c) => `${c.name} (${c.tier || "Reg"}, ${c.percent}%)`)
      .join(", ");
    const activitiesSummary = opts.activities
      .map((a) => `${a.name} (${a.role || "Member"}, ${a.hours_per_week ?? 2} hrs/wk)`)
      .join(", ");
    const wlSummary = wlInfo.has_lang
      ? `${wlInfo.credits} credits completed/planned through Level ${wlInfo.max_level}: ${wlInfo.courses.join(", ")}`
      : "0 credits";
    const catalogCtx = buildCatalogPromptContext(9);

    const prompt = `You are an expert high school college admissions advisor specializing in Frisco ISD (Texas).
Target University: ${opts.targetCollege}
Endorsement / Track: ${opts.endorsement}
Current Weighted GPA: ${opts.weightedGpa ?? "N/A"}
Current Year Classes: ${currentSummary || "Not specified"}
4-Year Plan & Completed Credits: ${formattedCourses.join(", ") || "Not specified"}
Verified World / Foreign Language Credits: ${wlSummary}
Extracurriculars & Leadership: ${activitiesSummary || "None logged yet"}

${catalogCtx}

CRITICAL FRISCO ISD CATALOG & TRANSCRIPT RULES (MUST FOLLOW):
- On Texas / Frisco ISD transcripts, 'OTHR FL1', 'OTHR FL2', 'OTHR FL3', and 'OTHR FL4' (codes 03993200–03996000) ARE official high school Foreign / World Language credits.
- If Verified World / Foreign Language Credits shows 3.0+ credits or Level 3–4, the student has ALREADY fulfilled World Language. DO NOT suggest adding or continuing a World Language.
- Whenever recommending specific high school classes to take next, ONLY recommend real Frisco ISD 2026–2027 / 2027–2028 catalog courses from the official list above.

Return strictly a valid JSON object with no markdown formatting:
{
  "do": ["4 to 5 specific, personalized action items"],
  "skip": ["3 specific things to avoid or skip"]
}`;

    let text = await runGeminiText(prompt, { useGoogleSearch: true });
    text = text.replace(/^```(?:json)?\s*|\s*```$/gi, "").trim();
    const data = JSON.parse(text) as { do?: string[]; skip?: string[] };
    let doList = Array.isArray(data.do) ? data.do : [];
    let skipList = Array.isArray(data.skip) ? data.skip : [];

    if (wlInfo.has_advanced_lang) {
      doList = doList.filter((t) => !isFalseMissingLanguageTip(t));
      skipList = skipList.filter((t) => !isFalseMissingLanguageTip(t));
      for (const fbTip of fallback.do) {
        if (doList.length >= 4) break;
        if (!doList.includes(fbTip)) doList.push(fbTip);
      }
    }

    return {
      do: doList.length > 0 ? doList : fallback.do,
      skip: skipList.length > 0 ? skipList : fallback.skip,
    };
  } catch {
    return fallback;
  }
}

export async function tutorProblemStep(opts: {
  studentMessage: string;
  assignmentContext?: string;
  actionType?: string;
  history?: Array<Record<string, any>>;
  previousInteractionId?: string | null;
  imageBase64?: string | null;
  imageMime?: string;
  sources?: Array<Record<string, any>>;
  supabaseSources?: Array<Record<string, any>>;
  threadInfo?: Record<string, any> | null;
  studentClasses?: Array<Record<string, any>>;
  studentAssignments?: Array<Record<string, any>>;
  selectedAssignment?: Record<string, any> | null;
  studentAttendance?: Array<Record<string, any>>;
}) {
  const actionType = opts.actionType || "ask";
  const userSources = opts.sources || [];
  const supaSources = opts.supabaseSources || [];
  const tInfo = opts.threadInfo || {};
  const detectedSubject = tInfo.detected_subject || null;
  const detectedUnit = tInfo.detected_unit || null;

  const lowMsg = opts.studentMessage.toLowerCase();
  const isWorkCheckMode =
    Boolean(opts.imageBase64) ||
    actionType === "check" ||
    [
      "check my work", "check this work", "is my answer right",
      "is this right", "is this correct", "did i get this right",
      "grade my work", "verify my solution", "check my photo",
    ].some((p) => lowMsg.includes(p));

  const userSrcParts = userSources
    .slice(0, 8)
    .filter((s) => String(s.content || "").trim())
    .map(
      (s, i) =>
        `[User Source ${i + 1}: ${s.title || "Uploaded Notes"} (${s.source_type || "notes"})]\n${String(s.content).trim().slice(0, 4500)}`
    );
  const supaSrcParts = supaSources
    .slice(0, 6)
    .filter((s) => String(s.content || "").trim())
    .map(
      (s, i) =>
        `[Supabase AP Source ${i + 1}: ${s.title || "AP CED Guide"}]\n${String(s.content).trim().slice(0, 4000)}`
    );
  const allSourceBlocks = [...userSrcParts, ...supaSrcParts].join("\n\n");
  const totalSourcesCount = userSrcParts.length + supaSrcParts.length;

  const classesSummary = (opts.studentClasses || [])
    .map((c) => c.name)
    .filter(Boolean)
    .join(", ");
  const attendanceRows = opts.studentAttendance || [];
  const attendanceSummaryLine =
    attendanceRows.length > 0
      ? attendanceRows
          .slice(0, 25)
          .map((a) => `${a.event_date} (${a.category})`)
          .join("; ")
      : "No attendance incidents synced yet.";

  try {
    const ai = getAiClient();
    if (!ai) throw new Error("GEMINI_API_KEY not configured");

    const modePolicy = isWorkCheckMode
      ? "ACTIVE MODE: WORK-CHECK & PHOTO VERIFICATION MODE. Verify every step of the student's work or photo carefully, confirm what is right, pinpoint any error, and explain how to fix it."
      : "ACTIVE MODE: STRICT SOURCE-GROUNDED STUDY ASSISTANT (NOTEBOOKLM MODE). Stay grounded in the Authorized Knowledge Base below and cite source titles inline like `[Source: Title]`. If a topic isn't covered in the loaded sources yet, politely invite the student to attach notes, PDFs, or Google Drive files via + Add Source.";

    const systemInstruction =
      `You are ScholarAim AI — a conversational study assistant built for Frisco ISD high school & AP students.\n${modePolicy}\n` +
      `On Frisco ISD transcripts, 'OTHR FL1'–'OTHR FL4' are fulfilled World Language credits.`;

    const contextHeader = [
      `Active Study Thread Name: ${tInfo.title || opts.assignmentContext || "Untitled Thread"}`,
      `Identified Course / Subject: ${detectedSubject || "Unknown"}`,
      `Identified Unit / Topic: ${detectedUnit || "Unknown"}`,
      `Student's Enrolled Classes: ${classesSummary || "Unknown"}`,
      `Attached User Sources: ${userSrcParts.length} | Verified Supabase AP Sources: ${supaSrcParts.length}`,
      `Synced HAC Attendance Records (${attendanceRows.length}): ${attendanceSummaryLine}`,
      allSourceBlocks
        ? `\n--- AUTHORIZED KNOWLEDGE BASE ---\n${allSourceBlocks}\n--- END AUTHORIZED KNOWLEDGE BASE ---`
        : "\n--- AUTHORIZED KNOWLEDGE BASE: EMPTY ---",
    ].join("\n");

    const prompt = `${contextHeader}\n\nStudent (${actionType}): ${opts.studentMessage}`;

    let inputPayload: any = prompt;
    if (opts.imageBase64) {
      const cleanB64 = opts.imageBase64.includes(",")
        ? opts.imageBase64.split(",", 2)[1].trim()
        : opts.imageBase64.trim();
      inputPayload = [
        { type: "text", text: prompt },
        {
          type: "image",
          data: cleanB64,
          mime_type: opts.imageMime || "image/png",
        },
      ];
    }

    const reqParams: Record<string, any> = {
      model: DEFAULT_AI_MODEL,
      system_instruction: systemInstruction,
      input: inputPayload,
    };
    if (opts.previousInteractionId) {
      reqParams.previous_interaction_id = opts.previousInteractionId;
    }

    const resp = await ai.interactions.create(reqParams as any);
    return {
      reply: resp.output_text || "What would you like to study today?",
      action: isWorkCheckMode ? "check" : actionType,
      interaction_id: resp.id || "",
      model: DEFAULT_AI_MODEL,
      live: true,
      grounding_mode: isWorkCheckMode ? "work_check_ai" : "strict_sources_only",
      sources_used: totalSourcesCount,
      detected_subject: detectedSubject,
      detected_unit: detectedUnit,
    };
  } catch {
    // Graceful source-grounded fallback when GEMINI_API_KEY is not set
    const subjLine = detectedSubject
      ? `**Course / Subject:** ${detectedSubject}`
      : "**Course / Subject:** Tell me which class you're studying!";
    const unitLine = detectedUnit
      ? `**Unit / Topic:** ${detectedUnit}`
      : "**Unit / Topic:** Tell me which unit or exam topic we're focusing on.";

    if (totalSourcesCount === 0) {
      return {
        reply: `${subjLine}\n${unitLine}\n\n🔒 **Strict Source-Only Mode:** I don't have any attached notes/PDFs/Drive files in this thread or matching AP guides yet.\nClick **+ Add Source** above to upload a **PDF, DOCX, PPTX, YouTube video, website, or teacher notes**, or name your thread with an AP subject (like *AP Biology Unit 4*) to pull verified study guides.`,
        action: isWorkCheckMode ? "check" : actionType,
        interaction_id: "",
        model: "source-grounded-fallback",
        live: false,
        grounding_mode: isWorkCheckMode ? "work_check_ai" : "strict_sources_only",
        sources_used: 0,
        detected_subject: detectedSubject,
        detected_unit: detectedUnit,
      };
    }

    const allSrc = [
      ...userSources.map((s) => ({ origin: "Your Source", s })),
      ...supaSources.map((s) => ({ origin: "Supabase AP Bank", s })),
    ];
    const bullets = allSrc
      .slice(0, 3)
      .map(
        ({ origin, s }) =>
          `• **[${origin}: ${s.title || "Source"}]**\n  ${String(s.content || "").trim().slice(0, 400)}`
      )
      .join("\n\n");

    return {
      reply: `${subjLine}\n${unitLine}\n🔒 *Grounded strictly in ${userSources.length} thread source(s) + ${supaSources.length} Supabase AP source(s):*\n\n${bullets}`,
      action: isWorkCheckMode ? "check" : actionType,
      interaction_id: "",
      model: "source-grounded-fallback",
      live: false,
      grounding_mode: isWorkCheckMode ? "work_check_ai" : "strict_sources_only",
      sources_used: totalSourcesCount,
      detected_subject: detectedSubject,
      detected_unit: detectedUnit,
    };
  }
}

export async function generatePracticeQuiz(opts: {
  courseName: string;
  topic?: string;
  difficulty?: string;
  questionCount?: number;
  model?: string;
}) {
  const subject = opts.courseName || "High School Study";
  const focusTopic = (opts.topic || "").trim() || `Core concepts in ${subject}`;
  const difficulty = opts.difficulty || "Standard";
  const count = Math.max(3, Math.min(10, Number(opts.questionCount) || 5));

  try {
    const prompt = `Create a ${count}-question multiple-choice practice quiz for a high school student.
Course: ${subject}
Topic: ${focusTopic}
Intensity / Difficulty: ${difficulty}

Return strictly valid JSON with no markdown fences:
{
  "title": "Short quiz title",
  "questions": [
    {
      "question": "Clear question text",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correct_index": 0,
      "explanation": "Brief 1-2 sentence explanation."
    }
  ]
}`;
    let text = await runGeminiText(prompt, { model: opts.model });
    text = text.replace(/^```(?:json)?\s*|\s*```$/gi, "").trim();
    const data = JSON.parse(text) as { title?: string; questions?: unknown[] };
    if (Array.isArray(data.questions) && data.questions.length > 0) {
      return {
        title: data.title || `${subject}: ${focusTopic}`,
        course_name: subject,
        difficulty,
        questions: data.questions.slice(0, count),
      };
    }
  } catch {
    // Subject-aware fallback below
  }

  const sl = `${subject} ${focusTopic}`.toLowerCase();
  const pool = sl.includes("bio")
    ? [
        { question: "During signal transduction, which molecule typically acts as a second messenger inside the cell?", options: ["cAMP", "Hemoglobin", "Cellulose", "Triglyceride"], correct_index: 0, explanation: "Cyclic AMP (cAMP) amplifies extracellular signals inside target cells." },
        { question: "Which organelle is primarily responsible for producing ATP via oxidative phosphorylation?", options: ["Golgi apparatus", "Mitochondrion", "Lysosome", "Smooth ER"], correct_index: 1, explanation: "The inner mitochondrial membrane houses the electron transport chain and ATP synthase." },
        { question: "In negative feedback regulation, a rise in product concentration typically:", options: ["Accelerates the pathway indefinitely", "Inhibits an earlier enzyme in the pathway", "Denatures all membrane receptors", "Stops transcription permanently"], correct_index: 1, explanation: "Negative feedback stabilizes homeostasis by inhibiting an upstream step." },
        { question: "Which phase of the cell cycle involves DNA replication?", options: ["G1 phase", "S phase", "G2 phase", "Cytokinesis"], correct_index: 1, explanation: "DNA replication occurs during the S (synthesis) phase of interphase." },
        { question: "What is the role of an enzyme in a biochemical reaction?", options: ["Increases ΔG", "Lowers activation energy", "Consumes all reactants permanently", "Changes equilibrium constant"], correct_index: 1, explanation: "Enzymes lower the activation energy barrier without being consumed." },
      ]
    : sl.includes("geom") || sl.includes("math") || sl.includes("calc")
      ? [
          { question: "In a right triangle with legs 6 and 8, what is the length of the hypotenuse?", options: ["10", "12", "14", "48"], correct_index: 0, explanation: "By the Pythagorean theorem, √(6² + 8²) = √100 = 10." },
          { question: "What is the sum of the interior angles of any convex pentagon?", options: ["360°", "540°", "720°", "900°"], correct_index: 1, explanation: "(5 - 2) × 180° = 540°." },
          { question: "If two triangles are similar with a scale factor of 2:3, what is the ratio of their areas?", options: ["2:3", "4:6", "4:9", "8:27"], correct_index: 2, explanation: "Area ratio equals the square of the linear scale factor: 2²:3² = 4:9." },
          { question: "Which triangle congruence theorem applies only to right triangles?", options: ["SAS", "ASA", "HL (Hypotenuse-Leg)", "SSS"], correct_index: 2, explanation: "HL requires a right angle plus congruent hypotenuse and one leg." },
          { question: "In a 30°-60°-90° triangle, if the shorter leg is 5, what is the hypotenuse?", options: ["5√2", "5√3", "10", "15"], correct_index: 2, explanation: "The hypotenuse is twice the shorter leg (2 × 5 = 10)." },
        ]
      : [
          { question: `What is the best first step when tackling a multi-part problem in ${subject}?`, options: ["Guess immediately", "Identify the given information and target goal", "Skip reading the prompt", "Memorize only the final number"], correct_index: 1, explanation: "Listing knowns and unknowns prevents setup mistakes." },
          { question: `When reviewing ${focusTopic}, which study technique produces the strongest retention?`, options: ["Passive re-reading once", "Active recall and spaced practice", "Highlighting every sentence", "Cramming 10 minutes before class"], correct_index: 1, explanation: "Active recall combined with spaced repetition strengthens retrieval." },
          { question: "Why should you always check units or edge cases after solving?", options: ["To make the answer longer", "To catch sign, scale, or logic errors early", "Because teachers ignore units", "Only needed for multiple choice"], correct_index: 1, explanation: "Checking units immediately reveals arithmetic or setup slips." },
          { question: "If you get stuck mid-problem during homework, what helps most?", options: ["Copying a final answer", "Asking for a step-by-step hint on the next step", "Deleting your work", "Starting an unrelated topic"], correct_index: 1, explanation: "A targeted hint preserves your own problem-solving momentum." },
          { question: "After missing a practice question, what should you do next?", options: ["Ignore the explanation", "Identify why the distractor tempted you and re-solve", "Delete the quiz", "Memorize only the letter"], correct_index: 1, explanation: "Diagnosing misconceptions prevents repeating errors on exams." },
        ];

  return {
    title: `${subject} — ${focusTopic}`,
    course_name: subject,
    difficulty,
    questions: pool.slice(0, count),
  };
}
