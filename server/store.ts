import crypto from "node:crypto";
import {
  DEFAULT_SETTINGS,
  SESSION_SECRET,
  UserSettings,
  letterFromPercent,
} from "./config.js";

export interface UserRecord {
  id: number;
  username: string;
  name: string;
  role: string;
  grade_level: number;
  school_name: string;
  is_demo: number;
  hac_connected: number;
  hac_url: string;
  canvas_connected: number;
  canvas_url: string;
  canvas_token: string;
  class_rank: string;
  official_gpa: string | null;
  settings: UserSettings;
  last_synced_at: string;
  created_at: string;
}

export interface SessionRecord {
  token: string;
  user_id: number;
  remember_me: number;
  hac_cred_enc: string | null;
  created_at: string;
}

export interface ClassRecord {
  id: number;
  user_id: number;
  course_code: string;
  name: string;
  teacher_name: string;
  teacher_email: string;
  room: string;
  period: string;
  day_type: string;
  semester: string;
  tier: string;
  credits: number;
  q1: number | null;
  q2: number | null;
  q3: number | null;
  q4: number | null;
  percent: number | null;
  letter_grade: string;
  is_included: number;
}

export interface AssignmentRecord {
  id: number;
  user_id: number;
  class_id: number | null;
  title: string;
  category: string;
  score: number | null;
  total_points: number;
  due_date: string;
  completed: number;
  is_missing: number;
  source: string;
  posted_at: string;
}

export interface TranscriptRecord {
  id: number;
  user_id: number;
  school_year: string;
  grade_level: string;
  course_code: string;
  name: string;
  tier: string;
  sem1: number | null;
  sem2: number | null;
  final_grade: number | null;
  credits: number;
  is_ea: number;
  is_included: number;
}

export interface InterimRecord {
  id: number;
  user_id: number;
  report_date: string;
  period: string;
  course_name: string;
  teacher_name: string;
  room: string;
  progress_grade: string;
}

export interface AttendanceRecord {
  id: number;
  user_id: number;
  event_date: string;
  day_label: string;
  details: string;
  category: string;
}

export interface GpaScenarioRecord {
  id: number;
  user_id: number;
  name: string;
  overrides_json: string;
  created_at: string;
}

export interface CollegePlanRecord {
  id: number;
  user_id: number;
  target_college: string;
  endorsement: string;
}

export interface CollegeCourseRecord {
  id: number;
  plan_id: number;
  subject_area: string;
  grade_level: number;
  course_code: string;
  course_name: string;
  tier: string;
  credits: number;
  status: string;
  source: string;
}

export interface ActivityRecord {
  id: number;
  plan_id: number;
  name: string;
  role: string;
  category: string;
  hours_per_week: number;
  days_json: string;
  color: string;
}

export interface WeeklyScheduleRecord {
  id: number;
  plan_id: number;
  day_of_week: string;
  title: string;
  time_str: string;
  category: string;
}

export interface CollegeTipRecord {
  id: number;
  plan_id: number;
  do_tips_json: string;
  skip_tips_json: string;
  generated_at: string;
}

export interface StudyThreadRecord {
  id: number;
  user_id: number;
  title: string;
  detected_subject: string;
  detected_unit: string;
  ap_slug: string;
  assignment_id: number | null;
  created_at: string;
}

export interface TutorMessageRecord {
  id: number;
  user_id: number;
  thread_id: number | null;
  assignment_id: number | null;
  interaction_id: string;
  role: string;
  content: string;
  created_at: string;
}

export interface TutorSourceRecord {
  id: number;
  user_id: number;
  thread_id: number | null;
  assignment_id: number | null;
  title: string;
  source_type: string;
  source_url: string;
  mime_type: string;
  content: string;
  created_at: string;
}

// In-memory store (ephemeral in AI Studio preview container)
export const store = {
  users: [] as UserRecord[],
  sessions: new Map<string, SessionRecord>(),
  classes: [] as ClassRecord[],
  assignments: [] as AssignmentRecord[],
  transcriptCourses: [] as TranscriptRecord[],
  interimProgress: [] as InterimRecord[],
  attendanceEvents: [] as AttendanceRecord[],
  gpaScenarios: [] as GpaScenarioRecord[],
  collegePlans: [] as CollegePlanRecord[],
  collegeCourses: [] as CollegeCourseRecord[],
  activities: [] as ActivityRecord[],
  weeklySchedule: [] as WeeklyScheduleRecord[],
  collegeTips: [] as CollegeTipRecord[],
  studyThreads: [] as StudyThreadRecord[],
  tutorMessages: [] as TutorMessageRecord[],
  tutorSources: [] as TutorSourceRecord[],
};

