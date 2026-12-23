import { AP_API_KEY, AP_API_URL } from "./config.js";

const AP_SUBJECT_MAP: Array<[string[], [string, string]]> = [
  [["AP BIO", "BIOLOGY"], ["ap-bio", "AP Biology"]],
  [["AP HUMAN", "HUMAN GEO", "HUG", "APHG"], ["ap-hug", "AP Human Geography"]],
  [["COMPUTER SCIENCE PRIN", "AP CSP", "CSP"], ["ap-csp", "AP Computer Science Principles"]],
  [["COMPUTER SCIENCE A", "AP CSA", "CSA"], ["ap-csa", "AP Computer Science A"]],
  [["AP PHYSICS 1", "PHYSICS 1"], ["ap-physics-1", "AP Physics 1"]],
  [["AP PHYSICS 2", "PHYSICS 2"], ["ap-physics-2", "AP Physics 2"]],
  [["AP PHYSICS C", "PHYSICS C"], ["ap-physics-c-mech", "AP Physics C: Mechanics"]],
  [["AP CHEM", "CHEMISTRY"], ["ap-chem", "AP Chemistry"]],
  [["AP WORLD", "WORLD HIST", "WHAP"], ["ap-world", "AP World History: Modern"]],
  [["AP US HIST", "APUSH", "U.S. HIST"], ["apush", "AP US History"]],
  [["AP EURO", "EUROPEAN HIST"], ["ap-euro", "AP European History"]],
  [["AP PSYCH", "PSYCHOLOGY"], ["ap-psych", "AP Psychology"]],
  [["AP GOV", "GOVERNMENT"], ["ap-gov", "AP US Government and Politics"]],
  [["AP MACRO", "MACROECONOMICS"], ["ap-macro", "AP Macroeconomics"]],
  [["AP MICRO", "MICROECONOMICS"], ["ap-micro", "AP Microeconomics"]],
  [["CALCULUS BC", "CALC BC"], ["ap-calc-bc", "AP Calculus BC"]],
  [["CALCULUS AB", "CALC AB", "AP CALC"], ["ap-calc-ab", "AP Calculus AB"]],
  [["AP STAT", "STATISTICS"], ["ap-stats", "AP Statistics"]],
  [["AP PRECALC", "PRECALCULUS"], ["ap-precalc", "AP Precalculus"]],
  [["AP LANG", "ENGLISH LANG"], ["ap-lang", "AP English Language and Composition"]],
  [["AP LIT", "ENGLISH LIT"], ["ap-lit", "AP English Literature and Composition"]],
  [["AP ENVIRON", "APES", "ENVIRONMENTAL SCI"], ["ap-env", "AP Environmental Science"]],
];

export function resolveApSubject(
  courseName: string,
  topic = ""
): [string, string] | null {
  const combined = `${courseName || ""} ${topic || ""}`.toUpperCase();
  const isAp =
    combined.includes("AP ") ||
    combined.startsWith("AP") ||
    combined.includes("APUSH") ||
    combined.includes("WHAP") ||
    combined.includes("APES");
  if (!isAp) return null;
  for (const [keywords, target] of AP_SUBJECT_MAP) {
    if (keywords.some((k) => combined.includes(k))) {
      return target;
    }
  }
  return null;
}

function getHeaders(): Record<string, string> {
  const hdrs: Record<string, string> = { "Content-Type": "application/json" };
  if (AP_API_KEY) {
    hdrs.Authorization = `Bearer ${AP_API_KEY}`;
  }
  return hdrs;
}

function difficultyMap(intensity: string): string {
  const low = (intensity || "standard").trim().toLowerCase();
  if (["chill", "easy", "foundational"].includes(low)) return "easy";
  if (["ap exam", "exam", "hard", "intense", "challenging"].includes(low)) {
    return "hard";
  }
  return "medium";
}

