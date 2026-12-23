import path from "node:path";
import express from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import {
  clearSessionCookie,
  getSessionToken,
  requireUser,
  setSessionCookie,
} from "./server/auth.js";
import {
  APP_NAME,
  DEFAULT_HAC_URL,
  DEFAULT_SETTINGS,
  DIGEST_TOKEN,
} from "./server/config.js";
import { computeExactGpaSummary } from "./server/gpaClient.js";
import {
  createSessionToken,
  formatSyncTimestamp,
  seedDemoData,
  store,
  type UserRecord,
} from "./server/store.js";
import { gradesRouter } from "./server/routes/grades.js";
import { tasksRouter } from "./server/routes/tasks.js";
import { collegeRouter } from "./server/routes/college.js";
import { aiRouter } from "./server/routes/ai.js";

const FRONTEND_DIR = path.resolve(process.cwd(), "frontend");
const PORT = Number(process.env.PORT || 3000);
const HOST = "0.0.0.0";
const PREVIEW_API_TARGET = (
  process.env.PREVIEW_API_TARGET ?? "https://scholaraim-2r4kismoha-uc.a.run.app"
).replace(/\/+$/, "");

const app = express();
app.set("trust proxy", 1);

app.use(
  cors({
    origin: true,
    credentials: true,
  })
);

// Transparent preview proxy: forwards /api/* to the live backend on Cloud Run
// while preserving exact paths, payloads, and iframe-compatible session cookies.
if (PREVIEW_API_TARGET) {
  app.use("/api", async (req, res, next) => {
    if (req.path === "/health") return next();
    try {
      const targetUrl = `${PREVIEW_API_TARGET}${req.originalUrl}`;
      const skipReqHeaders = new Set([
        "host",
        "connection",
        "content-length",
        "transfer-encoding",
        "origin",
        "referer",
        "accept-encoding",
      ]);
      const fwdHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (skipReqHeaders.has(k.toLowerCase()) || v === undefined) continue;
        fwdHeaders[k] = Array.isArray(v) ? v.join(", ") : String(v);
      }

      let body: Buffer | undefined;
      if (req.method !== "GET" && req.method !== "HEAD") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        if (chunks.length > 0) {
          body = Buffer.concat(chunks);
        }
      }

      const upstream = await fetch(targetUrl, {
        method: req.method,
        headers: fwdHeaders,
        body: body ? new Uint8Array(body) : undefined,
        redirect: "manual",
      });

      const skipResHeaders = new Set([
        "transfer-encoding",
        "connection",
        "content-encoding",
        "content-length",
        "set-cookie",
      ]);
      upstream.headers.forEach((value, key) => {
        if (!skipResHeaders.has(key.toLowerCase())) {
          res.setHeader(key, value);
        }
      });

      const setCookies =
        typeof upstream.headers.getSetCookie === "function"
          ? upstream.headers.getSetCookie()
          : [];
      if (setCookies.length > 0) {
        const isHttps =
          req.secure ||
          String(req.headers["x-forwarded-proto"] || "")
            .toLowerCase()
            .includes("https");
        const rewritten = setCookies.map((c) => {
          let out = c.replace(/;\s*Domain=[^;]+/gi, "");
          if (isHttps) {
            if (/;\s*SameSite=[^;]+/i.test(out)) {
              out = out.replace(/;\s*SameSite=[^;]+/gi, "; SameSite=None");
            } else {
              out += "; SameSite=None";
            }
            if (!/;\s*Secure\b/i.test(out)) {
              out += "; Secure";
            }
          }
          return out;
        });
        res.setHeader("Set-Cookie", rewritten);
      }

      const resBuf = Buffer.from(await upstream.arrayBuffer());
      res.status(upstream.status).send(resBuf);
    } catch (err) {
      console.error("[preview-proxy] upstream error:", err);
      res
        .status(502)
        .json({ detail: "Unable to reach upstream ScholarAim API." });
    }
  });
}

app.use(cookieParser());
app.use(express.json({ limit: "20mb" }));

// Seed realistic Demo Student data on startup
seedDemoData();

// Force browsers to revalidate frontend JS/CSS/HTML and grades endpoints
app.use((req, res, next) => {
  const p = req.path;
  if (
    p === "/" ||
    p.endsWith(".js") ||
    p.endsWith(".css") ||
    p.endsWith(".html") ||
    p.startsWith("/api/grades")
  ) {
    res.setHeader(
      "Cache-Control",
      "no-store, no-cache, must-revalidate, max-age=0"
    );
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
  }
  next();
});

async function safeUserPayload(user: UserRecord) {
  const settings = { ...DEFAULT_SETTINGS, ...(user.settings || {}) };
  const classes = store.classes.filter(
    (c) =>
      c.user_id === user.id && !(c.name || "").toLowerCase().includes("advisory")
  );
  const transcript = store.transcriptCourses.filter(
    (t) => t.user_id === user.id
  );
  const assignments = store.assignments.filter((a) => a.user_id === user.id);

  const gpa = await computeExactGpaSummary(
    classes,
    transcript,
    Boolean(settings.count_ea_courses)
  );
  const upcomingCount = assignments.filter((a) => !a.completed).length;
  const missingCount = assignments.filter(
    (a) => a.is_missing && !a.completed
  ).length;

  return {
    id: user.id,
    username: user.username,
    name: user.name,
    role: user.role,
    grade_level: user.grade_level,
    school_name: user.school_name,
    is_demo: Boolean(user.is_demo),
    hac_connected: Boolean(user.hac_connected),
    hac_url: user.hac_url,
    canvas_connected: Boolean(user.canvas_connected),
    canvas_url: user.canvas_url,
    class_rank: user.class_rank,
    last_synced_at: user.last_synced_at,
    settings,
    summary: {
      weighted_gpa: gpa.weighted,
      unweighted_gpa: gpa.unweighted,
      credits: gpa.credits,
      class_count: classes.length,
      upcoming_count: upcomingCount,
      missing_count: missingCount,
    },
  };
}

