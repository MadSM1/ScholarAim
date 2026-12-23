import { Router } from "express";
import { requireUser } from "../auth.js";
import { nextId, store } from "../store.js";

export const tasksRouter = Router();

function normDateIso(raw?: string | null): string {
  if (!raw) return "";
  const text = raw.trim().split(" ")[0];
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const m = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (m) {
    let yr = Number(m[3]);
    if (yr < 100) yr += 2000;
    return `${yr}-${String(Number(m[1])).padStart(2, "0")}-${String(Number(m[2])).padStart(2, "0")}`;
  }
  return text;
}

function normTitle(title?: string | null): string {
  return (title || "")
    .toLowerCase()
    .replace(/\*/g, "")
    .replace(/[^a-z0-9\s]/g, "")
    .trim();
}

function formatDateIso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

tasksRouter.get("/", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const uid = user.id;

  const classes = store.classes.filter(
    (c) => c.user_id === uid && !(c.name || "").toLowerCase().includes("advisory")
  );
  const rawAssignments = store.assignments
    .filter((a) => a.user_id === uid)
    .sort((a, b) => {
      const cmp = (a.due_date || "").localeCompare(b.due_date || "");
      return cmp !== 0 ? cmp : b.id - a.id;
    });

  const classLookup = new Map(classes.map((c) => [c.id, c]));
  const today = new Date();
  const todayStr = formatDateIso(today);

  const gradedHacTitles = new Set<string>();
  for (const a of rawAssignments) {
    if (a.source === "hac" && a.score !== null) {
      const nt = normTitle(a.title);
      if (nt) gradedHacTitles.add(nt);
    }
  }

  const assignments = rawAssignments.map((orig) => {
    const a: Record<string, any> = { ...orig };
    a.class_name =
      (orig.class_id && classLookup.get(orig.class_id)?.name) || "General";
    const isoDue = normDateIso(orig.due_date);
    a.due_date_iso = isoDue;

    let hasHacGrade = orig.score !== null;
    if (!hasHacGrade && orig.source !== "hac") {
      const nt = normTitle(orig.title);
      if (
        nt &&
        [...gradedHacTitles].some(
          (ht) => ht.length >= 5 && (nt === ht || nt.includes(ht) || ht.includes(nt))
        )
      ) {
        hasHacGrade = true;
      }
    }

    if (hasHacGrade) {
      a.completed = 1;
      a.is_missing = 0;
      a.is_overdue = false;
    } else if (orig.is_missing) {
      a.completed = 0;
      a.is_overdue = true;
    } else if (isoDue && isoDue < todayStr) {
      a.completed = 1;
      a.is_overdue = false;
    } else {
      a.is_overdue = false;
    }
    return a;
  });

  // 7-Day Mon-Sun Agenda
  const monday = new Date(today);
  const dayOfWeek = today.getDay(); // 0=Sun, 1=Mon
  const diffToMon = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  monday.setDate(today.getDate() + diffToMon);

  const daysLabels = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const months = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
  ];
  const agenda = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    const dayStr = formatDateIso(d);
    const dayFormatted = `${months[d.getMonth()]} ${String(d.getDate()).padStart(2, "0")}`;
    agenda.push({
      day_name: daysLabels[i],
      date_str: dayStr,
      display: `${daysLabels[i]} ${dayFormatted}`,
      is_today: dayStr === todayStr,
      tasks: assignments.filter((a) => a.due_date_iso === dayStr),
    });
  }

  const thisWeekStart = formatDateIso(monday);
  const friday = new Date(monday);
  friday.setDate(monday.getDate() + 4);
  const thisWeekEnd = formatDateIso(friday);

  const thisWeek = assignments.filter(
    (a) =>
      a.due_date_iso &&
      a.due_date_iso >= thisWeekStart &&
      a.due_date_iso <= thisWeekEnd
  );

  res.json({
    upcoming_tasks: assignments.filter((a) => !a.completed),
    completed_tasks: assignments.filter((a) => a.completed),
    all_tasks: assignments,
    agenda,
    this_week: thisWeek,
    classes,
    canvas_connected: Boolean(user.canvas_connected),
    last_synced_at: user.last_synced_at,
  });
});

tasksRouter.post("/", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const body = req.body || {};
  const title = String(body.title || "").trim();
  if (!title) {
    res.status(400).json({ detail: "Task title is required." });
    return;
  }
  const id = nextId("assignments");
  store.assignments.push({
    id,
    user_id: user.id,
    class_id: body.class_id ? Number(body.class_id) : null,
    title,
    category: String(body.category || "Homework"),
    score: null,
    total_points: Number(body.total_points ?? 100),
    due_date: String(body.due_date || ""),
    completed: 0,
    is_missing: 0,
    source: "manual",
    posted_at: "Today",
  });
  res.json({ id, title });
});

tasksRouter.patch("/:taskId/toggle", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const tid = Number(req.params.taskId);
  const task = store.assignments.find(
    (a) => a.id === tid && a.user_id === user.id
  );
  if (!task) {
    res.status(404).json({ detail: "Task not found." });
    return;
  }
  const completed = Boolean(req.body?.completed);
  task.completed = completed ? 1 : 0;
  if (completed) task.is_missing = 0;
  res.json({ ok: true, completed });
});

tasksRouter.post("/canvas/sync", async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const uid = user.id;

  if (user.is_demo || !user.canvas_token) {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    store.assignments.push({
      id: nextId("assignments"),
      user_id: uid,
      class_id: null,
      title: "Canvas Quiz 4: Biomolecules Review",
      category: "Progress",
      score: null,
      total_points: 100,
      due_date: formatDateIso(tomorrow),
      completed: 0,
      is_missing: 0,
      source: "canvas",
      posted_at: "Synced from Canvas",
    });
    res.json({
      synced: 1,
      message: "Demo Canvas sync complete (added upcoming Canvas quiz).",
    });
    return;
  }

  const canvasUrl = user.canvas_url.replace(/\/+$/, "");
  let syncedCount = 0;
  try {
    const resp = await fetch(`${canvasUrl}/api/v1/users/self/upcoming_events`, {
      headers: { Authorization: `Bearer ${user.canvas_token}` },
    });
    if (resp.ok) {
      const events = (await resp.json()) as Array<Record<string, any>>;
      for (const ev of events) {
        const title = String(ev.title || "Canvas Assignment");
        const dueAt = String(ev.start_at || "").slice(0, 10);
        const exists = store.assignments.some(
          (a) => a.user_id === uid && a.title === title
        );
        if (!exists) {
          store.assignments.push({
            id: nextId("assignments"),
            user_id: uid,
            class_id: null,
            title,
            category: "Assessments",
            score: null,
            total_points: 100,
            due_date: dueAt,
            completed: 0,
            is_missing: 0,
            source: "canvas",
            posted_at: "Synced from Canvas",
          });
          syncedCount++;
        }
      }
    }
  } catch (err) {
    res.status(400).json({
      detail: `Canvas sync failed: ${err instanceof Error ? err.message : String(err)}`,
    });
    return;
  }

  res.json({
    synced: syncedCount,
    message: `Synced ${syncedCount} assignments from Canvas.`,
  });
});
