/**
 * ScholarAim — Frontend Core (Phase 1)
 * Handles authentication (HAC + Demo Student), theme engine & customizer,
 * 5-tab mobile/desktop navigation, HAC/Canvas connect modal, and Guides.
 */

const state = {
  appName: "ScholarAim",
  user: null,
  activeTab: "home",
  settings: {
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
  },
};

const THEME_PRESETS = [
  { id: "light", label: "Light", swatch: "#f8fafc" },
  { id: "dark", label: "Dark", swatch: "#080c16" },
  { id: "galaxy", label: "Galaxy", swatch: "#1e1646" },
  { id: "aurora", label: "Aurora", swatch: "#0a3630" },
  { id: "neon", label: "Neon", swatch: "#260f3d" },
  { id: "ember", label: "Ember", swatch: "#36180f" },
  { id: "tide", label: "Tide", swatch: "#dff0fa" },
  { id: "custom", label: "Custom", swatch: "linear-gradient(135deg,#4f46e5,#f59e0b)" },
];

const ACCENT_SWATCHES = [
  "#4f46e5", // Indigo (default)
  "#2563eb", // Blue
  "#7c3aed", // Violet
  "#db2777", // Pink
  "#ea580c", // Orange
  "#d97706", // Amber
  "#16a34a", // Emerald
  "#0891b2", // Cyan
];

// ---------- API Helper ----------
async function api(path, options = {}) {
  const res = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || "Request failed");
  }
  return data;
}