// ---------- Core API Routes ----------

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", app_name: APP_NAME });
});

app.get("/api/config", (_req, res) => {
  res.json({
    app_name: APP_NAME,
    default_hac_url: DEFAULT_HAC_URL,
    default_settings: DEFAULT_SETTINGS,
  });
});

app.post("/api/auth/demo-login", async (req, res) => {
  const user = seedDemoData();
  const token = createSessionToken(user.id, true);
  setSessionCookie(req, res, token, true);
  res.json(await safeUserPayload(user));
});

app.post("/api/auth/hac-login", (_req, res) => {
  res.status(401).json({
    detail:
      "Live district HAC authentication is unavailable in this preview container. Click 'Try Demo Student (Sample Data)' below to explore all features!",
  });
});

app.post("/api/auth/logout", (req, res) => {
  const token = getSessionToken(req);
  if (token) store.sessions.delete(token);
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

app.get("/api/me", async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  res.json(await safeUserPayload(user));
});

app.put("/api/settings", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const incoming =
    req.body?.settings && typeof req.body.settings === "object"
      ? req.body.settings
      : {};
  user.settings = { ...DEFAULT_SETTINGS, ...(user.settings || {}), ...incoming };
  res.json({ settings: user.settings });
});

app.post("/api/integrations/canvas", async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const canvasUrl = String(req.body?.canvas_url || "")
    .trim()
    .replace(/\/+$/, "");
  const token = String(req.body?.canvas_token || "").trim();
  if (!canvasUrl || !token) {
    res
      .status(400)
      .json({ detail: "Canvas URL and Access Token are required." });
    return;
  }

  let verifiedName: string | null = null;
  if (!user.is_demo) {
    try {
      const resp = await fetch(`${canvasUrl}/api/v1/users/self`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (resp.status === 401) {
        res.status(401).json({ detail: "Canvas rejected that Access Token." });
        return;
      }
      if (resp.ok) {
        const data = (await resp.json()) as { name?: string };
        verifiedName = data.name || null;
      }
    } catch (err) {
      res.status(400).json({
        detail: `Could not reach Canvas URL: ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }
  }

  user.canvas_connected = 1;
  user.canvas_url = canvasUrl;
  user.canvas_token = token;
  if (
    verifiedName &&
    (!user.name || user.name === user.username || /^\d+$/.test(user.name))
  ) {
    user.name = verifiedName;
  }

  res.json({
    canvas_connected: true,
    canvas_url: canvasUrl,
    verified_name: verifiedName,
  });
});

app.post("/api/hac/resync", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (user.is_demo) {
    const nowStr = formatSyncTimestamp();
    user.last_synced_at = nowStr;
    res.json({
      synced_at: nowStr,
      is_demo: true,
      synced_classes: 8,
      synced_assignments: 0,
      synced_attendance: 3,
    });
    return;
  }
  res.status(501).json({
    detail: "Live HAC resync is only supported in full district deployment.",
  });
});

app.post("/api/hac/refresh", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const nowStr = formatSyncTimestamp();
  user.last_synced_at = nowStr;
  res.json({
    ok: true,
    synced_at: nowStr,
    is_demo: Boolean(user.is_demo),
    needs_reauth: false,
  });
});

app.post("/api/privacy/clear-cache", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  store.gpaScenarios = store.gpaScenarios.filter((s) => s.user_id !== user.id);
  res.json({ ok: true });
});

app.delete("/api/privacy/delete-data", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (user.is_demo) {
    user.settings = { ...DEFAULT_SETTINGS };
    user.canvas_connected = 0;
    user.canvas_url = "";
    user.canvas_token = "";
    for (const [tok, sess] of store.sessions.entries()) {
      if (sess.user_id === user.id) store.sessions.delete(tok);
    }
  } else {
    store.users = store.users.filter((u) => u.id !== user.id);
  }
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

app.post("/api/digest/run", (req, res) => {
  const hdrToken = String(req.headers["x-digest-token"] || "");
  if (!DIGEST_TOKEN || hdrToken !== DIGEST_TOKEN) {
    res.status(401).json({ detail: "Valid X-Digest-Token header required." });
    return;
  }
  res.json({ ok: true, status: "digest_skipped_in_preview" });
});

// Mount feature routers
app.use("/api", gradesRouter);
app.use("/api/tasks", tasksRouter);
app.use("/api/college", collegeRouter);
app.use("/api/ai", aiRouter);

// SVG Favicon
const FAVICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
  '<rect width="64" height="64" rx="16" fill="#4f46e5"/>' +
  '<text x="32" y="43" text-anchor="middle" font-family="system-ui,sans-serif" ' +
  'font-size="34" font-weight="800" fill="#ffffff">S</text></svg>';

app.get("/favicon.ico", (_req, res) => {
  res.type("image/svg+xml").send(FAVICON_SVG);
});

// Static Frontend
app.get("/", (_req, res) => {
  res.sendFile(path.join(FRONTEND_DIR, "index.html"));
});
app.use(express.static(FRONTEND_DIR));

app.listen(PORT, HOST, () => {
  console.log(`${APP_NAME} Node.js server listening on http://${HOST}:${PORT}`);
});