const seq: Record<string, number> = {};
export function nextId(table: string): number {
  seq[table] = (seq[table] || 0) + 1;
  return seq[table];
}

export function formatSyncTimestamp(date = new Date()): string {
  const months = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
  ];
  const mon = months[date.getMonth()];
  const day = String(date.getDate()).padStart(2, "0");
  let hr = date.getHours();
  const ampm = hr >= 12 ? "PM" : "AM";
  hr = hr % 12;
  if (hr === 0) hr = 12;
  const min = String(date.getMinutes()).padStart(2, "0");
  return `${mon} ${day}, ${String(hr).padStart(2, "0")}:${min} ${ampm}`;
}

function deriveKey(): Buffer {
  return crypto.createHash("sha256").update(SESSION_SECRET).digest();
}

export function encryptHacPassword(password?: string | null): string | null {
  if (!password) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", deriveKey(), iv);
  const encrypted = Buffer.concat([
    cipher.update(password, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString("base64");
}

export function decryptHacPassword(enc?: string | null): string | null {
  if (!enc) return null;
  try {
    const raw = Buffer.from(enc, "base64");
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const data = raw.subarray(28);
    const decipher = crypto.createDecipheriv("aes-256-gcm", deriveKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString(
      "utf8"
    );
  } catch {
    return null;
  }
}

export function createSessionToken(
  userId: number,
  rememberMe = false,
  hacPassword?: string | null
): string {
  const token = crypto.randomBytes(32).toString("base64url");
  store.sessions.set(token, {
    token,
    user_id: userId,
    remember_me: rememberMe ? 1 : 0,
    hac_cred_enc: encryptHacPassword(hacPassword),
    created_at: new Date().toISOString(),
  });
  return token;
}

export function getUserBySession(token?: string | null): UserRecord | null {
  if (!token) return null;
  const sess = store.sessions.get(token);
  if (!sess) return null;
  return store.users.find((u) => u.id === sess.user_id) ?? null;
}

export function seedDemoData(): UserRecord {
  const existing = store.users.find((u) => u.username === "demo_student");
  if (existing) return existing;

  const nowStr = formatSyncTimestamp();
  const userId = nextId("users");
  const demoUser: UserRecord = {
    id: userId,
    username: "demo_student",
    name: "Maya Patel",
    role: "student",
    grade_level: 10,
    school_name: "Panther Creek High School",
    is_demo: 1,
    hac_connected: 1,
    hac_url: "https://hac.friscoisd.org",
    canvas_connected: 0,
    canvas_url: "",
    canvas_token: "",
    class_rank: "38 of 512 (Top 8%)",
    official_gpa: null,
    settings: { ...DEFAULT_SETTINGS },
    last_synced_at: nowStr,
    created_at: new Date().toISOString(),
  };
  store.users.push(demoUser);

  const sampleClasses: Array<
    [
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      number,
      number,
      number,
    ]
  > = [
    ["SCI24300Y", "AP Chemistry", "Marcus Vance", "vancem@friscoisd.org", "B218", "1", "B", "S1", "AP", 1.0, 86.4, 91.8],
    ["MTH12200Y", "Algebra II Advanced", "Elena Morales", "moralese@friscoisd.org", "B204", "2", "B", "S1", "Adv", 1.0, 94.2, 89.6],
    ["SST22300Y", "AP World History", "Nathan Brooks", "brooksn@friscoisd.org", "B122", "3", "B", "S1", "AP", 1.0, 92.5, 95.4],
    ["FLG23200Y", "Spanish 3 Advanced", "Sofia Delgado", "delgados@friscoisd.org", "C115", "4", "B", "S1", "Adv", 1.0, 88.7, 93.1],
    ["ELA12200Y", "English II Advanced", "Claire Bennett", "bennettc@friscoisd.org", "B314", "1", "A", "S1", "Adv", 1.0, 91.3, 94.8],
    ["TEC21300Y", "AP Computer Science A", "Devin Patel", "pateld@friscoisd.org", "B258", "2", "A", "S1", "AP", 1.0, 96.8, 98.2],
    ["SST45500Y", "AP Psychology with Social Studies Research", "Hannah Cho", "choh@friscoisd.org", "B130", "3", "A", "S1", "AP", 1.0, 83.5, 87.9],
    ["FNA12102Y", "Art II Ceramics", "Jordan Reyes", "reyesj@friscoisd.org", "F108", "4", "A", "S1", "Reg", 1.0, 98.5, 96.2],
  ];

  const classIds = new Map<string, number>();
  for (const [code, name, tName, tEmail, room, period, day, sem, tier, credits, q1, q2] of sampleClasses) {
    const cid = nextId("classes");
    store.classes.push({
      id: cid,
      user_id: userId,
      course_code: code,
      name,
      teacher_name: tName,
      teacher_email: tEmail,
      room,
      period,
      day_type: day,
      semester: sem,
      tier,
      credits,
      q1,
      q2,
      q3: null,
      q4: null,
      percent: q2,
      letter_grade: letterFromPercent(q2),
      is_included: 1,
    });
    classIds.set(name, cid);
  }

  // Build assignment dates near current date so Recently Posted & This Week always feel alive
  const today = new Date();
  const isoOffset = (deltaDays: number) => {
    const d = new Date(today);
    d.setDate(d.getDate() + deltaDays);
    return d.toISOString().slice(0, 10);
  };
  const shortDateOffset = (deltaDays: number) => {
    const d = new Date(today);
    d.setDate(d.getDate() + deltaDays);
    return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`;
  };

  const sampleAssignments: Array<
    [number | null, string, string, number | null, number, string, number, number, string, string]
  > = [
    [classIds.get("AP Chemistry") ?? null, "Unit 4 Chemical Reactions Quiz", "Progress", 84.0, 100.0, isoOffset(-2), 1, 0, "hac", shortDateOffset(-2)],
    [classIds.get("AP Chemistry") ?? null, "Stoichiometry & Limiting Reactants Lab", "Assessments", 92.0, 100.0, isoOffset(-4), 1, 0, "hac", shortDateOffset(-4)],
    [classIds.get("AP World History") ?? null, "Unit 3 Land-Based Empires SAQ", "Assessments", 95.0, 100.0, isoOffset(-3), 1, 0, "hac", shortDateOffset(-3)],
    [classIds.get("AP World History") ?? null, "DBQ Thesis & Document Analysis", "Progress", 96.0, 100.0, isoOffset(-1), 1, 0, "hac", shortDateOffset(-1)],
    [classIds.get("English II Advanced") ?? null, "Rhetorical Analysis Essay Draft", "Assessments", null, 100.0, isoOffset(2), 0, 0, "canvas", ""],
    [classIds.get("Algebra II Advanced") ?? null, "Quadratic Systems Problem Set 6", "Progress", null, 100.0, isoOffset(-1), 0, 1, "canvas", ""],
    [classIds.get("AP Computer Science A") ?? null, "ArrayList & Inheritance Lab", "Assessments", 98.0, 100.0, isoOffset(-5), 1, 0, "hac", shortDateOffset(-5)],
    [classIds.get("AP Psychology with Social Studies Research") ?? null, "Unit 3 Sensation & Perception Study Guide", "Progress", null, 100.0, isoOffset(3), 0, 0, "manual", ""],
    [classIds.get("Spanish 3 Advanced") ?? null, "Subjunctive Mood Oral Presentation", "Assessments", 93.0, 100.0, isoOffset(-2), 1, 0, "hac", shortDateOffset(-2)],
    [classIds.get("Art II Ceramics") ?? null, "Wheel-Thrown Vessel Glaze Critique", "Assessments", 97.0, 100.0, isoOffset(-4), 1, 0, "hac", shortDateOffset(-4)],
  ];

  for (const [cid, title, cat, score, total, due, comp, missing, src, posted] of sampleAssignments) {
    store.assignments.push({
      id: nextId("assignments"),
      user_id: userId,
      class_id: cid,
      title,
      category: cat,
      score,
      total_points: total,
      due_date: due,
      completed: comp,
      is_missing: missing,
      source: src,
      posted_at: posted,
    });
  }

  const transcriptRows: Array<
    [string, string, string, string, string, number | null, number | null, number | null, number, number, number]
  > = [
    ["2025-2026", "Grade 08", "03100500", "Algebra 1 Adv HS", "Adv", 98.0, 98.0, 98.0, 1.0, 0, 1],
    ["2025-2026", "Grade 08", "03810100", "Health Education", "Reg", null, 100.0, 100.0, 0.5, 0, 1],
    ["2025-2026", "Grade 08", "PES00051", "Lifetime Fit Wellness", "Reg", 98.0, 97.0, 97.5, 1.0, 0, 1],
    ["2025-2026", "Grade 08", "03996000", "Other Foreign Lang 4", "Reg", null, 91.0, 91.0, 1.0, 1, 0],
  ];

  for (const [yr, gl, code, name, tier, s1, s2, fin, cr, ea, inc] of transcriptRows) {
    store.transcriptCourses.push({
      id: nextId("transcript_courses"),
      user_id: userId,
      school_year: yr,
      grade_level: gl,
      course_code: code,
      name,
      tier,
      sem1: s1,
      sem2: s2,
      final_grade: fin,
      credits: cr,
      is_ea: ea,
      is_included: inc,
    });
  }

  for (const [dt, mult] of [["09/18/2026", -1], ["10/30/2026", 0], ["11/20/2026", 1]] as const) {
    for (const [, name, tName, , room, period, , , , , q1, q2] of sampleClasses) {
      const val = Math.min(100, Math.trunc((q2 || q1 || 95) + mult));
      store.interimProgress.push({
        id: nextId("interim_progress"),
        user_id: userId,
        report_date: dt,
        period,
        course_name: name,
        teacher_name: tName,
        room,
        progress_grade: String(val),
      });
    }
  }

  const attendanceEvents: Array<[string, string, string, string, string, string]> = [
    ["2026-12-02", "Wed", "All Periods Absent · Excused Illness", "Excused Absence", "all", "yellow"],
    ["2026-11-12", "Thu", "Period 4 · Leaving Early 4:01 PM · Medical", "Leaving Early", "4", "brown"],
    ["2026-10-15", "Thu", "Period 1 · Tardy 9:05 AM", "Tardy", "1", "blue"],
  ];

  for (const [edate, dlabel, det, cat, periods, col] of attendanceEvents) {
    store.attendanceEvents.push({
      id: nextId("attendance_events"),
      user_id: userId,
      event_date: edate,
      day_label: dlabel,
      details: `${det} [periods:${periods},color:${col}]`,
      category: cat,
    });
  }

  const planId = nextId("college_plans");
  store.collegePlans.push({
    id: planId,
    user_id: userId,
    target_college: "UT Austin",
    endorsement: "STEM & Multidisciplinary",
  });

  const planCourses: Array<[string, number, string, string, string, number, string]> = [
    ["Mathematics", 8, "MTH11100HY", "Algebra 1 Adv HS", "Adv", 1.0, "completed"],
    ["Mathematics", 9, "MTH23200Y", "Geometry Advanced", "Adv", 1.0, "completed"],
    ["Mathematics", 10, "MTH12200Y", "Algebra II Advanced", "Adv", 1.0, "in_progress"],
    ["Mathematics", 11, "MTH34300Y", "AP Pre Calculus", "AP", 1.0, "planned"],
    ["Mathematics", 12, "MTH45305Y", "AP Calculus BC", "AP", 1.0, "planned"],
    ["Science", 9, "SCI11200Y", "Biology Advanced", "Adv", 1.0, "completed"],
    ["Science", 10, "SCI24300Y", "AP Chemistry", "AP", 1.0, "in_progress"],
    ["Science", 11, "SCI34400Y", "AP Physics 1", "AP", 1.0, "planned"],
    ["Language Arts", 9, "ELA11200Y", "English I Advanced", "Adv", 1.0, "completed"],
    ["Language Arts", 10, "ELA12200Y", "English II Advanced", "Adv", 1.0, "in_progress"],
    ["Social Studies", 9, "SST11500Y", "AP Human Geography", "AP", 1.0, "completed"],
    ["Social Studies", 10, "SST22300Y", "AP World History", "AP", 1.0, "in_progress"],
    ["World Languages", 8, "03996000", "Other Foreign Lang 4", "Reg", 1.0, "completed"],
    ["World Languages", 10, "FLG23200Y", "Spanish 3 Advanced", "Adv", 1.0, "in_progress"],
    ["Technology", 10, "TEC21300Y", "AP Computer Science A", "AP", 1.0, "in_progress"],
    ["Electives", 10, "SST45500Y", "AP Psychology with Social Studies Research", "AP", 1.0, "in_progress"],
    ["Fine Arts", 10, "FNA12102Y", "Art II Ceramics", "Reg", 1.0, "in_progress"],
  ];

  for (const [subj, gl, code, cname, tier, cr, st] of planCourses) {
    store.collegeCourses.push({
      id: nextId("college_courses"),
      plan_id: planId,
      subject_area: subj,
      grade_level: gl,
      course_code: code,
      course_name: cname,
      tier,
      credits: cr,
      status: st,
      source: "manual",
    });
  }

  const activities: Array<[string, string, string, number, string[], string]> = [
    ["Robotics Club", "Build Lead", "STEM", 5.0, ["M", "W"], "indigo"],
    ["Peer Tutoring & Volunteering", "Math Tutor", "Service", 2.0, ["T", "Th"], "amber"],
    ["Debate Practice", "Varsity Debater", "Club", 4.0, ["Th", "F"], "indigo"],
  ];

  for (const [aname, role, category, hrs, days, col] of activities) {
    store.activities.push({
      id: nextId("activities"),
      plan_id: planId,
      name: aname,
      role,
      category,
      hours_per_week: hrs,
      days_json: JSON.stringify(days),
      color: col,
    });
  }

  return demoUser;
}
