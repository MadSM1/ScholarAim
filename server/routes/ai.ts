import { Router } from "express";
import multer from "multer";
import {
  DEFAULT_AI_MODEL,
  generatePracticeQuiz,
  tutorProblemStep,
} from "../aiService.js";
import {
  fetchApFrq,
  fetchApMcqs,
  fetchApStimulusSet,
  gradeApFrqAttempt,
  resolveApSubject,
  searchApCedSources,
  submitApMcqAttempt,
} from "../apClient.js";
import { requireUser } from "../auth.js";
import { GOOGLE_DRIVE_CLIENT_ID } from "../config.js";
import {
  MAX_SOURCE_CHARS,
  MAX_UPLOAD_BYTES,
  extractUploadedFile,
  extractUrlSource,
  identifyThreadTopic,
  importGoogleDriveFile,
  listGoogleDriveFiles,
} from "../sourcesIngest.js";
import { nextId, store } from "../store.js";

export const aiRouter = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES },
});

function getStudentClasses(userId: number) {
  return store.classes
    .filter(
      (c) =>
        c.user_id === userId &&
        c.is_included &&
        !(c.name || "").toLowerCase().includes("advisory")
    )
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((c) => ({ id: c.id, name: c.name, tier: c.tier }));
}

aiRouter.get("/threads", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const threads = store.studyThreads
    .filter((t) => t.user_id === user.id)
    .sort((a, b) => b.id - a.id);
  res.json({ threads });
});

aiRouter.post("/threads", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const title = String(req.body?.title || "").trim();
  if (!title) {
    res
      .status(400)
      .json({ detail: "Please enter a name for your study thread." });
    return;
  }
  const studentClasses = getStudentClasses(user.id);
  const ident = identifyThreadTopic(title, studentClasses);
  const thread = {
    id: nextId("study_threads"),
    user_id: user.id,
    title: title.slice(0, 120),
    detected_subject: ident.detected_subject,
    detected_unit: ident.detected_unit,
    ap_slug: ident.ap_slug,
    assignment_id: req.body?.assignment_id ? Number(req.body.assignment_id) : null,
    created_at: new Date().toISOString(),
  };
  store.studyThreads.push(thread);
  res.json({ thread });
});

aiRouter.patch("/threads/:threadId", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const tid = Number(req.params.threadId);
  const title = String(req.body?.title || "").trim();
  if (!title) {
    res.status(400).json({ detail: "Thread name cannot be empty." });
    return;
  }
  const thread = store.studyThreads.find(
    (t) => t.id === tid && t.user_id === user.id
  );
  if (!thread) {
    res.status(404).json({ detail: "Study thread not found." });
    return;
  }
  const ident = identifyThreadTopic(title, getStudentClasses(user.id));
  thread.title = title.slice(0, 120);
  thread.detected_subject = ident.detected_subject;
  thread.detected_unit = ident.detected_unit;
  thread.ap_slug = ident.ap_slug;
  res.json({ thread });
});

aiRouter.delete("/threads/:threadId", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const tid = Number(req.params.threadId);
  store.tutorMessages = store.tutorMessages.filter(
    (m) => !(m.user_id === user.id && m.thread_id === tid)
  );
  store.tutorSources = store.tutorSources.filter(
    (s) => !(s.user_id === user.id && s.thread_id === tid)
  );
  store.studyThreads = store.studyThreads.filter(
    (t) => !(t.id === tid && t.user_id === user.id)
  );
  res.json({ ok: true });
});