function normalizeMcqItem(raw: Record<string, any>) {
  const choices = Array.isArray(raw.choices) ? raw.choices : [];
  const options = choices.map((c: any) => String(c?.text || "").trim());
  const rationales = choices.map((c: any) => String(c?.rationale || "").trim());
  const labels = choices.map((c: any, i: number) =>
    String(c?.label || String.fromCharCode(65 + i)).toUpperCase()
  );
  const correctLabel = String(raw.correct_label || "").toUpperCase();
  const idx = labels.indexOf(correctLabel);
  const correctIdx = idx >= 0 ? idx : 0;
  const stim = raw.stimulus || {};
  let stimObj: Record<string, string> | null = null;
  if (stim && (stim.content || stim.body || stim.image_url)) {
    stimObj = {
      content: stim.content || stim.body || "",
      image_url: stim.image_url || "",
      caption: stim.caption || stim.title || "",
      creator: stim.creator || "",
      date: stim.date || "",
    };
  }
  return {
    question_id: raw.id || "",
    question: raw.stem || raw.question || "",
    stimulus: stimObj,
    options,
    rationales,
    labels,
    correct_index: correctIdx,
    correct_label: correctLabel,
    explanation: raw.explanation || "",
    unit: raw.unit || "",
    difficulty: raw.difficulty || "",
    source: "ap_question_api",
  };
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchApMcqs(
  subjectSlug: string,
  topic = "",
  count = 5,
  difficulty = "Standard",
  useBank = true
): Promise<Record<string, unknown> | null> {
  if (!AP_API_URL) return null;
  const payload: Record<string, unknown> = {
    subject: subjectSlug,
    count: Math.max(1, Math.min(15, Number(count) || 5)),
    difficulty: difficultyMap(difficulty),
    use_bank: useBank,
    save_to_bank: true,
  };
  if (topic) payload.topic = topic;

  try {
    const resp = await fetchWithTimeout(
      `${AP_API_URL}/v1/mcq`,
      {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify(payload),
      },
      20000
    );
    if (resp.status === 200) {
      const data = (await resp.json()) as Record<string, any>;
      const items = (data.questions || []).map(normalizeMcqItem);
      if (items.length > 0) {
        return {
          mode: "mcq",
          source: "ap_question_api",
          engine: "ap-question-api",
          engine_meta: data.meta || {},
          course_name: data.resolved_subject || subjectSlug,
          difficulty,
          title: `${data.resolved_subject || subjectSlug} — ${topic || data.unit || "Verified AP Bank Practice"}`,
          subject_slug: subjectSlug,
          questions: items,
          live: true,
          ap_bank_backed: true,
        };
      }
    }

    const qs = new URLSearchParams({
      subject: subjectSlug,
      question_type: "mcq",
      limit: String(payload.count),
    });
    const bankResp = await fetchWithTimeout(
      `${AP_API_URL}/v1/questions?${qs.toString()}`,
      { method: "GET", headers: getHeaders() },
      10000
    );
    if (bankResp.status === 200) {
      const bankData = (await bankResp.json()) as Record<string, any>;
      const rows = bankData.questions || [];
      const items = rows
        .map((r: any) => r?.payload || r)
        .filter(Boolean)
        .map(normalizeMcqItem);
      if (items.length > 0) {
        return {
          mode: "mcq",
          source: "ap_question_api",
          engine: "ap-question-api",
          engine_meta: { from_bank: items.length, fallback: "bank_direct" },
          course_name: subjectSlug,
          difficulty,
          title: `${subjectSlug} — ${topic || "Verified AP Question Bank"}`,
          subject_slug: subjectSlug,
          questions: items,
          live: true,
          ap_bank_backed: true,
        };
      }
    }
  } catch {
    return null;
  }
  return null;
}

export async function fetchApStimulusSet(
  subjectSlug: string,
  topic = "",
  setSize = 3,
  difficulty = "Standard"
): Promise<Record<string, unknown> | null> {
  if (!AP_API_URL) return null;
  const payload: Record<string, unknown> = {
    subject: subjectSlug,
    set_size: Math.max(2, Math.min(5, Number(setSize) || 3)),
    difficulty: difficultyMap(difficulty),
    save_to_bank: true,
  };
  if (topic) payload.topic = topic;

  try {
    const resp = await fetchWithTimeout(
      `${AP_API_URL}/v1/sets`,
      {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify(payload),
      },
      25000
    );
    if (resp.status !== 200) return null;
    const data = (await resp.json()) as Record<string, any>;
    const s = data.set || {};
    const stim = s.stimulus || {};
    const items = (s.questions || []).map((q: any) =>
      normalizeMcqItem(q.stimulus ? q : { ...q, stimulus: stim })
    );
    if (items.length === 0) return null;
    return {
      mode: "set",
      source: "ap_question_api",
      engine: "ap-question-api",
      engine_meta: data.meta || {},
      course_name: data.resolved_subject || subjectSlug,
      difficulty,
      title: `${data.resolved_subject || subjectSlug} Stimulus Set — ${topic || data.unit || "AP Exam Set"}`,
      subject_slug: subjectSlug,
      stimulus: stim,
      questions: items,
      live: true,
      ap_bank_backed: true,
    };
  } catch {
    return null;
  }
}

export async function fetchApFrq(
  subjectSlug: string,
  topic = "",
  difficulty = "Standard"
): Promise<Record<string, unknown> | null> {
  if (!AP_API_URL) return null;
  const payload: Record<string, unknown> = {
    subject: subjectSlug,
    count: 1,
    difficulty: difficultyMap(difficulty),
    save_to_bank: true,
  };
  if (topic) payload.topic = topic;

  try {
    const resp = await fetchWithTimeout(
      `${AP_API_URL}/v1/frq`,
      {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify(payload),
      },
      25000
    );
    if (resp.status === 200) {
      const data = (await resp.json()) as Record<string, any>;
      const frqs = data.questions || [];
      if (frqs.length > 0) {
        return {
          mode: "frq",
          source: "ap_question_api",
          engine: "ap-question-api",
          engine_meta: data.meta || {},
          course_name: data.resolved_subject || subjectSlug,
          difficulty,
          title: `${data.resolved_subject || subjectSlug} FRQ — ${topic || data.unit || "Free Response"}`,
          subject_slug: subjectSlug,
          frq: frqs[0],
          questions: [],
          live: true,
          ap_bank_backed: true,
        };
      }
    }

    const qs = new URLSearchParams({
      subject: subjectSlug,
      question_type: "frq",
      limit: "1",
    });
    const bankResp = await fetchWithTimeout(
      `${AP_API_URL}/v1/questions?${qs.toString()}`,
      { method: "GET", headers: getHeaders() },
      10000
    );
    if (bankResp.status === 200) {
      const rows = ((await bankResp.json()) as Record<string, any>).questions || [];
      if (rows.length > 0) {
        const frq = rows[0].payload || rows[0];
        return {
          mode: "frq",
          source: "ap_question_api",
          engine: "ap-question-api",
          engine_meta: { from_bank: 1, fallback: "bank_direct" },
          course_name: subjectSlug,
          difficulty,
          title: `${subjectSlug} FRQ — ${topic || "Verified AP Bank Free Response"}`,
          subject_slug: subjectSlug,
          frq,
          questions: [],
          live: true,
          ap_bank_backed: true,
        };
      }
    }
  } catch {
    return null;
  }
  return null;
}

export async function submitApMcqAttempt(
  questionId: string,
  selectedLabel: string,
  studentId: string
): Promise<Record<string, unknown> | null> {
  if (!AP_API_URL || !questionId) return null;
  try {
    const resp = await fetchWithTimeout(
      `${AP_API_URL}/v1/questions/${encodeURIComponent(questionId)}/submit`,
      {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({
          selected_label: selectedLabel,
          student_id: studentId,
        }),
      },
      10000
    );
    if (resp.status === 200) {
      return (await resp.json()) as Record<string, unknown>;
    }
  } catch {
    // ignore
  }
  return null;
}

export async function gradeApFrqAttempt(opts: {
  questionId?: string | null;
  frqItem?: Record<string, unknown> | null;
  studentAnswers: Record<string, string>;
  studentId: string;
}): Promise<Record<string, unknown> | null> {
  if (!AP_API_URL) return null;
  const payload: Record<string, unknown> = {
    student_answers: opts.studentAnswers,
    student_id: opts.studentId,
  };
  if (opts.questionId) {
    payload.question_id = opts.questionId;
  } else if (opts.frqItem) {
    payload.frq = opts.frqItem;
  } else {
    return null;
  }
  try {
    const resp = await fetchWithTimeout(
      `${AP_API_URL}/v1/frq/grade`,
      {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify(payload),
      },
      25000
    );
    if (resp.status === 200) {
      return (await resp.json()) as Record<string, unknown>;
    }
  } catch {
    // ignore
  }
  return null;
}

export async function searchApCedSources(
  subjectSlug: string,
  query = "",
  limit = 3
): Promise<Array<Record<string, unknown>>> {
  if (!AP_API_URL || !subjectSlug) return [];
  const qs = new URLSearchParams({
    subject: subjectSlug,
    limit: String(limit),
  });
  if (query) qs.set("q", query.slice(0, 120));
  try {
    const resp = await fetchWithTimeout(
      `${AP_API_URL}/v1/sources?${qs.toString()}`,
      { method: "GET", headers: getHeaders() },
      6000
    );
    if (resp.status === 200) {
      const data = (await resp.json()) as Record<string, any>;
      return Array.isArray(data.sources) ? data.sources : [];
    }
  } catch {
    // ignore
  }
  return [];
}