// ---------- Theme & Layout Engine ----------
function hexToRgba(hex, alpha) {
  const clean = (hex || "#4f46e5").replace("#", "");
  if (clean.length !== 6) return `rgba(79, 70, 229, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function applyThemeAndSettings(settings) {
  state.settings = { ...state.settings, ...settings };
  const s = state.settings;
  const root = document.documentElement;

  root.setAttribute("data-theme", s.theme || "light");
  root.style.setProperty("--accent", s.accent || "#4f46e5");
  root.style.setProperty("--accent-soft", hexToRgba(s.accent || "#4f46e5", 0.14));
  root.style.setProperty("--accent-secondary", s.accent_secondary || "#f59e0b");

  // Apply user's custom palette when "custom" theme is active
  if (s.theme === "custom") {
    root.style.setProperty("--bg", s.custom_bg || "#f8fafc");
    root.style.setProperty("--surface", s.custom_surface || "#ffffff");
    root.style.setProperty("--surface-muted", hexToRgba(s.accent || "#4f46e5", 0.08));
    root.style.setProperty("--text", s.custom_text || "#0f172a");
    root.style.setProperty("--text-muted", hexToRgba(s.custom_text || "#0f172a", 0.65));
    root.style.setProperty("--border", hexToRgba(s.custom_text || "#0f172a", 0.15));
  } else {
    root.style.removeProperty("--bg");
    root.style.removeProperty("--surface");
    root.style.removeProperty("--surface-muted");
    root.style.removeProperty("--text");
    root.style.removeProperty("--text-muted");
    root.style.removeProperty("--border");
  }

  document.body.classList.toggle("reduce-motion", Boolean(s.reduce_motion));
  document.body.classList.toggle("reduce-blur", Boolean(s.reduce_blur));
  document.body.classList.toggle("blur-grades-on", Boolean(s.blur_grades));
  syncBlurGradesButtons();

  // Optional desktop left sidebar toggle
  const sidebar = document.getElementById("left-sidebar");
  const desktopNav = document.querySelector(".desktop-nav");
  if (sidebar && desktopNav) {
    sidebar.classList.toggle("hidden", !s.sidebar_nav);
    desktopNav.classList.toggle("hidden", Boolean(s.sidebar_nav));
  }

  localStorage.setItem("scholaraim_settings", JSON.stringify(s));
}

function syncBlurGradesButtons() {
  const on = Boolean(state.settings.blur_grades);
  document.querySelectorAll("[data-blur-grades-btn]").forEach((btn) => {
    btn.setAttribute("aria-pressed", String(on));
    btn.classList.toggle("btn-blur-active", on);
    btn.textContent = on ? "🙈 Blur Grades: On" : "👁️ Blur Grades";
  });
  document.querySelectorAll('[data-setting-toggle="blur_grades"]').forEach((chk) => {
    chk.checked = on;
  });
}

window.renderBlurGradesButton = function () {
  const on = Boolean(state.settings.blur_grades);
  return `<button type="button" class="btn btn-secondary btn-sm nowrap-meta ${on ? "btn-blur-active" : ""}" data-blur-grades-btn="1" aria-pressed="${on}" title="Blur all grades and GPAs until you hover over them" onclick="toggleBlurGrades()">${on ? "🙈 Blur Grades: On" : "👁️ Blur Grades"}</button>`;
};

window.toggleBlurGrades = async function () {
  const next = !Boolean(state.settings.blur_grades);
  await saveSettings({ blur_grades: next });
};

async function saveSettings(partial) {
  const next = { ...state.settings, ...partial };
  applyThemeAndSettings(next);
  if (state.user) {
    try {
      await api("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ settings: partial }),
      });
    } catch (err) {
      console.error("Settings sync failed:", err);
    }
  }
}

// ---------- Safe HTML Escaping ----------
function esc(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ---------- Built-in Guides Content ----------
const GUIDES = {
  faq: {
    title: "ScholarAim FAQ",
    html: `
      <h3>1. What is ${state.appName}?</h3>
      <p>An all-in-one high school student portal combining HAC grades, weighted/unweighted GPA, assignments, 4-year course planning, and an AI homework helper.</p>
      <h3>2. Is this affiliated with Frisco ISD?</h3>
      <p>No. This is an independent, unofficial student portal. Your HAC login is used only by your local server to fetch your grades.</p>
      <h3>3. What is Demo Student mode?</h3>
      <p>Demo Student loads realistic sample classes, assignments, transcript records, and a 4-year plan so you can test every feature safely before connecting a real account.</p>
      <h3>4. How does Canvas connect?</h3>
      <p>Generate a Personal Access Token in Canvas (Account → Settings → + New Access Token), paste your Canvas URL and token in the Connect modal, and click Save &amp; Sync.</p>
    `,
  },
  gpa: {
    title: "Frisco ISD GPA Guide",
    html: `
      <h3>Weighted Tier Scale</h3>
      <ul>
        <li><strong>AP / IB / Dual Credit (Tier 3):</strong> 6.0 max (100 = 6.0, -0.1 per point down to 70)</li>
        <li><strong>Advanced / GT / Honors (Tier 2):</strong> 5.5 max (100 = 5.5, -0.1 per point down to 70)</li>
        <li><strong>Regular (Tier 1):</strong> 5.0 max (100 = 5.0, -0.1 per point down to 70)</li>
      </ul>
      <h3>Unweighted 4.0 Scale</h3>
      <p>90–100 = 4.0 · 80–89 = 3.0 · 70–79 = 2.0 · Below 70 = 0.0.</p>
      <h3>Credit by Exam (EA)</h3>
      <p>By default, Credit-by-Exam courses are excluded from GPA unless you enable the EA toggle in Settings / GPA Calculator.</p>
    `,
  },
  hac: {
    title: "HAC Connection Guide",
    html: `
      <h3>How HAC Sign-In Works</h3>
      <p>Enter your HAC username and password on the login card. Your browser's password manager can save and autofill it automatically.</p>
      <h3>District URL</h3>
      <p>Frisco ISD (<code>https://hac.friscoisd.org</code>) is pre-filled by default. You can expand "District HAC URL" on the login screen to point to another compatible HAC district.</p>
    `,
  },
  privacy: {
    title: "Privacy & Security",
    html: `
      <h3>Your Credentials &amp; Data</h3>
      <ul>
        <li>ScholarAim is hosted on Google Cloud Run with Gemini &amp; AP Question Bank keys stored in Google Cloud Secret Manager — never in front-end JavaScript.</li>
        <li>Your HAC password is encrypted server-side with your session secret solely for one-click Refresh during your active session, and is deleted immediately when you sign out.</li>
        <li>Your synced grades, tasks, attendance, and 4-year plan are stored in your private Supabase Postgres database with Row-Level Security enabled.</li>
        <li>Use <strong>Settings → Clear cached data</strong> or <strong>Delete my data</strong> anytime to wipe your account data.</li>
      </ul>
    `,
  },
};

function openGuide(key = "faq") {
  const dialog = document.getElementById("guide-dialog");
  const titleEl = document.getElementById("guide-title");
  const bodyEl = document.getElementById("guide-body");
  const g = GUIDES[key] || GUIDES.faq;

  titleEl.textContent = g.title;
  bodyEl.innerHTML = g.html;

  document.querySelectorAll("[data-guide-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.guideTab === key);
  });

  if (!dialog.open) dialog.showModal();
}

// ---------- Connect HAC & Canvas Modal ----------
function openConnectModal() {
  const dialog = document.getElementById("connect-dialog");
  const u = state.user;
  if (!u) return;

  const hacPill = document.getElementById("hac-status-pill");
  const hacText = document.getElementById("hac-status-text");
  hacPill.textContent = u.hac_connected ? "Connected" : "Not connected";
  hacPill.className = `pill ${u.hac_connected ? "pill-success" : "pill-amber"}`;
  hacText.textContent = u.is_demo
    ? `Demo sample sync · Last synced ${u.last_synced_at || "just now"}`
    : `${u.hac_url} (${u.username}) · Last synced ${u.last_synced_at || "never"}`;

  const resyncForm = document.getElementById("hac-resync-form");
  const demoSyncBtn = document.getElementById("sync-hac-btn");
  const resyncMsg = document.getElementById("hac-resync-msg");
  if (resyncForm && demoSyncBtn) {
    if (u.is_demo) {
      resyncForm.classList.add("hidden");
      demoSyncBtn.classList.remove("hidden");
    } else {
      resyncForm.classList.remove("hidden");
      demoSyncBtn.classList.add("hidden");
      const pwInput = document.getElementById("hac-resync-password");
      if (pwInput) pwInput.value = "";
      if (resyncMsg) {
        resyncMsg.classList.add("hidden");
        resyncMsg.textContent = "";
      }
    }
  }

  const canvasPill = document.getElementById("canvas-status-pill");
  canvasPill.textContent = u.canvas_connected ? "Connected" : "Not connected";
  canvasPill.className = `pill ${u.canvas_connected ? "pill-success" : ""}`;
  if (u.canvas_url) {
    document.getElementById("canvas-url").value = u.canvas_url;
  }

  dialog.showModal();
}

// ---------- Navigation ----------
function setActiveTab(tab) {
  state.activeTab = tab;

  document.querySelectorAll("[data-tab]").forEach((el) => {
    el.classList.toggle("active", el.dataset.tab === tab);
  });

  document.getElementById("more-menu").classList.add("hidden");
  renderPage();
}

// ---------- Phase 1 Page Renderers ----------
function renderPage() {
  const container = document.getElementById("page-content");
  const u = state.user;
  if (!u) return;

  const s = u.summary;
  const tab = state.activeTab;

  if (tab === "settings") {
    renderSettingsPage(container);
    return;
  }

  if (tab === "guides") {
    openGuide("faq");
    setActiveTab("home");
    return;
  }

  if (tab === "home") {
    if (window.renderDashboardPage) {
      window.renderDashboardPage(container);
    }
    return;
  }

  if (tab === "grades" || tab === "gpa") {
    if (tab === "gpa") window.gradesSubTab = "gpa";
    if (window.renderGradesSection) {
      window.renderGradesSection(container);
    }
    return;
  }

  if (tab === "trends") {
    window.gradesSubTab = "trends";
    if (window.renderGradesSection) {
      window.renderGradesSection(container);
    }
    return;
  }

  if (tab === "tasks") {
    if (window.renderTasksSection) {
      window.renderTasksSection(container);
    }
    return;
  }

  if (tab === "college") {
    if (window.renderCollegeSection) {
      window.renderCollegeSection(container);
    }
    return;
  }

  if (tab === "ai_help") {
    if (window.renderAiHelpSection) {
      window.renderAiHelpSection(container);
    }
    return;
  }

  if (["schedule", "teachers", "interim", "transcript", "attendance"].includes(tab)) {
    if (window.renderRecordsSection) {
      window.renderRecordsSection(container, tab);
    }
    return;
  }

  const phasePreviews = {
    grades: {
      title: "Grades & GPA Calculator",
      phase: "Phase 2",
      desc: `${s.class_count} classes seeded (${s.weighted_gpa.toFixed(4)} Weighted · ${s.unweighted_gpa.toFixed(2)} Unweighted). Phase 2 adds Q1–Q4 grades, expandable class assignments, inline what-if score editing, and the full GPA Calculator.`,
    },
    tasks: {
      title: "Tasks, Canvas & 7-Day Agenda",
      phase: "Phase 3",
      desc: `${s.upcoming_count} upcoming tasks seeded (${s.missing_count} overdue/missing). Phase 3 adds live Canvas manual sync, due-date checklist, 7-day Mon–Sun Agenda, and This Week view.`,
    },
    college: {
      title: "4-Year Course Plan & College Fit",
      phase: "Phase 4",
      desc: "Phase 4 adds your Grade 8–12 course matrix, Course Requests (+ Add / Drop), extracurricular weekly schedule, and Gemini AI Do/Skip suggestions.",
    },
    ai_help: {
      title: "AI Homework Helper",
      phase: "Phase 5",
      desc: "Phase 5 connects your server-side Gemini key to provide step-by-step homework help, hints before answers, Check My Work, and direct assignment picking.",
    },
    trends: { title: "Trends & Class Sparklines", phase: "Phase 2", desc: "Quarter-by-quarter comparison, Most Improved / Biggest Drop KPIs, and GPA history chart." },
    schedule: { title: "A Day / B Day Schedule", phase: "Phase 2", desc: "Period-by-period A/B day schedule with room numbers and teachers." },
    teachers: { title: "Teachers Directory", phase: "Phase 2", desc: "Teacher list from HAC with one-tap email copy and mailto links." },
    interim: { title: "Interim Progress Reports", phase: "Phase 2", desc: "Mid-quarter progress report snapshots by date." },
    transcript: { title: "Academic Transcript", phase: "Phase 2", desc: "Full year-by-year transcript with Sem 1, Sem 2, Final, Credits, and EA badges." },
    attendance: { title: "Attendance & Flagged Days", phase: "Phase 2", desc: "Attendance summary and flagged tardy/early-leave logs." },
  };

  const info = phasePreviews[tab] || phasePreviews.home;
  container.innerHTML = `
    <div class="card">
      <div class="row-between" style="margin-bottom:10px">
        <h1 style="margin:0;font-size:1.35rem">${esc(info.title)}</h1>
        <span class="pill pill-amber">Coming in ${esc(info.phase)}</span>
      </div>
      <p class="muted">${esc(info.desc)}</p>
      <button class="btn btn-secondary btn-sm" onclick="setActiveTab('home')">Back to Home</button>
    </div>
  `;
}

function renderSettingsPage(container) {
  const s = state.settings;
  const u = state.user;

  const themeCards = THEME_PRESETS.map((t) => `
    <button type="button" class="theme-chip ${s.theme === t.id ? "active" : ""}" data-set-theme="${t.id}">
      <span class="theme-swatch" style="background:${t.swatch}"></span>
      <span>${t.label}</span>
    </button>
  `).join("");

  const accentSwatches = ACCENT_SWATCHES.map((hex) => `
    <button type="button" class="accent-swatch ${s.accent === hex ? "active" : ""}" style="background:${hex}" data-set-accent="${hex}" aria-label="Accent ${hex}"></button>
  `).join("");

  container.innerHTML = `
    <h1 style="margin-bottom:4px">Settings &amp; Themes</h1>
    <p class="muted small" style="margin-bottom:16px">Make ${esc(state.appName)} yours — appearance, privacy, and session.</p>

    <div class="card">
      <h2 style="font-size:1.05rem;margin-bottom:6px">Appearance &amp; Color Themes</h2>
      <p class="muted small">Choose a preset theme or select <strong>Custom</strong> to build your own palette.</p>

      <div class="theme-grid">${themeCards}</div>

      <div class="field-label">Accent Color</div>
      <div class="swatch-row">
        ${accentSwatches}
        <label class="color-input-box" title="Pick any accent color">
          <input type="color" id="custom-accent-picker" value="${esc(s.accent)}" />
          <span>Custom</span>
        </label>
      </div>

      <div id="custom-theme-controls" class="${s.theme === "custom" ? "" : "hidden"}">
        <div class="field-label" style="margin-top:8px">Custom Theme Palette</div>
        <div class="custom-color-grid">
          <label class="color-input-box">
            <input type="color" data-custom-color="custom_bg" value="${esc(s.custom_bg)}" />
            <span>Background</span>
          </label>
          <label class="color-input-box">
            <input type="color" data-custom-color="custom_surface" value="${esc(s.custom_surface)}" />
            <span>Cards</span>
          </label>
          <label class="color-input-box">
            <input type="color" data-custom-color="custom_text" value="${esc(s.custom_text)}" />
            <span>Text</span>
          </label>
          <label class="color-input-box">
            <input type="color" data-custom-color="accent_secondary" value="${esc(s.accent_secondary)}" />
            <span>Secondary</span>
          </label>
        </div>
      </div>

      <div class="toggle-row" style="margin-top:12px">
        <div>
          <strong>Sidebar navigation (Desktop)</strong>
          <div class="muted small">Dock navigation to the left edge on larger screens</div>
        </div>
        <label class="switch">
          <input type="checkbox" data-setting-toggle="sidebar_nav" ${s.sidebar_nav ? "checked" : ""} />
          <span class="slider"></span>
        </label>
      </div>
    </div>

    <div class="card">
      <h2 style="font-size:1.05rem;margin-bottom:6px">Dashboard &amp; Privacy</h2>
      <div class="toggle-row">
        <div>
          <strong>Blur Grades</strong>
          <div class="muted small">Blur all grades, assignment scores, and GPAs across the app until you hover over them</div>
        </div>
        <label class="switch">
          <input type="checkbox" data-setting-toggle="blur_grades" ${s.blur_grades ? "checked" : ""} />
          <span class="slider"></span>
        </label>
      </div>
      <div class="toggle-row">
        <div>
          <strong>Show GPA on dashboard</strong>
          <div class="muted small">Hide cumulative GPA behind a tap so opening in public stays private</div>
        </div>
        <label class="switch">
          <input type="checkbox" data-setting-toggle="show_gpa_on_dashboard" ${s.show_gpa_on_dashboard ? "checked" : ""} />
          <span class="slider"></span>
        </label>
      </div>
      <div class="toggle-row">
        <div>
          <strong>Recently posted grades</strong>
          <div class="muted small">Show newly posted grade updates at the top of Home</div>
        </div>
        <label class="switch">
          <input type="checkbox" data-setting-toggle="show_recently_posted" ${s.show_recently_posted ? "checked" : ""} />
          <span class="slider"></span>
        </label>
      </div>
      <div class="toggle-row">
        <div>
          <strong>Missing work alerts</strong>
          <div class="muted small">Highlight missing or overdue assignments on Home</div>
        </div>
        <label class="switch">
          <input type="checkbox" data-setting-toggle="show_missing_work" ${s.show_missing_work ? "checked" : ""} />
          <span class="slider"></span>
        </label>
      </div>
      <div class="toggle-row">
        <div>
          <strong>Reduce motion</strong>
          <div class="muted small">Turn off UI animations and transitions</div>
        </div>
        <label class="switch">
          <input type="checkbox" data-setting-toggle="reduce_motion" ${s.reduce_motion ? "checked" : ""} />
          <span class="slider"></span>
        </label>
      </div>
    </div>

    <div class="card">
      <h2 style="font-size:1.05rem;margin-bottom:6px">Session &amp; Data</h2>
      <p class="muted small">Signed in as <strong>${esc(u.name)}</strong> (${u.is_demo ? "Demo Student" : esc(u.username)})</p>
      <div class="row-between" style="flex-wrap:wrap;gap:8px;margin-top:12px">
        <button type="button" id="clear-cache-btn" class="btn btn-secondary btn-sm">Clear cached data</button>
        <button type="button" id="delete-data-btn" class="btn btn-danger btn-sm">Delete my data</button>
        <button type="button" id="signout-btn" class="btn btn-danger btn-sm">Sign out</button>
      </div>
    </div>
  `;

  // Wire up theme chips
  container.querySelectorAll("[data-set-theme]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await saveSettings({ theme: btn.dataset.setTheme });
      renderSettingsPage(container);
    });
  });

  // Wire up accent swatches & custom color inputs
  container.querySelectorAll("[data-set-accent]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await saveSettings({ accent: btn.dataset.setAccent });
      renderSettingsPage(container);
    });
  });

  const accentPicker = document.getElementById("custom-accent-picker");
  if (accentPicker) {
    accentPicker.addEventListener("input", (e) => saveSettings({ accent: e.target.value }));
  }

  container.querySelectorAll("[data-custom-color]").forEach((input) => {
    input.addEventListener("input", (e) => {
      saveSettings({ [input.dataset.customColor]: e.target.value });
    });
  });

  container.querySelectorAll("[data-setting-toggle]").forEach((chk) => {
    chk.addEventListener("change", (e) => {
      saveSettings({ [chk.dataset.settingToggle]: e.target.checked });
    });
  });

  document.getElementById("clear-cache-btn").addEventListener("click", async () => {
    await api("/api/privacy/clear-cache", { method: "POST" });
    localStorage.removeItem("scholaraim_settings");
    if (typeof window.clearGpaWhatIfSnapshot === "function") window.clearGpaWhatIfSnapshot();
    alert("Cached scenarios and local browser cache cleared.");
  });

  document.getElementById("delete-data-btn").addEventListener("click", async () => {
    if (!confirm("Reset/delete your ScholarAim data and sign out?")) return;
    await api("/api/privacy/delete-data", { method: "DELETE" });
    if (typeof window.clearGpaWhatIfSnapshot === "function") window.clearGpaWhatIfSnapshot();
    showLoginScreen();
  });

  document.getElementById("signout-btn").addEventListener("click", async () => {
    await api("/api/auth/logout", { method: "POST" });
    showLoginScreen();
  });
}

// ---------- Auth Screen Transitions ----------
function showAppShell(user) {
  state.user = user;
  applyThemeAndSettings(user.settings || {});

  document.querySelectorAll(".app-title").forEach((el) => (el.textContent = state.appName));
  document.title = state.appName;

  const initials = (user.name || "ST")
    .split(" ")
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  document.getElementById("avatar-btn").textContent = initials;
  document.getElementById("demo-pill").classList.toggle("hidden", !user.is_demo);

  document.getElementById("login-screen").classList.add("hidden");
  document.getElementById("app-shell").classList.remove("hidden");
  setActiveTab(state.activeTab || "home");
}

function showLoginScreen() {
  state.user = null;
  document.getElementById("app-shell").classList.add("hidden");
  document.getElementById("login-screen").classList.remove("hidden");
}

// ---------- Initialization ----------
async function init() {
  // Apply cached theme immediately to avoid flash
  try {
    const cached = JSON.parse(localStorage.getItem("scholaraim_settings") || "{}");
    applyThemeAndSettings(cached);
  } catch (_) {}

  try {
    const cfg = await api("/api/config");
    state.appName = cfg.app_name || "ScholarAim";
    document.querySelectorAll(".app-title").forEach((el) => (el.textContent = state.appName));
    document.getElementById("hac-url").value = cfg.default_hac_url || "https://hac.friscoisd.org";
  } catch (_) {}

  // Wire Login Form
  document.getElementById("hac-login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("login-error");
    const btn = document.getElementById("hac-signin-btn");
    errEl.classList.add("hidden");
    btn.disabled = true;
    btn.textContent = "Signing into HAC...";
    try {
      const user = await api("/api/auth/hac-login", {
        method: "POST",
        body: JSON.stringify({
          username: document.getElementById("hac-username").value,
          password: document.getElementById("hac-password").value,
          hac_url: document.getElementById("hac-url").value,
          remember_me: document.getElementById("hac-remember").checked,
        }),
      });
      showAppShell(user);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove("hidden");
    } finally {
      btn.disabled = false;
      btn.textContent = "Sign in with HAC";
    }
  });

  // Wire Demo Student Login
  document.getElementById("demo-signin-btn").addEventListener("click", async () => {
    const user = await api("/api/auth/demo-login", { method: "POST" });
    showAppShell(user);
  });

  // Wire Navigation Buttons
  document.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => setActiveTab(btn.dataset.tab));
  });

  // Pluralization helper shared across all tabs
  window.plural = function (count, singular, pluralWord) {
    const n = Number(count) || 0;
    return `${n} ${n === 1 ? singular : (pluralWord || singular + "s")}`;
  };

  // Wire More Menu (anchored right below More ▾ on desktop, right-aligned on mobile)
  const moreMenu = document.getElementById("more-menu");
  const desktopMoreBtn = document.getElementById("desktop-more-btn");
  const mobileMoreBtn = document.getElementById("open-more-mobile-btn");

  function toggleMoreMenuAnchored(triggerBtn) {
    const willOpen = moreMenu.classList.contains("hidden");
    moreMenu.classList.toggle("hidden", !willOpen);
    if (!willOpen || !triggerBtn) return;
    const rect = triggerBtn.getBoundingClientRect();
    const menuWidth = moreMenu.offsetWidth || 260;
    if (triggerBtn === desktopMoreBtn && window.innerWidth > 768) {
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - menuWidth - 12));
      moreMenu.style.top = `${Math.round(rect.bottom + 8)}px`;
      moreMenu.style.left = `${Math.round(left)}px`;
      moreMenu.style.right = "auto";
    } else {
      moreMenu.style.top = `${Math.round(rect.bottom + 8)}px`;
      moreMenu.style.left = "auto";
      moreMenu.style.right = "12px";
    }
  }

  desktopMoreBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleMoreMenuAnchored(desktopMoreBtn);
  });
  mobileMoreBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleMoreMenuAnchored(mobileMoreBtn);
  });
  document.addEventListener("click", (e) => {
    if (!moreMenu.classList.contains("hidden") && !moreMenu.contains(e.target) && e.target !== desktopMoreBtn && e.target !== mobileMoreBtn) {
      moreMenu.classList.add("hidden");
    }
  });
  const moreConnectBtn = document.getElementById("more-connect-btn");
  if (moreConnectBtn) {
    moreConnectBtn.addEventListener("click", () => {
      moreMenu.classList.add("hidden");
      openConnectModal();
    });
  }
  document.getElementById("avatar-btn").addEventListener("click", () => setActiveTab("settings"));

  // Wire Guides
  document.querySelectorAll("[data-guide]").forEach((btn) => {
    btn.addEventListener("click", () => {
      moreMenu.classList.add("hidden");
      openGuide(btn.dataset.guide);
    });
  });
  document.querySelectorAll("[data-guide-tab]").forEach((btn) => {
    btn.addEventListener("click", () => openGuide(btn.dataset.guideTab));
  });
  document.getElementById("close-guide-dialog").addEventListener("click", () => {
    document.getElementById("guide-dialog").close();
  });

  // Wire Connect HAC & Canvas Modal
  document.getElementById("open-connect-btn").addEventListener("click", openConnectModal);
  document.getElementById("close-connect-dialog").addEventListener("click", () => {
    document.getElementById("connect-dialog").close();
  });
  document.getElementById("sync-hac-btn").addEventListener("click", async () => {
    const data = await api("/api/hac/refresh", { method: "POST" });
    if (typeof window.clearGpaWhatIfSnapshot === "function") window.clearGpaWhatIfSnapshot();
    document.getElementById("hac-status-text").textContent = `Synced at ${data.synced_at}`;
    renderPage();
  });
  const hacResyncForm = document.getElementById("hac-resync-form");
  if (hacResyncForm) {
    hacResyncForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const pwInput = document.getElementById("hac-resync-password");
      const btn = document.getElementById("hac-resync-submit");
      const msg = document.getElementById("hac-resync-msg");
      const password = pwInput ? pwInput.value : "";
      if (!password) return;

      btn.disabled = true;
      btn.textContent = "Syncing...";
      msg.classList.remove("hidden");
      msg.style.color = "var(--muted)";
      msg.textContent = "Connecting to HAC & syncing grades, schedule, transcript, and attendance...";
      try {
        const res = await api("/api/hac/resync", {
          method: "POST",
          body: JSON.stringify({ password }),
        });
        if (pwInput) pwInput.value = "";
        if (typeof window.clearGpaWhatIfSnapshot === "function") window.clearGpaWhatIfSnapshot();
        state.user.last_synced_at = res.synced_at;
        document.getElementById("hac-status-text").textContent = `${state.user.hac_url} (${state.user.username}) · Synced ${res.synced_at}`;
        msg.style.color = "var(--success, #16a34a)";
        msg.textContent = `Synced ${res.synced_classes} classes, ${res.synced_assignments} assignments, and ${res.synced_attendance} attendance records!`;
        setTimeout(() => {
          document.getElementById("connect-dialog").close();
          renderPage();
        }, 900);
      } catch (err) {
        msg.style.color = "var(--danger, #dc2626)";
        msg.textContent = err.message;
      } finally {
        btn.disabled = false;
        btn.textContent = "Sync Live";
      }
    });
  }
  document.getElementById("canvas-connect-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = document.getElementById("canvas-msg");
    msg.classList.remove("hidden");
    msg.textContent = "Saving & checking Canvas...";
    try {
      const res = await api("/api/integrations/canvas", {
        method: "POST",
        body: JSON.stringify({
          canvas_url: document.getElementById("canvas-url").value,
          canvas_token: document.getElementById("canvas-token").value,
        }),
      });
      state.user.canvas_connected = true;
      state.user.canvas_url = res.canvas_url;
      msg.textContent = res.verified_name
        ? `Connected as ${res.verified_name}!`
        : "Canvas token saved (Demo sync ready).";
      openConnectModal();
    } catch (err) {
      msg.textContent = err.message;
    }
  });

  // Check existing session on load
  try {
    const user = await api("/api/me");
    showAppShell(user);
  } catch (_) {
    showLoginScreen();
  }
}

document.addEventListener("DOMContentLoaded", init);