aiRouter.get("/history", async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const uid = user.id;
  const threadId = req.query.thread_id ? Number(req.query.thread_id) : null;
  const assignmentId = req.query.assignment_id
    ? Number(req.query.assignment_id)
    : null;

  const threads = store.studyThreads
    .filter((t) => t.user_id === uid)
    .sort((a, b) => b.id - a.id);

  let activeThread = null;
  if (threadId !== null) {
    activeThread = threads.find((t) => t.id === threadId) ?? null;
  } else if (threads.length > 0 && assignmentId === null) {
    activeThread = threads[0];
  }

  let messages: typeof store.tutorMessages = [];
  let sources: typeof store.tutorSources = [];
  if (activeThread) {
    messages = store.tutorMessages
      .filter((m) => m.user_id === uid && m.thread_id === activeThread!.id)
      .sort((a, b) => a.id - b.id);
    sources = store.tutorSources
      .filter((s) => s.user_id === uid && s.thread_id === activeThread!.id)
      .sort((a, b) => b.id - a.id);
  } else if (assignmentId !== null) {
    messages = store.tutorMessages
      .filter((m) => m.user_id === uid && m.assignment_id === assignmentId)
      .sort((a, b) => a.id - b.id);
    sources = store.tutorSources
      .filter((s) => s.user_id === uid && s.assignment_id === assignmentId)
      .sort((a, b) => b.id - a.id);
  }

  const assignments = store.assignments
    .filter((a) => a.user_id === uid)
    .sort((a, b) => b.id - a.id)
    .map((a) => ({
      id: a.id,
      class_id: a.class_id,
      title: a.title,
      category: a.category,
      due_date: a.due_date,
      score: a.score,
    }));
  const classes = getStudentClasses(uid);

  let supabaseSources: Array<{ title: string; source_type: string }> = [];
  if (activeThread?.ap_slug) {
    try {
      const hits = await searchApCedSources(
        activeThread.ap_slug,
        activeThread.detected_unit || activeThread.title,
        4
      );
      supabaseSources = hits.map((s) => ({
        title: String(s.title || activeThread!.detected_subject),
        source_type: "supabase_ap",
      }));
    } catch {
      supabaseSources = [];
    }
  }

  res.json({
    threads,
    active_thread: activeThread,
    messages,
    sources,
    supabase_sources: supabaseSources,
    assignments,
    classes,
    google_drive_client_id: GOOGLE_DRIVE_CLIENT_ID,
  });
});

aiRouter.post("/sources", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const body = req.body || {};
  const title = String(body.title || "").trim() || "Teacher Notes";
  const content = String(body.content || "").trim();
  if (!content) {
    res
      .status(400)
      .json({ detail: "Please paste or upload some study notes content." });
    return;
  }
  const source = {
    id: nextId("tutor_sources"),
    user_id: user.id,
    thread_id: body.thread_id ? Number(body.thread_id) : null,
    assignment_id: body.assignment_id ? Number(body.assignment_id) : null,
    title: title.slice(0, 120),
    source_type: String(body.source_type || "notes"),
    source_url: String(body.source_url || "").slice(0, 500),
    mime_type: "text/plain",
    content: content.slice(0, MAX_SOURCE_CHARS),
    created_at: new Date().toISOString(),
  };
  store.tutorSources.push(source);
  res.json({ source });
});

aiRouter.post("/sources/upload", upload.single("file"), (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const file = req.file;
  if (!file) {
    res.status(400).json({ detail: "Please choose a file to upload." });
    return;
  }
  try {
    const parsed = extractUploadedFile(
      file.originalname || "Uploaded File",
      file.buffer,
      file.mimetype || ""
    );
    const finalTitle =
      String(req.body?.title || "").trim() || parsed.title;
    const source = {
      id: nextId("tutor_sources"),
      user_id: user.id,
      thread_id: req.body?.thread_id ? Number(req.body.thread_id) : null,
      assignment_id: null,
      title: finalTitle.slice(0, 120),
      source_type: parsed.source_type,
      source_url: "",
      mime_type: parsed.mime_type,
      content: parsed.content.slice(0, MAX_SOURCE_CHARS),
      created_at: new Date().toISOString(),
    };
    store.tutorSources.push(source);
    res.json({ source });
  } catch (err) {
    res.status(400).json({
      detail: err instanceof Error ? err.message : "Could not parse uploaded file.",
    });
  }
});

aiRouter.post("/sources/url", async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  try {
    const parsed = await extractUrlSource(String(req.body?.url || ""));
    const finalTitle =
      String(req.body?.title || "").trim() || parsed.title;
    const source = {
      id: nextId("tutor_sources"),
      user_id: user.id,
      thread_id: req.body?.thread_id ? Number(req.body.thread_id) : null,
      assignment_id: null,
      title: finalTitle.slice(0, 120),
      source_type: parsed.source_type,
      source_url: String(parsed.source_url || req.body?.url || "").slice(0, 500),
      mime_type: parsed.mime_type,
      content: parsed.content.slice(0, MAX_SOURCE_CHARS),
      created_at: new Date().toISOString(),
    };
    store.tutorSources.push(source);
    res.json({ source });
  } catch (err) {
    res.status(400).json({
      detail: err instanceof Error ? err.message : "Could not load URL source.",
    });
  }
});

aiRouter.post("/gdrive/files", async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  try {
    const files = await listGoogleDriveFiles(
      String(req.body?.access_token || ""),
      String(req.body?.query || "")
    );
    res.json({ files });
  } catch (err: any) {
    res
      .status(err?.status || 400)
      .json({ detail: err?.message || "Google Drive listing failed." });
  }
});

aiRouter.post("/sources/gdrive", async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  try {
    const parsed = await importGoogleDriveFile(
      String(req.body?.access_token || ""),
      String(req.body?.file_id || "")
    );
    const source = {
      id: nextId("tutor_sources"),
      user_id: user.id,
      thread_id: req.body?.thread_id ? Number(req.body.thread_id) : null,
      assignment_id: null,
      title: parsed.title.slice(0, 120),
      source_type: "gdrive",
      source_url: String(parsed.source_url || "").slice(0, 500),
      mime_type: parsed.mime_type,
      content: parsed.content.slice(0, MAX_SOURCE_CHARS),
      created_at: new Date().toISOString(),
    };
    store.tutorSources.push(source);
    res.json({ source });
  } catch (err: any) {
    res
      .status(err?.status || 400)
      .json({ detail: err?.message || "Google Drive import failed." });
  }
});

aiRouter.delete("/sources/:sourceId", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const sid = Number(req.params.sourceId);
  store.tutorSources = store.tutorSources.filter(
    (s) => !(s.id === sid && s.user_id === user.id)
  );
  res.json({ ok: true });
});

aiRouter.post("/chat", async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const body = req.body || {};
  let msg = String(body.message || "").trim();
  const imageBase64 = body.image_base64 ? String(body.image_base64) : null;
  if (!msg && !imageBase64) {
    res
      .status(400)
      .json({ detail: "Please enter a question or attach a photo." });
    return;
  }
  if (!msg) msg = "Please check my work in this photo step-by-step.";

  let tid: number | null = body.thread_id ? Number(body.thread_id) : null;
  let aid: number | null = body.assignment_id ? Number(body.assignment_id) : null;
  const studentClasses = getStudentClasses(user.id);

  let threadInfo =
    tid !== null
      ? store.studyThreads.find((t) => t.id === tid && t.user_id === user.id) ??
        null
      : null;

  if (threadInfo) {
    if (aid === null && threadInfo.assignment_id !== null) {
      aid = threadInfo.assignment_id;
    }
  } else if (aid === null) {
    const autoTitle = msg.slice(0, 64).trim() || "New Study Thread";
    const ident = identifyThreadTopic(autoTitle, studentClasses);
    tid = nextId("study_threads");
    threadInfo = {
      id: tid,
      user_id: user.id,
      title: autoTitle,
      ...ident,
      assignment_id: null,
      created_at: new Date().toISOString(),
    };
    store.studyThreads.push(threadInfo);
  }

  const history =
    tid !== null
      ? store.tutorMessages
          .filter((m) => m.user_id === user.id && m.thread_id === tid)
          .sort((a, b) => a.id - b.id)
      : aid !== null
        ? store.tutorMessages
            .filter((m) => m.user_id === user.id && m.assignment_id === aid)
            .sort((a, b) => a.id - b.id)
        : [];

  const userSources =
    tid !== null
      ? store.tutorSources
          .filter((s) => s.user_id === user.id && s.thread_id === tid)
          .sort((a, b) => b.id - a.id)
      : aid !== null
        ? store.tutorSources
            .filter((s) => s.user_id === user.id && s.assignment_id === aid)
            .sort((a, b) => b.id - a.id)
        : [];

  const selectedAssignment =
    aid !== null
      ? store.assignments.find((a) => a.id === aid && a.user_id === user.id) ??
        null
      : null;

  const studentAssignments = store.assignments
    .filter((a) => a.user_id === user.id && a.source !== "whatif")
    .sort((a, b) => b.id - a.id)
    .slice(0, 40);

  const studentAttendance = store.attendanceEvents
    .filter((a) => a.user_id === user.id)
    .sort((a, b) => b.event_date.localeCompare(a.event_date));

  let apSlug = threadInfo?.ap_slug || "";
  let apName = threadInfo?.detected_subject || "";
  if (!apSlug) {
    const ctxText = `${threadInfo?.title || ""} ${body.assignment_context || ""} ${msg}`;
    let apMatch = resolveApSubject(ctxText);
    if (!apMatch) {
      for (const cl of studentClasses) {
        if (cl.name && ctxText.toLowerCase().includes(cl.name.toLowerCase())) {
          apMatch = resolveApSubject(cl.name);
          if (apMatch) break;
        }
      }
    }
    if (apMatch) {
      [apSlug, apName] = apMatch;
      if (threadInfo && !threadInfo.ap_slug) {
        threadInfo.detected_subject = apName;
        threadInfo.ap_slug = apSlug;
      }
    }
  }

  const supabaseSources: Array<Record<string, unknown>> = [];
  if (apSlug) {
    const searchQ = `${threadInfo?.detected_unit || ""} ${msg}`.trim();
    const apHits = await searchApCedSources(apSlug, searchQ, 5);
    for (const s of apHits) {
      supabaseSources.push({
        title: String(s.title || apName || apSlug),
        source_type: "supabase_ap",
        content: String(s.content || "").slice(0, 4000),
      });
    }
  }

  const prevAssistant = [...history]
    .reverse()
    .find((m) => m.role === "assistant" && m.interaction_id);

  const savedMsg = imageBase64 ? `📷 [Photo attached] ${msg}` : msg;
  store.tutorMessages.push({
    id: nextId("tutor_messages"),
    user_id: user.id,
    thread_id: tid,
    assignment_id: aid,
    interaction_id: "",
    role: "user",
    content: savedMsg,
    created_at: new Date().toISOString(),
  });

  const result = await tutorProblemStep({
    studentMessage: msg,
    assignmentContext: String(body.assignment_context || threadInfo?.title || ""),
    actionType: String(body.action_type || "ask"),
    history,
    previousInteractionId: prevAssistant?.interaction_id || null,
    imageBase64,
    imageMime: String(body.image_mime || "image/png"),
    sources: userSources,
    supabaseSources,
    threadInfo,
    studentClasses,
    studentAssignments,
    selectedAssignment,
    studentAttendance,
  });

  store.tutorMessages.push({
    id: nextId("tutor_messages"),
    user_id: user.id,
    thread_id: tid,
    assignment_id: aid,
    interaction_id: result.interaction_id || "",
    role: "assistant",
    content: result.reply,
    created_at: new Date().toISOString(),
  });

  res.json({
    reply: result.reply,
    thread_id: tid,
    thread: threadInfo,
    action: result.action,
    interaction_id: result.interaction_id || "",
    live: Boolean(result.live),
    grounding_mode: result.grounding_mode,
    sources_used: result.sources_used,
    detected_subject: result.detected_subject,
    detected_unit: result.detected_unit,
  });
});

aiRouter.get("/recommendations", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const uid = user.id;

  const classes = store.classes.filter(
    (c) =>
      c.user_id === uid &&
      c.is_included &&
      !(c.name || "").toLowerCase().includes("advisory")
  );
  const assignments = store.assignments
    .filter((a) => a.user_id === uid && a.source !== "whatif")
    .sort((a, b) => b.id - a.id);

  const byClass = new Map<number, typeof assignments>();
  for (const a of assignments) {
    if (a.class_id !== null) {
      const list = byClass.get(a.class_id) ?? [];
      list.push(a);
      byClass.set(a.class_id, list);
    }
  }

  const recs: Array<Record<string, unknown>> = [];
  for (const cl of classes) {
    const apMatch = resolveApSubject(cl.name || "");
    if (!apMatch) continue;
    const [slug, apName] = apMatch;
    const cItems = byClass.get(cl.id) ?? [];

    let lowItem: [string, number] | null = null;
    let upcomingExam: [string, string] | null = null;

    for (const a of cItems) {
      const title = (a.title || "").replace(/\*+$/, "").trim();
      const lowT = title.toLowerCase();
      const cat = (a.category || "").toLowerCase();
      const pts = Number(a.total_points || 100) || 100;
      const pct = a.score !== null ? (a.score / pts) * 100 : null;
      if (
        !a.completed &&
        ["test", "exam", "quiz", "unit", "frq", "assessment"].some(
          (w) => lowT.includes(w) || cat.includes(w)
        )
      ) {
        if (!upcomingExam) upcomingExam = [title, a.due_date || ""];
      }
      if (pct !== null && pct < 90) {
        if (!lowItem || pct < lowItem[1]) {
          lowItem = [title, Math.round(pct * 10) / 10];
        }
      }
    }

    if (upcomingExam) {
      recs.push({
        course_name: cl.name,
        ap_slug: slug,
        ap_name: apName,
        topic: upcomingExam[0],
        reason: `Upcoming exam/assessment (${upcomingExam[1] || "soon"})`,
        recommended_mode: "set",
        priority: "high",
      });
    }
    if (lowItem) {
      recs.push({
        course_name: cl.name,
        ap_slug: slug,
        ap_name: apName,
        topic: lowItem[0],
        reason: `Score dip on '${lowItem[0]}' (${lowItem[1]}%)`,
        recommended_mode: ["frq", "essay", "lab", "response"].some((k) =>
          lowItem![0].toLowerCase().includes(k)
        )
          ? "frq"
          : "mcq",
        priority: lowItem[1] < 85 ? "high" : "medium",
      });
    } else if (cl.percent !== null && cl.percent < 93) {
      recs.push({
        course_name: cl.name,
        ap_slug: slug,
        ap_name: apName,
        topic: "Cumulative AP Unit Review",
        reason: `Current average ${cl.percent.toFixed(1)}% — boost assessment mastery`,
        recommended_mode: "mcq",
        priority: "medium",
      });
    }
  }

  res.json({ recommendations: recs.slice(0, 6) });
});

aiRouter.post("/quiz", async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const body = req.body || {};
  const course = String(body.course_name || "").trim();
  const topic = String(body.topic || "").trim();
  const difficulty = String(body.difficulty || "Standard").trim() || "Standard";
  const questionCount = Number(body.question_count ?? 5);
  const mode = String(body.mode || "mcq").trim().toLowerCase();

  const apMatch = resolveApSubject(course, topic);
  if (apMatch) {
    const [slug] = apMatch;
    let apRes = null;
    if (mode === "frq") {
      apRes = await fetchApFrq(slug, topic, difficulty);
    } else if (mode === "set") {
      apRes = await fetchApStimulusSet(
        slug,
        topic,
        Math.min(5, Math.max(2, questionCount)),
        difficulty
      );
    } else {
      apRes = await fetchApMcqs(slug, topic, questionCount, difficulty, true);
    }
    if (apRes) {
      res.json(apRes);
      return;
    }
  }

  const quiz = await generatePracticeQuiz({
    courseName: course,
    topic,
    difficulty,
    questionCount,
    model: String(body.model || DEFAULT_AI_MODEL),
  });
  res.json({ ...quiz, mode: "mcq", source: "gemini_direct" });
});

aiRouter.post("/quiz/submit", async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const result = await submitApMcqAttempt(
    String(req.body?.question_id || "").trim(),
    String(req.body?.selected_label || "").trim(),
    String(user.username || user.id)
  );
  if (!result) {
    res.json({ recorded: false });
    return;
  }
  res.json({ recorded: true, ...result });
});

aiRouter.post("/frq/grade", async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const result = await gradeApFrqAttempt({
    questionId: req.body?.question_id ?? null,
    frqItem: req.body?.frq ?? null,
    studentAnswers: req.body?.student_answers || {},
    studentId: String(user.username || user.id),
  });
  if (!result) {
    res
      .status(502)
      .json({ detail: "Could not reach AP FRQ rubric grader right now." });
    return;
  }
  res.json(result);
});

aiRouter.delete("/history", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const threadId = req.query.thread_id ? Number(req.query.thread_id) : null;
  const assignmentId = req.query.assignment_id
    ? Number(req.query.assignment_id)
    : null;

  if (threadId !== null) {
    store.tutorMessages = store.tutorMessages.filter(
      (m) => !(m.user_id === user.id && m.thread_id === threadId)
    );
  } else if (assignmentId !== null) {
    store.tutorMessages = store.tutorMessages.filter(
      (m) => !(m.user_id === user.id && m.assignment_id === assignmentId)
    );
  } else {
    store.tutorMessages = store.tutorMessages.filter(
      (m) =>
        !(m.user_id === user.id && m.thread_id === null && m.assignment_id === null)
    );
  }
  res.json({ ok: true });
});
