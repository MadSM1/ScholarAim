/**
 * ScholarAim — AI Study Studio (Gemini-Style Assistant + NotebookLM Sources)
 * Features:
 * - Named Study Threads (+ Add Thread) with automatic Subject / Unit / AP Bank identification
 * - Google NotebookLM-style multi-source modal:
 *   - File upload (PDF, DOCX, PPTX, TXT, MD, CSV, HTML, Audio/Video)
 *   - Google Drive sign-in (OAuth 2.0 drive.readonly) + Drive file browser & 1-click import
 *   - YouTube / Video URL (auto-pulls title + captions/transcript)
 *   - Website / Article URL
 *   - Copied teacher notes / rubric text
 * - Strict source-only grounding (user sources + verified Supabase AP Bank sources) for study help,
 *   notes, and feedback — unlocking full generative AI vision/reasoning ONLY for Photo or Check My Work
 * - Practice Quiz Generator with AP Question API (MCQ, Stimulus Set, FRQ + Rubric)
 */

window.activeThreadId = window.activeThreadId ?? null;
window.activeHomeworkId = window.activeHomeworkId ?? null;
window.activeHomeworkTask = window.activeHomeworkTask || "";
window.aiHelpSubTab = window.aiHelpSubTab || "tutor";
window.pendingTutorImage = window.pendingTutorImage || null;
window.activePracticeQuiz = window.activePracticeQuiz || null;
window.activeFrqGrade = window.activeFrqGrade || null;
window.quizSelections = window.quizSelections || {};
window.quizSelectedCourseId = window.quizSelectedCourseId || "";
window.quizTimerInterval = window.quizTimerInterval || null;
window.quizRemainingSec = window.quizRemainingSec ?? null;
window.quizTimeExpired = window.quizTimeExpired || false;
window.lastAiStudioData = window.lastAiStudioData || null;
window.gdriveAccessToken = window.gdriveAccessToken || "";
window.gdriveFilesCache = window.gdriveFilesCache || [];
window.activeSourceModalTab = window.activeSourceModalTab || "upload";

function formatTimer(sec) {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

function stopQuizTimer() {
  if (window.quizTimerInterval) {
    clearInterval(window.quizTimerInterval);
    window.quizTimerInterval = null;
  }
}

function startQuizTimer(minutes) {
  stopQuizTimer();
  window.quizTimeExpired = false;
  if (!minutes || minutes <= 0) {
    window.quizRemainingSec = null;
    return;
  }
  window.quizRemainingSec = minutes * 60;
  window.quizTimerInterval = setInterval(() => {
    const badge = document.getElementById("quiz-timer-badge");
    if (!badge) {
      stopQuizTimer();
      return;
    }
    if (window.quizRemainingSec <= 0) {
      stopQuizTimer();
      window.quizTimeExpired = true;
      badge.textContent = "⏱ Time's up!";
      badge.className = "pill pill-danger";
      document.querySelectorAll(".quiz-opt-btn").forEach((b) => {
        b.disabled = true;
      });
      return;
    }
    window.quizRemainingSec -= 1;
    badge.textContent = `⏱ ${formatTimer(window.quizRemainingSec)}`;
    badge.className = `pill ${window.quizRemainingSec <= 60 ? "pill-danger" : "pill-amber"}`;
  }, 1000);
}

function sourceIcon(type) {
  switch ((type || "").toLowerCase()) {
    case "pdf":
      return "📕";
    case "docx":
      return "📘";
    case "slides":
      return "📊";
    case "youtube":
    case "video":
      return "🎥";
    case "audio":
      return "🎙️";
    case "web":
      return "🌐";
    case "gdrive":
      return "☁️";
    case "supabase_ap":
      return "🏛️";
    default:
      return "📝";
  }
}

window.renderAiHelpSection = async function (container) {
  container.innerHTML = `<div class="card muted">Connecting to AI Study Studio...</div>`;
  try {
    // If navigated from Tasks via activeHomeworkTask, auto-open or create a matching named thread once
    if (window.activeHomeworkTask && !window.activeThreadId) {
      const targetTitle = window.activeHomeworkTask.trim();
      window.activeHomeworkTask = "";
      try {
        const listRes = await api("/api/ai/threads");
        const existing = (listRes.threads || []).find(
          (t) => String(t.title || "").toLowerCase() === targetTitle.toLowerCase()
        );
        if (existing) {
          window.activeThreadId = existing.id;
        } else {
          const created = await api("/api/ai/threads", {
            method: "POST",
            body: JSON.stringify({ title: targetTitle, assignment_id: window.activeHomeworkId }),
          });
          if (created.thread) window.activeThreadId = created.thread.id;
        }
      } catch (_) {}
    }

    const qParam = window.activeThreadId !== null ? `?thread_id=${window.activeThreadId}` : "";
    const data = await api(`/api/ai/history${qParam}`);
    window.lastAiStudioData = data;
    const threads = data.threads || [];
    const activeThread = data.active_thread || null;
    if (activeThread && window.activeThreadId !== activeThread.id) {
      window.activeThreadId = activeThread.id;
    }
    const subTab = window.aiHelpSubTab;

    const threadOpts = threads
      .map(
        (t) =>
          `<option value="${t.id}" ${activeThread && Number(activeThread.id) === Number(t.id) ? "selected" : ""}>${esc(t.title)}${t.detected_subject ? " · " + esc(t.detected_subject) : ""}</option>`
      )
      .join("");

    const topHtml = `
      <div class="row-between" style="margin-bottom: 8px; flex-wrap: wrap; gap: 8px; flex-shrink: 0;">
        <div>
          <h1 style="margin: 0; font-size: 1.35rem;">AI Study Studio</h1>
          <p class="muted small" style="margin: 0;">NotebookLM-style grounded study assistant &amp; verified AP practice quizzes.</p>
        </div>
        <div style="display: flex; gap: 6px; flex-wrap: wrap; align-items: center;">
          <button type="button" class="btn btn-primary btn-sm" id="add-thread-btn" onclick="openNewThreadModal()">+ Add Thread</button>
          ${
            threads.length
              ? `<select id="ai-thread-switcher" class="btn btn-secondary btn-sm" style="margin: 0; width: auto; max-width: 240px;" onchange="switchStudyThread(this.value)" aria-label="Switch study thread">
                  ${threadOpts}
                </select>`
              : ""
          }
          ${
            subTab === "tutor" && activeThread
              ? `<button type="button" class="btn btn-ghost btn-sm" title="Rename thread" onclick="renameActiveThread()">✎</button>
                 <button type="button" class="btn btn-ghost btn-sm" title="Clear chat messages" onclick="clearTutorChat()">Clear</button>
                 <button type="button" class="btn btn-ghost btn-sm" style="color: var(--danger);" title="Delete thread" onclick="deleteActiveThread()">🗑</button>`
              : ""
          }
        </div>
      </div>

      <div class="desktop-nav" style="display: flex; margin-bottom: 8px; flex-shrink: 0;">
        <button type="button" class="nav-pill ${subTab === "tutor" ? "active" : ""}" onclick="switchAiSubTab('tutor')">
          ✨ AI Study Assistant
        </button>
        <button type="button" class="nav-pill ${subTab === "quiz" ? "active" : ""}" onclick="switchAiSubTab('quiz')">
          🎯 Practice Quiz Generator
        </button>
      </div>
    `;

    if (subTab === "quiz") {
      container.innerHTML = topHtml + renderPracticeQuizView(data);
      updateSuggestedTopicsBox();
      loadApWeaknessRecommendations();
      return;
    }

    stopQuizTimer();

    const imgPreviewHtml = window.pendingTutorImage
      ? `<div id="pending-img-bar" class="list-row" style="background: var(--accent-soft); border-radius: 10px; padding: 6px 12px; margin-bottom: 6px; flex-shrink: 0;">
           <span class="small">📷 <strong>Photo attached (Work-Check AI unlocked):</strong> ${esc(window.pendingTutorImage.name)}</span>
           <button type="button" class="btn btn-ghost btn-sm" onclick="clearPendingImage()">✕ Remove</button>
         </div>`
      : `<div id="pending-img-bar" style="display: none;"></div>`;

    const sources = data.sources || [];
    const supaSources = data.supabase_sources || [];

    const identBadgeHtml = activeThread
      ? `
        <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
          <span class="pill pill-indigo" style="font-size: 0.74rem; font-weight: 700;">📘 ${esc(activeThread.detected_subject || "General Coursework")}</span>
          ${activeThread.detected_unit ? `<span class="pill" style="font-size: 0.74rem;">🎯 ${esc(activeThread.detected_unit)}</span>` : ""}
          <span class="pill pill-success" style="font-size: 0.72rem;" title="Notes and feedback use ONLY your attached sources + verified Supabase AP Bank sources. Photo or Check My Work unlocks full generative verification.">
            🔒 Sources + Supabase Only
          </span>
        </div>
      `
      : `
        <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
          <span class="pill pill-indigo" style="font-size: 0.74rem; font-weight: 700;">✨ No Thread Selected</span>
          <span class="small muted">Click <strong>+ Add Thread</strong> to name your topic — I'll auto-identify the course &amp; load matching Supabase AP sources.</span>
        </div>
      `;

    const allChips = [
      ...sources.map(
        (s) => `
          <span class="pill pill-indigo" style="display: inline-flex; align-items: center; gap: 5px; font-size: 0.75rem; padding: 3px 9px;" title="${esc(s.source_type)} source">
            ${sourceIcon(s.source_type)} ${esc(s.title)}
            <button type="button" style="background: none; border: none; color: inherit; cursor: pointer; font-weight: 700; padding: 0 2px;" title="Remove source" onclick="deleteTutorSource(${s.id})">✕</button>
          </span>`
      ),
      ...supaSources.map(
        (ss) => `
          <span class="pill" style="display: inline-flex; align-items: center; gap: 4px; font-size: 0.73rem; padding: 3px 8px; opacity: 0.9;" title="Verified AP CED source loaded automatically from your Supabase AP Bank">
            🏛️ ${esc(ss.title.length > 42 ? ss.title.slice(0, 40) + "…" : ss.title)}
          </span>`
      ),
    ];

    const sourcesRowHtml = allChips.length
      ? `<div style="display: flex; flex-wrap: wrap; gap: 5px; margin-top: 6px; max-height: 58px; overflow-y: auto;">${allChips.join("")}</div>`
      : `<div class="muted small" style="margin-top: 4px;">No sources in this thread yet — click <strong>+ Add Source</strong> to import PDFs, Google Drive Docs/Slides, YouTube videos, websites, or notes.</div>`;

    container.innerHTML =
      `<div class="ai-tutor-shell">` +
      topHtml +
      `
      <!-- Thread Identification + Grounding Mode Bar -->
      <div class="card" style="margin-bottom: 6px; padding: 7px 12px; background: var(--surface-muted); border: 1px solid var(--border); flex-shrink: 0;">
        <div class="row-between" style="flex-wrap: wrap; gap: 6px;">
          ${identBadgeHtml}
          <div style="display: flex; gap: 6px; flex-wrap: wrap;">
            <button type="button" class="btn btn-secondary btn-sm" onclick="sendTutorAction('hint')">💡 Hint</button>
            <button type="button" class="btn btn-secondary btn-sm" onclick="sendTutorAction('check')" title="Unlocks generative AI to verify your work">🔍 Check My Work</button>
          </div>
        </div>
      </div>

      <!-- NotebookLM-Style Sources Strip -->
      <div class="card" style="margin-bottom: 6px; padding: 7px 12px; flex-shrink: 0;">
        <div class="row-between" style="flex-wrap: wrap; gap: 6px;">
          <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
            <strong style="font-size: 0.85rem;">📚 Notebook Sources</strong>
            <span class="pill" style="font-size: 0.7rem;">${sources.length} yours · ${supaSources.length} Supabase AP</span>
          </div>
          <div style="display: flex; gap: 6px; flex-wrap: wrap;">
            <button type="button" class="btn btn-secondary btn-sm" id="open-gdrive-btn" onclick="openNotebookSourcesModal('gdrive')">
              ${window.gdriveAccessToken ? "☁️ Google Drive ✓" : "☁️ Google Drive"}
            </button>
            <button type="button" class="btn btn-secondary btn-sm" id="open-sources-modal-btn" onclick="openNotebookSourcesModal()">
              + Add Source (PDF · Drive · Video · Web)
            </button>
          </div>
        </div>
        ${sourcesRowHtml}
      </div>

      <!-- Chat Messages Container -->
      <div class="card ai-tutor-chat-box" id="tutor-chat-box">
        ${
          data.messages.length
            ? data.messages
                .map(
                  (m) => `
          <div style="align-self: ${m.role === "user" ? "flex-end" : "flex-start"}; max-width: 86%; background: ${m.role === "user" ? "var(--accent)" : "var(--surface-muted)"}; color: ${m.role === "user" ? "var(--accent-contrast)" : "var(--text)"}; padding: 11px 15px; border-radius: 16px; font-size: 0.93rem; line-height: 1.5; white-space: pre-wrap; box-shadow: var(--shadow);">
            ${m.role === "assistant" ? '<div style="font-weight: 700; font-size: 0.72rem; color: var(--accent); margin-bottom: 4px;">SCHOLARAIM AI ASSISTANT</div>' : ""}
            ${esc(m.content)}
          </div>
        `
                )
                .join("")
            : `
          <div class="muted small" style="text-align: center; margin: auto; padding: 16px 12px; max-width: 560px;">
            <div style="font-size: 1.7rem; margin-bottom: 4px;">✨</div>
            <strong style="font-size: 1rem; color: var(--text);">
              ${activeThread ? `${esc(activeThread.title)} (${esc(activeThread.detected_subject)})` : "What do you want to work on today?"}
            </strong>
            <p style="margin: 6px 0 10px; line-height: 1.48;">
              Ask me anything about your AP or Frisco ISD classes — I build notes, concept guides, and feedback strictly from <strong>your uploaded sources &amp; verified Supabase AP Bank</strong>. Attach a <strong>📷 Photo</strong> or click <strong>🔍 Check My Work</strong> anytime to verify your answers.
            </p>
            <div style="display: flex; flex-wrap: wrap; gap: 6px; justify-content: center;">
              <button type="button" class="btn btn-secondary btn-sm" onclick="quickFillTutorPrompt('What are the most important concepts and vocabulary I should know for this unit?')">📝 Unit Study Notes</button>
              <button type="button" class="btn btn-secondary btn-sm" onclick="quickFillTutorPrompt('Give me an AP exam strategy and common FRQ pitfalls for this topic.')">🎯 AP Exam Tips</button>
              <button type="button" class="btn btn-secondary btn-sm" onclick="quickFillTutorPrompt('Quiz me conversationally on my sources one concept at a time.')">🧠 Review With Me</button>
            </div>
          </div>
        `
        }
      </div>

      ${imgPreviewHtml}

      <!-- Chat Input Form (Pinned above the fold) -->
      <form id="tutor-input-form" style="display: flex; gap: 8px; align-items: center; flex-shrink: 0;" onsubmit="handleTutorSubmit(event)">
        <input type="file" id="tutor-photo-input" accept="image/*" style="display: none;" onchange="handleTutorPhotoSelect(this)" />
        <button type="button" class="btn btn-secondary" title="Upload or snap problem photo (unlocks Work-Check AI)" onclick="document.getElementById('tutor-photo-input').click()">📷 Photo</button>
        <input
          type="text"
          id="tutor-user-input"
          placeholder="Ask anything about your course, request notes from your sources, or paste a screenshot (Cmd+V)..."
          style="flex: 1; margin-bottom: 0;"
        />
        <button type="submit" class="btn btn-primary" id="tutor-send-btn">Send</button>
      </form>
      </div>
    `;

    const chatBox = document.getElementById("tutor-chat-box");
    if (chatBox) chatBox.scrollTop = chatBox.scrollHeight;

    const pasteTarget = document.getElementById("tutor-user-input");
    if (pasteTarget) {
      pasteTarget.addEventListener("paste", handleClipboardImagePaste);
    }
  } catch (err) {
    container.innerHTML = `<div class="card alert-error">${esc(err.message)}</div>`;
  }
};

window.quickFillTutorPrompt = function (txt) {
  const inp = document.getElementById("tutor-user-input");
  if (inp) {
    inp.value = txt;
    inp.focus();
  }
};

/* =========================================================================
   NAMED STUDY THREADS (+ Add Thread with Auto Topic Identification)
   ========================================================================= */

window.openNewThreadModal = function () {
  let dlg = document.getElementById("new-thread-dialog");
  if (!dlg) {
    dlg = document.createElement("dialog");
    dlg.id = "new-thread-dialog";
    dlg.className = "modal-dialog";
    dlg.setAttribute("role", "dialog");
    dlg.setAttribute("aria-modal", "true");
    dlg.setAttribute("aria-labelledby", "new-thread-title");
    document.body.appendChild(dlg);
  }
  const assignments = (window.lastAiStudioData?.assignments || []).slice(0, 12);
  const assignChips = assignments.length
    ? `<div style="margin-top: 10px;">
         <div class="small muted" style="font-weight: 600; margin-bottom: 6px;">Or start from an assignment:</div>
         <div style="display: flex; flex-wrap: wrap; gap: 6px; max-height: 110px; overflow-y: auto;">
           ${assignments
             .map(
               (a) =>
                 `<button type="button" class="btn btn-secondary btn-sm" style="font-size: 0.76rem;" onclick="fillNewThreadName('${esc(a.title).replace(/'/g, "\\'")}', ${a.id})">${esc(a.title)}</button>`
             )
             .join("")}
         </div>
       </div>`
    : "";

  dlg.innerHTML = `
    <div class="modal-card" style="max-width: 500px; width: 100%;">
      <div class="modal-header">
        <h2 id="new-thread-title" style="margin: 0;">+ Add Study Thread</h2>
        <button type="button" class="icon-btn" aria-label="Close" onclick="document.getElementById('new-thread-dialog').close()">✕</button>
      </div>
      <p class="muted small" style="margin: 0 0 10px 0;">
        Name what you're studying (e.g. <strong>AP Bio Unit 4 Cell Signaling</strong>, <strong>AP HUG Demographic Transition</strong>, or <strong>Geometry Proofs</strong>). I'll automatically identify your course, unit, and load matching Supabase AP sources.
      </p>
      <form onsubmit="submitNewThread(event)" style="display: grid; gap: 10px;">
        <input type="hidden" id="new-thread-assign-id" value="" />
        <input id="new-thread-name-input" type="text" placeholder="Thread name (e.g. AP Bio Unit 4 Cell Signaling)" style="margin: 0;" required />
        ${assignChips}
        <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 6px;">
          <button type="button" class="btn btn-ghost btn-sm" onclick="document.getElementById('new-thread-dialog').close()">Cancel</button>
          <button type="submit" class="btn btn-primary btn-sm" id="new-thread-save-btn">Create Thread</button>
        </div>
      </form>
    </div>
  `;
  dlg.showModal();
  const inp = document.getElementById("new-thread-name-input");
  if (inp) inp.focus();
};

window.fillNewThreadName = function (title, assignmentId) {
  const inp = document.getElementById("new-thread-name-input");
  const hid = document.getElementById("new-thread-assign-id");
  if (inp) inp.value = title;
  if (hid) hid.value = assignmentId ? String(assignmentId) : "";
};

window.submitNewThread = async function (e) {
  e.preventDefault();
  const inp = document.getElementById("new-thread-name-input");
  const hid = document.getElementById("new-thread-assign-id");
  const btn = document.getElementById("new-thread-save-btn");
  const title = (inp?.value || "").trim();
  if (!title) return;
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Identifying topic...";
  }
  try {
    const res = await api("/api/ai/threads", {
      method: "POST",
      body: JSON.stringify({
        title,
        assignment_id: hid && hid.value ? parseInt(hid.value, 10) : null,
      }),
    });
    if (res.thread) {
      window.activeThreadId = res.thread.id;
    }
    const dlg = document.getElementById("new-thread-dialog");
    if (dlg && dlg.open) dlg.close();
    window.pendingTutorImage = null;
    await window.renderAiHelpSection(document.getElementById("page-content"));
  } catch (err) {
    alert("Could not create thread: " + err.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Create Thread";
    }
  }
};

window.switchStudyThread = function (idVal) {
  window.activeThreadId = idVal ? parseInt(idVal, 10) : null;
  window.pendingTutorImage = null;
  window.renderAiHelpSection(document.getElementById("page-content"));
};

window.renameActiveThread = async function () {
  const cur = window.lastAiStudioData?.active_thread;
  if (!cur) return;
  const nextName = prompt("Rename this study thread (subject & unit will auto-update):", cur.title);
  if (!nextName || !nextName.trim()) return;
  await api(`/api/ai/threads/${cur.id}`, {
    method: "PATCH",
    body: JSON.stringify({ title: nextName.trim() }),
  });
  window.renderAiHelpSection(document.getElementById("page-content"));
};

window.deleteActiveThread = async function () {
  const cur = window.lastAiStudioData?.active_thread;
  if (!cur) return;
  if (!confirm(`Delete study thread "${cur.title}" and its attached sources?`)) return;
  await api(`/api/ai/threads/${cur.id}`, { method: "DELETE" });
  window.activeThreadId = null;
  window.renderAiHelpSection(document.getElementById("page-content"));
};

/* =========================================================================
   GOOGLE NOTEBOOKLM-STYLE MULTI-SOURCE MODAL (PDF, Drive, YouTube, Web, Notes)
   ========================================================================= */

async function ensureActiveThreadBeforeSource(defaultName) {
  if (window.activeThreadId) return window.activeThreadId;
  const created = await api("/api/ai/threads", {
    method: "POST",
    body: JSON.stringify({ title: defaultName || "Study Session" }),
  });
  if (created.thread) {
    window.activeThreadId = created.thread.id;
    return created.thread.id;
  }
  return null;
}

window.openNotebookSourcesModal = function (tab) {
  if (tab) window.activeSourceModalTab = tab;
  let dlg = document.getElementById("notebook-source-dialog");
  if (!dlg) {
    dlg = document.createElement("dialog");
    dlg.id = "notebook-source-dialog";
    dlg.className = "modal-dialog";
    dlg.setAttribute("role", "dialog");
    dlg.setAttribute("aria-modal", "true");
    dlg.setAttribute("aria-labelledby", "nb-src-title");
    document.body.appendChild(dlg);
  }
  renderNotebookSourceModalBody(dlg);
  if (!dlg.open) dlg.showModal();
};

function friendlyDriveMimeLabel(mime) {
  const m = String(mime || "").toLowerCase();
  if (m === "application/vnd.google-apps.document") return "Google Doc";
  if (m === "application/vnd.google-apps.presentation") return "Google Slides";
  if (m === "application/vnd.google-apps.spreadsheet") return "Google Sheet";
  if (m === "application/pdf") return "PDF";
  if (m.includes("wordprocessingml")) return "Word Doc";
  if (m.includes("presentationml")) return "PowerPoint";
  if (m === "text/csv") return "CSV";
  if (m.startsWith("text/")) return "Text";
  return m.split(".").pop() || "File";
}

function renderNotebookSourceModalBody(dlg) {
  const tab = window.activeSourceModalTab || "upload";
  const serverClientId = window.lastAiStudioData?.google_drive_client_id || "";
  if (serverClientId) {
    localStorage.removeItem("scholaraim_gdrive_client_id");
  }
  const effectiveClientId = serverClientId || localStorage.getItem("scholaraim_gdrive_client_id") || "";
  const originUrl = window.location.origin;

  let tabContent = "";
  if (tab === "upload") {
    tabContent = `
      <form id="nb-upload-form" onsubmit="handleUploadSourceSubmit(event)" style="display: grid; gap: 10px;">
        <div style="border: 2px dashed var(--border); border-radius: 14px; padding: 20px; text-align: center; background: var(--surface-muted);">
          <div style="font-size: 1.8rem; margin-bottom: 6px;">📄 📕 📊 🎥</div>
          <strong>Upload PDFs, Slides, Word Docs, Text, or Audio/Video</strong>
          <div class="muted small" style="margin: 4px 0 12px;">Supported: .pdf, .docx, .pptx, .txt, .md, .csv, .html, .mp4, .mp3, .wav (up to 18 MB)</div>
          <input type="file" id="nb-file-input" accept=".pdf,.docx,.pptx,.txt,.md,.csv,.html,.htm,.mp4,.mov,.webm,.mp3,.m4a,.wav" required />
        </div>
        <input type="text" id="nb-file-title" placeholder="Optional custom source title (defaults to filename)" style="margin: 0;" />
        <div id="nb-src-status" class="small muted"></div>
        <div style="display: flex; justify-content: flex-end; gap: 8px;">
          <button type="button" class="btn btn-ghost btn-sm" onclick="document.getElementById('notebook-source-dialog').close()">Cancel</button>
          <button type="submit" class="btn btn-primary btn-sm" id="nb-upload-btn">Upload &amp; Add Source</button>
        </div>
      </form>
    `;
  } else if (tab === "gdrive") {
    const driveSignedIn = Boolean(window.gdriveAccessToken);
    const driveFiles = window.gdriveFilesCache || [];
    tabContent = `
      <div style="display: grid; gap: 10px;">
        ${
          !effectiveClientId
            ? `<div class="card" style="background: var(--surface-muted); padding: 12px; margin: 0;">
                 <strong style="font-size: 0.9rem;">One-time Google Drive OAuth Client ID setup</strong>
                 <p class="small muted" style="margin: 4px 0 8px; line-height: 1.45;">
                   To sign in to Google Drive directly inside ScholarAim, create a free Web OAuth Client ID in Google Cloud Console (APIs &amp; Services → Credentials → OAuth 2.0 Client ID → Web Application) with Authorized JS Origin <code>${esc(originUrl)}</code>, then paste the Client ID below:
                 </p>
                 <div style="display: flex; gap: 6px;">
                   <input type="text" id="nb-gdrive-cid-input" placeholder="123456789-xxxx.apps.googleusercontent.com" style="flex: 1; margin: 0;" />
                   <button type="button" class="btn btn-primary btn-sm" onclick="saveCustomGdriveClientId()">Save</button>
                 </div>
               </div>`
            : `
              <div class="row-between" style="flex-wrap: wrap; gap: 8px;">
                <div>
                  <strong>${driveSignedIn ? "✅ Connected to Google Drive" : "☁️ Connect your Google Drive"}</strong>
                  <div class="small muted">${driveSignedIn ? "Browse your Google Docs, Slides, Sheets &amp; PDFs below (including Shared Drives)." : "Sign in with Google to pick files directly from your Drive (read-only access)."}</div>
                </div>
                <div style="display: flex; gap: 6px; flex-wrap: wrap;">
                  ${
                    driveSignedIn
                      ? `<button type="button" class="btn btn-secondary btn-sm" onclick="searchGoogleDriveFiles()">🔄 Sync Files</button>
                         <button type="button" class="btn btn-secondary btn-sm" onclick="signInWithGoogleDrive()">Switch Account</button>
                         <button type="button" class="btn btn-ghost btn-sm" onclick="disconnectGoogleDrive()">Disconnect</button>`
                      : `<button type="button" class="btn btn-primary btn-sm" onclick="signInWithGoogleDrive()">☁️ Sign in with Google Drive</button>`
                  }
                </div>
              </div>
              ${
                driveSignedIn
                  ? `
                    <form onsubmit="searchGoogleDriveFiles(event)" style="display: flex; gap: 6px;">
                      <input type="text" id="nb-gdrive-q" placeholder="Search your Drive (e.g. AP Bio, Unit 4, Slides)..." style="flex: 1; margin: 0;" />
                      <button type="submit" class="btn btn-secondary btn-sm">Search</button>
                    </form>
                    <div id="nb-gdrive-list" style="max-height: 240px; overflow-y: auto; display: grid; gap: 6px;">
                      ${
                        driveFiles.length
                          ? driveFiles
                              .map(
                                (f) => `
                            <div class="list-row" style="background: var(--surface-muted); border: 1px solid var(--border); border-radius: 10px; padding: 8px 10px; margin: 0;">
                              <div style="flex: 1; min-width: 0;">
                                <strong class="small" style="display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${esc(f.name)}</strong>
                                <span class="muted" style="font-size: 0.72rem;">${esc(friendlyDriveMimeLabel(f.mimeType))}</span>
                              </div>
                              <button type="button" class="btn btn-primary btn-sm" onclick="importGoogleDriveFile('${esc(f.id)}', this)">+ Import</button>
                            </div>`
                              )
                              .join("")
                          : `<div class="muted small">Click Sync Files or Search to load your recent Google Docs, Slides, and PDFs.</div>`
                      }
                    </div>
                    <div style="display: flex; justify-content: flex-end; gap: 8px;">
                      <button type="button" class="btn btn-primary btn-sm" onclick="closeNotebookSourcesModalAndRefresh()">Done</button>
                    </div>
                  `
                  : ""
              }
            `
        }
        <div id="nb-src-status" class="small muted"></div>
      </div>
    `;
  } else if (tab === "video") {
    tabContent = `
      <form onsubmit="handleUrlSourceSubmit(event, 'youtube')" style="display: grid; gap: 10px;">
        <p class="small muted" style="margin: 0;">Paste a <strong>YouTube video link</strong> (e.g. Heimler's History, Bozeman Science, Khan Academy, AP Classroom review). ScholarAim automatically extracts the video title and captions/transcript as a grounded study source.</p>
        <input type="url" id="nb-url-input" placeholder="https://www.youtube.com/watch?v=..." style="margin: 0;" required />
        <input type="text" id="nb-url-title" placeholder="Optional custom title" style="margin: 0;" />
        <div id="nb-src-status" class="small muted"></div>
        <div style="display: flex; justify-content: flex-end; gap: 8px;">
          <button type="button" class="btn btn-ghost btn-sm" onclick="document.getElementById('notebook-source-dialog').close()">Cancel</button>
          <button type="submit" class="btn btn-primary btn-sm" id="nb-url-btn">Import YouTube Video</button>
        </div>
      </form>
    `;
  } else if (tab === "web") {
    tabContent = `
      <form onsubmit="handleUrlSourceSubmit(event, 'web')" style="display: grid; gap: 10px;">
        <p class="small muted" style="margin: 0;">Paste any <strong>website, study article, or direct PDF URL</strong> to extract its text into this thread's NotebookLM knowledge base.</p>
        <input type="url" id="nb-url-input" placeholder="https://..." style="margin: 0;" required />
        <input type="text" id="nb-url-title" placeholder="Optional custom title" style="margin: 0;" />
        <div id="nb-src-status" class="small muted"></div>
        <div style="display: flex; justify-content: flex-end; gap: 8px;">
          <button type="button" class="btn btn-ghost btn-sm" onclick="document.getElementById('notebook-source-dialog').close()">Cancel</button>
          <button type="submit" class="btn btn-primary btn-sm" id="nb-url-btn">Import Website</button>
        </div>
      </form>
    `;
  } else {
    tabContent = `
      <form onsubmit="handleAddTutorSource(event)" style="display: grid; gap: 10px;">
        <input type="text" id="tutor-source-title" placeholder="Source title (e.g. Unit 4 Teacher Notes, Slides, Rubric)" style="margin: 0;" required />
        <textarea id="tutor-source-content" rows="6" placeholder="Paste teacher notes, lecture outline, study guide, or rubric here..." style="width: 100%; margin: 0; resize: vertical;" required></textarea>
        <div id="nb-src-status" class="small muted"></div>
        <div style="display: flex; justify-content: flex-end; gap: 8px;">
          <button type="button" class="btn btn-ghost btn-sm" onclick="document.getElementById('notebook-source-dialog').close()">Cancel</button>
          <button type="submit" class="btn btn-primary btn-sm" id="tutor-source-save-btn">Save Notes</button>
        </div>
      </form>
    `;
  }

  dlg.innerHTML = `
    <div class="modal-card modal-card-lg" style="max-width: 600px; width: 100%;">
      <div class="modal-header">
        <h2 id="nb-src-title" style="margin: 0;">📚 Add Sources (NotebookLM Style)</h2>
        <button type="button" class="icon-btn" aria-label="Close" onclick="document.getElementById('notebook-source-dialog').close()">✕</button>
      </div>
      <div class="guide-tabs" style="margin-bottom: 12px;">
        <button type="button" class="pill-tab ${tab === "upload" ? "active" : ""}" onclick="openNotebookSourcesModal('upload')">📄 Upload Files</button>
        <button type="button" class="pill-tab ${tab === "gdrive" ? "active" : ""}" onclick="openNotebookSourcesModal('gdrive')">☁️ Google Drive</button>
        <button type="button" class="pill-tab ${tab === "video" ? "active" : ""}" onclick="openNotebookSourcesModal('video')">🎥 YouTube / Video</button>
        <button type="button" class="pill-tab ${tab === "web" ? "active" : ""}" onclick="openNotebookSourcesModal('web')">🌐 Website</button>
        <button type="button" class="pill-tab ${tab === "text" ? "active" : ""}" onclick="openNotebookSourcesModal('text')">📋 Paste Notes</button>
      </div>
      ${tabContent}
    </div>
  `;
}

window.saveCustomGdriveClientId = function () {
  const val = (document.getElementById("nb-gdrive-cid-input")?.value || "").trim();
  const statusEl = document.getElementById("nb-src-status");
  if (!val) return;
  if (!val.endsWith(".apps.googleusercontent.com")) {
    if (statusEl) {
      statusEl.textContent = "Please enter a valid Web OAuth Client ID ending in .apps.googleusercontent.com (not the Client Secret).";
    }
    return;
  }
  localStorage.setItem("scholaraim_gdrive_client_id", val);
  openNotebookSourcesModal("gdrive");
};

window.disconnectGoogleDrive = function () {
  window.gdriveAccessToken = null;
  window.gdriveFilesCache = [];
  const dlg = document.getElementById("notebook-source-dialog");
  if (dlg) renderNotebookSourceModalBody(dlg);
};

window.closeNotebookSourcesModalAndRefresh = async function () {
  const dlg = document.getElementById("notebook-source-dialog");
  if (dlg && dlg.open) dlg.close();
  if (window._gdriveImportedAny) {
    window._gdriveImportedAny = false;
    await window.renderAiHelpSection(document.getElementById("page-content"));
  }
};

function loadGoogleGsiScript() {
  return new Promise((resolve, reject) => {
    if (window.google?.accounts?.oauth2) {
      resolve();
      return;
    }
    const existing = document.getElementById("google-gsi-script");
    if (existing) {
      existing.addEventListener("load", () => resolve());
      return;
    }
    const s = document.createElement("script");
    s.id = "google-gsi-script";
    s.src = "https://accounts.google.com/gsi/client";
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Could not load Google Sign-In library."));
    document.head.appendChild(s);
  });
}

window.signInWithGoogleDrive = async function () {
  const statusEl = document.getElementById("nb-src-status");
  const clientId =
    window.lastAiStudioData?.google_drive_client_id ||
    localStorage.getItem("scholaraim_gdrive_client_id") ||
    "";
  if (!clientId) {
    openNotebookSourcesModal("gdrive");
    return;
  }
  if (statusEl) statusEl.textContent = "Opening Google Drive sign-in...";
  try {
    await loadGoogleGsiScript();
    const tokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: "https://www.googleapis.com/auth/drive.readonly",
      callback: async (tokenResp) => {
        if (tokenResp.error || !tokenResp.access_token) {
          if (statusEl) statusEl.textContent = "Google Drive sign-in cancelled or failed.";
          return;
        }
        window.gdriveAccessToken = tokenResp.access_token;
        await window.searchGoogleDriveFiles();
      },
    });
    tokenClient.requestAccessToken({ prompt: "consent" });
  } catch (err) {
    if (statusEl) statusEl.textContent = err.message;
  }
};

window.searchGoogleDriveFiles = async function (e) {
  if (e) e.preventDefault();
  const statusEl = document.getElementById("nb-src-status");
  const q = (document.getElementById("nb-gdrive-q")?.value || "").trim();
  if (!window.gdriveAccessToken) return;
  if (statusEl) statusEl.textContent = "Loading files from your Google Drive...";
  try {
    const res = await api("/api/ai/gdrive/files", {
      method: "POST",
      body: JSON.stringify({ access_token: window.gdriveAccessToken, query: q }),
    });
    window.gdriveFilesCache = res.files || [];
    const dlg = document.getElementById("notebook-source-dialog");
    if (dlg) renderNotebookSourceModalBody(dlg);
  } catch (err) {
    if (statusEl) statusEl.textContent = err.message;
  }
};

window.importGoogleDriveFile = async function (fileId, btnEl) {
  const statusEl = document.getElementById("nb-src-status");
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = "Importing...";
  }
  try {
    const tid = await ensureActiveThreadBeforeSource("Google Drive Study");
    await api("/api/ai/sources/gdrive", {
      method: "POST",
      body: JSON.stringify({
        access_token: window.gdriveAccessToken,
        file_id: fileId,
        thread_id: tid,
      }),
    });
    window._gdriveImportedAny = true;
    if (btnEl) {
      btnEl.textContent = "✓ Added";
      btnEl.disabled = true;
    }
    if (statusEl) {
      statusEl.textContent = "Imported to your thread! You can import more files or click Done.";
    }
  } catch (err) {
    if (statusEl) statusEl.textContent = err.message;
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = "+ Import";
    }
  }
};

window.handleUploadSourceSubmit = async function (e) {
  e.preventDefault();
  const fileInp = document.getElementById("nb-file-input");
  const titleInp = document.getElementById("nb-file-title");
  const btn = document.getElementById("nb-upload-btn");
  const statusEl = document.getElementById("nb-src-status");
  const file = fileInp?.files?.[0];
  if (!file) return;

  if (btn) {
    btn.disabled = true;
    btn.textContent = "Extracting & Saving...";
  }
  if (statusEl) statusEl.textContent = `Parsing ${file.name}...`;
  try {
    const tid = await ensureActiveThreadBeforeSource(file.name.replace(/\.[^.]+$/, ""));
    const fd = new FormData();
    fd.append("file", file);
    if (tid) fd.append("thread_id", String(tid));
    if (titleInp && titleInp.value.trim()) fd.append("title", titleInp.value.trim());

    const resp = await fetch("/api/ai/sources/upload", {
      method: "POST",
      credentials: "same-origin",
      body: fd,
    });
    const body = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(body.detail || `Upload failed (${resp.status})`);
    const dlg = document.getElementById("notebook-source-dialog");
    if (dlg && dlg.open) dlg.close();
    await window.renderAiHelpSection(document.getElementById("page-content"));
  } catch (err) {
    if (statusEl) statusEl.textContent = err.message;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Upload & Add Source";
    }
  }
};

window.handleUrlSourceSubmit = async function (e) {
  e.preventDefault();
  const urlInp = document.getElementById("nb-url-input");
  const titleInp = document.getElementById("nb-url-title");
  const btn = document.getElementById("nb-url-btn");
  const statusEl = document.getElementById("nb-src-status");
  const url = (urlInp?.value || "").trim();
  if (!url) return;

  if (btn) {
    btn.disabled = true;
    btn.textContent = "Fetching...";
  }
  if (statusEl) statusEl.textContent = "Extracting transcript / content...";
  try {
    const tid = await ensureActiveThreadBeforeSource(titleInp?.value?.trim() || "Web & Video Study");
    await api("/api/ai/sources/url", {
      method: "POST",
      body: JSON.stringify({
        url,
        title: titleInp?.value?.trim() || null,
        thread_id: tid,
      }),
    });
    const dlg = document.getElementById("notebook-source-dialog");
    if (dlg && dlg.open) dlg.close();
    await window.renderAiHelpSection(document.getElementById("page-content"));
  } catch (err) {
    if (statusEl) statusEl.textContent = err.message;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Import";
    }
  }
};

window.handleAddTutorSource = async function (e) {
  e.preventDefault();
  const titleEl = document.getElementById("tutor-source-title");
  const contentEl = document.getElementById("tutor-source-content");
  const btn = document.getElementById("tutor-source-save-btn");
  const title = (titleEl?.value || "").trim() || "Teacher Notes";
  const content = (contentEl?.value || "").trim();
  if (!content) return;

  if (btn) {
    btn.disabled = true;
    btn.textContent = "Saving...";
  }
  try {
    const tid = await ensureActiveThreadBeforeSource(title);
    await api("/api/ai/sources", {
      method: "POST",
      body: JSON.stringify({
        title,
        content,
        source_type: "notes",
        thread_id: tid,
      }),
    });
    const dlg = document.getElementById("notebook-source-dialog");
    if (dlg && dlg.open) dlg.close();
    await window.renderAiHelpSection(document.getElementById("page-content"));
  } catch (err) {
    alert("Could not save notes: " + err.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Save Notes";
    }
  }
};

window.deleteTutorSource = async function (sourceId) {
  await api(`/api/ai/sources/${sourceId}`, { method: "DELETE" });
  await window.renderAiHelpSection(document.getElementById("page-content"));
};

/* =========================================================================
   SCREENSHOT PASTE, PHOTO ATTACH & CHAT SUBMISSION
   ========================================================================= */

function handleClipboardImagePaste(e) {
  const items = e.clipboardData?.items;
  if (!items) return;
  for (const item of items) {
    if (item.type && item.type.startsWith("image/")) {
      e.preventDefault();
      const blob = item.getAsFile();
      if (!blob) return;
      const reader = new FileReader();
      reader.onload = () => {
        window.pendingTutorImage = {
          name: `pasted-screenshot.${item.type.split("/")[1] || "png"}`,
          mime: item.type || "image/png",
          base64: reader.result,
        };
        const bar = document.getElementById("pending-img-bar");
        if (bar) {
          bar.style.display = "flex";
          bar.className = "list-row";
          bar.style.cssText = "background: var(--accent-soft); border-radius: 10px; padding: 6px 12px; margin-bottom: 6px; flex-shrink: 0;";
          bar.innerHTML = `
            <span class="small">📷 <strong>Photo attached (Work-Check AI unlocked):</strong> ${esc(window.pendingTutorImage.name)}</span>
            <button type="button" class="btn btn-ghost btn-sm" onclick="clearPendingImage()">✕ Remove</button>
          `;
        }
      };
      reader.readAsDataURL(blob);
      break;
    }
  }
}

document.addEventListener("paste", (e) => {
  const input = document.getElementById("tutor-user-input");
  if (!input || document.activeElement === input) return;
  handleClipboardImagePaste(e);
});

window.switchAiSubTab = function (tab) {
  window.aiHelpSubTab = tab;
  window.renderAiHelpSection(document.getElementById("page-content"));
};

window.handleTutorPhotoSelect = function (inputEl) {
  const file = inputEl.files && inputEl.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    window.pendingTutorImage = {
      name: file.name,
      mime: file.type || "image/png",
      base64: reader.result,
    };
    const bar = document.getElementById("pending-img-bar");
    if (bar) {
      bar.style.display = "flex";
      bar.className = "list-row";
      bar.style.cssText = "background: var(--accent-soft); border-radius: 10px; padding: 6px 12px; margin-bottom: 6px; flex-shrink: 0;";
      bar.innerHTML = `
        <span class="small">📷 <strong>Photo attached (Work-Check AI unlocked):</strong> ${esc(window.pendingTutorImage.name)}</span>
        <button type="button" class="btn btn-ghost btn-sm" onclick="clearPendingImage()">✕ Remove</button>
      `;
    }
  };
  reader.readAsDataURL(file);
};

window.clearPendingImage = function () {
  window.pendingTutorImage = null;
  const bar = document.getElementById("pending-img-bar");
  if (bar) {
    bar.style.display = "none";
    bar.innerHTML = "";
  }
};

window.handleTutorSubmit = async function (e) {
  e.preventDefault();
  const input = document.getElementById("tutor-user-input");
  const btn = document.getElementById("tutor-send-btn");
  const msg = input.value.trim();
  const img = window.pendingTutorImage;
  if (!msg && !img) return;

  btn.disabled = true;
  btn.textContent = "...";
  try {
    const res = await api("/api/ai/chat", {
      method: "POST",
      body: JSON.stringify({
        message: msg,
        thread_id: window.activeThreadId,
        action_type: img ? "check" : "ask",
        image_base64: img ? img.base64 : null,
        image_mime: img ? img.mime : "image/png",
      }),
    });
    if (res.thread_id) window.activeThreadId = res.thread_id;
    input.value = "";
    window.pendingTutorImage = null;
    await window.renderAiHelpSection(document.getElementById("page-content"));
  } catch (err) {
    alert("AI assistant error: " + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Send";
  }
};

window.sendTutorAction = async function (actionType) {
  const promptText =
    actionType === "hint"
      ? "Can you give me a guiding hint based on our sources?"
      : prompt("Paste or type your work/answer to check (unlocks full Work-Check AI):");
  if (!promptText) return;

  try {
    const res = await api("/api/ai/chat", {
      method: "POST",
      body: JSON.stringify({
        message: promptText,
        thread_id: window.activeThreadId,
        action_type: actionType,
      }),
    });
    if (res.thread_id) window.activeThreadId = res.thread_id;
    await window.renderAiHelpSection(document.getElementById("page-content"));
  } catch (err) {
    alert("AI assistant error: " + err.message);
  }
};

window.clearTutorChat = async function () {
  if (!window.activeThreadId) return;
  if (!confirm("Clear messages in this study thread? (Your attached sources will stay.)")) return;
  await api(`/api/ai/history?thread_id=${window.activeThreadId}`, { method: "DELETE" });
  window.renderAiHelpSection(document.getElementById("page-content"));
};

/* =========================================================================
   PRACTICE QUIZ GENERATOR (AP Question API: MCQ / Stimulus Set / FRQ Rubric)
   ========================================================================= */

function renderSingleQuestionCard(q, qIdx, picked) {
  const isAnswered = picked !== undefined;
  const diffSuffix = q.difficulty ? ` <span class="small muted" style="font-weight: 500;">(${esc(q.difficulty)})</span>` : "";

  let stimulusHtml = "";
  if (q.stimulus && (q.stimulus.content || q.stimulus.image_url)) {
    const stimImg = q.stimulus.image_url
      ? `<img src="${esc(q.stimulus.image_url)}" alt="${esc(q.stimulus.caption || "Question stimulus")}" style="max-width: 100%; max-height: 280px; border-radius: 8px; margin-bottom: 8px; display: block;" />`
      : "";
    const stimText = q.stimulus.content
      ? `<div class="small" style="white-space: pre-wrap; line-height: 1.5;">${esc(q.stimulus.content)}</div>`
      : "";
    const stimMeta = [q.stimulus.caption, q.stimulus.creator, q.stimulus.date].filter(Boolean).join(" · ");
    stimulusHtml = `
      <div style="margin-bottom: 10px; padding: 10px 12px; border-radius: 8px; background: var(--surface); border: 1px solid var(--border);">
        ${stimImg}
        ${stimText}
        ${stimMeta ? `<div class="small muted" style="margin-top: 6px; font-style: italic;">${esc(stimMeta)}</div>` : ""}
      </div>
    `;
  }

  const pickedRationale =
    isAnswered && picked !== q.correct_index && Array.isArray(q.rationales) && q.rationales[picked]
      ? `<div style="margin-top: 4px;"><strong>Why ${String.fromCharCode(65 + picked)} is incorrect:</strong> ${esc(q.rationales[picked])}</div>`
      : "";

  return `
    <div style="font-weight: 700; margin-bottom: 10px;">Q${qIdx + 1}.${diffSuffix} ${esc(q.question)}</div>
    ${stimulusHtml}
    <div style="display: grid; gap: 6px;">
      ${q.options
        .map((opt, oIdx) => {
          let style = "text-align: left; justify-content: flex-start;";
          if (isAnswered) {
            if (oIdx === q.correct_index) {
              style += " border-color: var(--success); background: rgba(22, 163, 74, 0.14); color: var(--text);";
            } else if (oIdx === picked) {
              style += " border-color: var(--danger); background: rgba(220, 38, 38, 0.14); color: var(--text);";
            }
          }
          return `<button type="button" class="btn btn-secondary btn-sm quiz-opt-btn" ${window.quizTimeExpired ? "disabled" : ""} style="${style}" onclick="selectQuizOption(${qIdx}, ${oIdx})">${String.fromCharCode(65 + oIdx)}. ${esc(opt)}</button>`;
        })
        .join("")}
    </div>
    ${
      isAnswered
        ? `
      <div class="small" style="margin-top: 8px; padding: 8px 10px; border-radius: 8px; background: var(--surface); border-left: 3px solid ${picked === q.correct_index ? "var(--success)" : "var(--danger)"};">
        <strong>${picked === q.correct_index ? "✅ Correct!" : "❌ Not quite."}</strong> ${esc(q.explanation || "")}
        ${pickedRationale}
      </div>
    `
        : ""
    }
  `;
}

function renderPracticeQuizView(data) {
  const classes = data.classes || [];
  if (!window.quizSelectedCourseId && classes.length) {
    window.quizSelectedCourseId = String(classes[0].id);
  }
  const quiz = window.activePracticeQuiz;
  const selections = window.quizSelections || {};

  let quizHtml = "";
  if (quiz && quiz.mode === "frq" && quiz.frq) {
    const frq = quiz.frq;
    const parts = frq.parts || [];
    const grade = window.activeFrqGrade;
    quizHtml = `
      <div class="card" style="margin-top: 14px;" id="active-quiz-container">
        <div class="row-between" style="margin-bottom: 12px; flex-wrap: wrap; gap: 8px;">
          <div>
            <h2 style="margin: 0; font-size: 1.15rem;">${esc(quiz.title)}</h2>
            <div class="small muted">${esc(quiz.course_name)} · ${frq.total_points || parts.length} AP Rubric Points</div>
          </div>
          <span class="pill pill-indigo">AP Question API · FRQ Rubric</span>
        </div>
        ${frq.stimulus && frq.stimulus.content ? `<div class="card" style="background: var(--surface-muted); margin-bottom: 12px; white-space: pre-wrap;">${esc(frq.stimulus.content)}</div>` : ""}
        <div style="font-weight: 600; margin-bottom: 12px; line-height: 1.5;">${esc(frq.prompt || "")}</div>
        <form id="ap-frq-grade-form" onsubmit="handleGradeFrq(event)" style="display: grid; gap: 10px;">
          ${parts
            .map(
              (p) => `
            <div class="card" style="background: var(--surface-muted); padding: 10px 12px;">
              <label class="field-label" style="margin-bottom: 6px; font-weight: 700;">
                ${esc(p.label)} (${p.points} ${p.points === 1 ? "pt" : "pts"}): ${esc(p.prompt)}
              </label>
              <textarea data-frq-part="${esc(p.label)}" rows="3" placeholder="Write your response for ${esc(p.label)}..." style="width: 100%; margin-bottom: 0;" required></textarea>
            </div>`
            )
            .join("")}
          <div style="display: flex; justify-content: flex-end;">
            <button type="submit" class="btn btn-primary" id="frq-grade-btn">✅ Grade Against AP Rubric</button>
          </div>
        </form>
        ${
          grade
            ? `<div class="card" style="margin-top: 14px; border-left: 4px solid var(--accent); background: var(--surface-muted);">
                <div class="row-between" style="margin-bottom: 8px;">
                  <strong>AP Rubric Score: ${grade.points_earned} / ${grade.total_points} (${Number(grade.percentage || 0).toFixed(0)}%)</strong>
                  <span class="pill ${grade.percentage >= 70 ? "pill-success" : "pill-amber"}">${grade.percentage >= 70 ? "AP Passing" : "Needs Review"}</span>
                </div>
                <p class="small" style="margin: 0 0 8px 0;">${esc(grade.improvement_feedback || "")}</p>
                ${(grade.parts || [])
                  .map(
                    (pt) => `<div class="small" style="margin-top: 4px;"><strong>${esc(pt.part)}:</strong> ${pt.points_earned}/${pt.points_possible} — ${esc(pt.feedback || "")}</div>`
                  )
                  .join("")}
              </div>`
            : ""
        }
      </div>
    `;
  } else if (quiz && quiz.questions && quiz.questions.length) {
    const answeredCount = Object.keys(selections).length;
    const correctCount = quiz.questions.reduce(
      (acc, q, idx) => acc + (selections[idx] === q.correct_index ? 1 : 0),
      0
    );

    const timerBadgeHtml =
      window.quizRemainingSec !== null
        ? `<span id="quiz-timer-badge" class="pill ${window.quizTimeExpired ? "pill-danger" : "pill-amber"}">⏱ ${window.quizTimeExpired ? "Time's up!" : formatTimer(window.quizRemainingSec)}</span>`
        : "";

    const bankCount = quiz.engine_meta?.served_from_bank || quiz.engine_meta?.from_bank || 0;
    const srcCount = quiz.engine_meta?.sources_used || 0;
    const engineDetail =
      bankCount >= quiz.questions.length
        ? " · Instant Bank"
        : bankCount > 0
          ? ` · ${bankCount} banked`
          : srcCount
            ? ` · ${srcCount} sources`
            : "";
    const engineBadgeHtml =
      quiz.engine === "ap-question-api"
        ? `<span class="pill pill-indigo" title="Powered by your Cloud Run AP Question Generator API and Supabase AP Bank">AP Question API${engineDetail}</span>`
        : "";

    quizHtml = `
      <div class="card" style="margin-top: 14px;" id="active-quiz-container">
        <div class="row-between" style="margin-bottom: 12px; flex-wrap: wrap; gap: 8px;">
          <div>
            <h2 style="margin: 0; font-size: 1.15rem;">${esc(quiz.title)}</h2>
            <div class="small muted">${esc(quiz.course_name)} · ${esc(quiz.difficulty)} · ${quiz.questions.length} ${quiz.questions.length === 1 ? "question" : "questions"}</div>
          </div>
          <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap;">
            ${engineBadgeHtml}
            ${timerBadgeHtml}
            <span id="quiz-score-pill" class="pill ${answeredCount === quiz.questions.length ? "pill-success" : "pill-indigo"}">
              Score: ${correctCount} / ${quiz.questions.length}
            </span>
          </div>
        </div>

        ${quiz.questions
          .map(
            (q, qIdx) => `
          <div id="quiz-q-${qIdx}" class="card" style="background: var(--surface-muted); margin-bottom: 12px; border: 1px solid var(--border);">
            ${renderSingleQuestionCard(q, qIdx, selections[qIdx])}
          </div>
        `
          )
          .join("")}
      </div>
    `;
  }

  return `
    <div class="card">
      <h2 style="margin: 0 0 6px 0; font-size: 1.15rem;">Generate Instant Practice Quiz</h2>
      <p class="muted small" style="margin: 0 0 12px 0;">AP classes pull from your verified <strong>AP Question Bank (299 CED sources)</strong> and save attempt history automatically.</p>
      <form id="quiz-gen-form" onsubmit="handleGenerateQuiz(event)" class="quiz-gen-grid">
        <select id="quiz-course-select" style="margin: 0;" onchange="onQuizCourseChange(this.value)">
          ${
            classes.length
              ? classes
                  .map(
                    (c) =>
                      `<option value="${esc(c.name)}" data-cid="${c.id}" ${String(c.id) === String(window.quizSelectedCourseId) ? "selected" : ""}>${esc(c.name)}</option>`
                  )
                  .join("")
              : `<option value="High School Study" data-cid="">General Study</option>`
          }
        </select>
        <input id="quiz-topic-input" type="text" placeholder="Topic or unit (e.g. Unit 4)" style="margin: 0;" />
        <select id="quiz-mode-select" style="margin: 0;" title="Practice Format">
          <option value="mcq" selected>AP MCQs</option>
          <option value="set">Stimulus Set</option>
          <option value="frq">AP FRQ + Rubric</option>
        </select>
        <select id="quiz-diff-select" style="margin: 0;" title="Quiz Intensity">
          <option value="Chill Review">Chill Review</option>
          <option value="Standard" selected>Standard</option>
          <option value="AP / Honors">AP / Honors</option>
          <option value="Hardcore Exam">Hardcore Exam</option>
        </select>
        <select id="quiz-count-select" style="margin: 0;" title="Question Count">
          <option value="3">3 Qs</option>
          <option value="5" selected>5 Qs</option>
          <option value="8">8 Qs</option>
          <option value="10">10 Qs</option>
        </select>
        <select id="quiz-timer-select" style="margin: 0;" title="Timer">
          <option value="0" selected>Untimed</option>
          <option value="5">⏱ 5 min</option>
          <option value="10">⏱ 10 min</option>
          <option value="15">⏱ 15 min</option>
        </select>
        <button type="submit" class="btn btn-primary" id="quiz-gen-btn" style="white-space: nowrap;">🎯 Generate</button>
      </form>

      <div id="quiz-weakness-recs" style="margin-top: 12px;"></div>
      <div id="quiz-suggested-topics" style="margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--border);"></div>
    </div>
    ${quizHtml}
  `;
}

window.onQuizCourseChange = function () {
  const sel = document.getElementById("quiz-course-select");
  if (sel) {
    const opt = sel.options[sel.selectedIndex];
    window.quizSelectedCourseId = opt?.dataset?.cid || "";
  }
  updateSuggestedTopicsBox();
};

function updateSuggestedTopicsBox() {
  const box = document.getElementById("quiz-suggested-topics");
  const data = window.lastAiStudioData;
  if (!box || !data) return;

  const cid = window.quizSelectedCourseId;
  const allAssigns = data.assignments || [];
  const classItems = allAssigns.filter((a) => !cid || String(a.class_id) === String(cid));
  const upcoming = classItems.filter((a) => a.score === null || a.score === undefined);
  const candidates = (upcoming.length ? upcoming : classItems).slice(0, 5);

  if (!candidates.length) {
    box.innerHTML = `<span class="small muted">📌 No upcoming HAC/Canvas assignments found for this class — type any topic above to practice!</span>`;
    return;
  }

  box.innerHTML = `
    <div class="small muted" style="margin-bottom: 6px; font-weight: 600;">📌 Suggested Practice Topics (from your upcoming HAC &amp; Canvas work):</div>
    <div style="display: flex; gap: 6px; flex-wrap: wrap;">
      ${candidates
        .map((a) => {
          const cleanTitle = a.title.replace(/\s*\*\s*$/, "").trim();
          return `<button type="button" class="btn btn-secondary btn-sm" style="border-radius: 999px; font-size: 0.78rem;" onclick="pickSuggestedTopic('${esc(cleanTitle).replace(/'/g, "\\'")}')">
            ✨ ${esc(cleanTitle)}${a.due_date ? ` · ${esc(a.due_date)}` : ""}
          </button>`;
        })
        .join("")}
    </div>
  `;
}

window.pickSuggestedTopic = function (topicTitle) {
  const input = document.getElementById("quiz-topic-input");
  if (input) {
    input.value = topicTitle;
    input.focus();
  }
};

async function loadApWeaknessRecommendations() {
  const box = document.getElementById("quiz-weakness-recs");
  if (!box) return;
  try {
    const res = await api("/api/ai/recommendations");
    const recs = res.recommendations || [];
    if (!recs.length) {
      box.innerHTML = "";
      return;
    }
    box.innerHTML = `
      <div style="padding: 10px 12px; border-radius: 10px; background: var(--accent-soft); border: 1px solid var(--border);">
        <div class="small" style="font-weight: 700; margin-bottom: 6px; color: var(--accent);">🔥 Targeted AP Practice (Auto-Detected from HAC &amp; Canvas)</div>
        <div style="display: flex; flex-wrap: wrap; gap: 6px;">
          ${recs
            .map(
              (r) => `
            <button type="button" class="btn btn-secondary btn-sm" style="font-size: 0.78rem; text-align: left;" onclick="launchRecommendedPractice('${esc(r.course_name).replace(/'/g, "\\'")}', '${esc(r.topic).replace(/'/g, "\\'")}', '${esc(r.recommended_mode)}')">
              <strong>${esc(r.ap_name)}:</strong> ${esc(r.topic)} <span class="muted">(${esc(r.reason)})</span>
            </button>`
            )
            .join("")}
        </div>
      </div>
    `;
  } catch (_) {}
}

window.launchRecommendedPractice = function (courseName, topic, mode) {
  const cSel = document.getElementById("quiz-course-select");
  const tInp = document.getElementById("quiz-topic-input");
  const mSel = document.getElementById("quiz-mode-select");
  if (cSel) {
    for (const opt of cSel.options) {
      if (opt.value.toLowerCase() === courseName.toLowerCase()) {
        cSel.value = opt.value;
        window.quizSelectedCourseId = opt.dataset?.cid || "";
        break;
      }
    }
  }
  if (tInp) tInp.value = topic;
  if (mSel && mode) mSel.value = mode;
  document.getElementById("quiz-gen-form")?.requestSubmit();
};

window.handleGenerateQuiz = async function (e) {
  e.preventDefault();
  const btn = document.getElementById("quiz-gen-btn");
  const course_name = document.getElementById("quiz-course-select").value;
  const topic = document.getElementById("quiz-topic-input").value.trim();
  const mode = document.getElementById("quiz-mode-select")?.value || "mcq";
  const difficulty = document.getElementById("quiz-diff-select").value;
  const question_count = parseInt(document.getElementById("quiz-count-select").value, 10) || 5;
  const timer_minutes = parseInt(document.getElementById("quiz-timer-select").value, 10) || 0;

  btn.disabled = true;
  btn.textContent = "Generating...";
  try {
    const quiz = await api("/api/ai/quiz", {
      method: "POST",
      body: JSON.stringify({ course_name, topic, mode, difficulty, question_count }),
    });
    window.activePracticeQuiz = quiz;
    window.activeFrqGrade = null;
    window.quizSelections = {};
    startQuizTimer(timer_minutes);
    window.renderAiHelpSection(document.getElementById("page-content"));
  } catch (err) {
    alert("Could not generate quiz: " + err.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "🎯 Generate";
    }
  }
};

window.handleGradeFrq = async function (e) {
  e.preventDefault();
  const quiz = window.activePracticeQuiz;
  if (!quiz || !quiz.frq) return;
  const btn = document.getElementById("frq-grade-btn");
  const answers = {};
  document.querySelectorAll("[data-frq-part]").forEach((ta) => {
    answers[ta.dataset.frqPart] = ta.value.trim();
  });
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Grading against AP Rubric...";
  }
  try {
    const grade = await api("/api/ai/frq/grade", {
      method: "POST",
      body: JSON.stringify({
        question_id: quiz.frq.id || null,
        frq: quiz.frq,
        student_answers: answers,
      }),
    });
    window.activeFrqGrade = grade;
    window.renderAiHelpSection(document.getElementById("page-content"));
  } catch (err) {
    alert("Could not grade FRQ: " + err.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "✅ Grade Against AP Rubric";
    }
  }
};

window.selectQuizOption = function (qIdx, optIdx) {
  if (window.quizTimeExpired) return;
  window.quizSelections[qIdx] = optIdx;

  const quiz = window.activePracticeQuiz;
  const card = document.getElementById(`quiz-q-${qIdx}`);
  if (quiz && card && quiz.questions[qIdx]) {
    const q = quiz.questions[qIdx];
    card.innerHTML = renderSingleQuestionCard(q, qIdx, optIdx);
    if (q.question_id) {
      const label = (Array.isArray(q.labels) && q.labels[optIdx]) || String.fromCharCode(65 + optIdx);
      api("/api/ai/quiz/submit", {
        method: "POST",
        body: JSON.stringify({ question_id: q.question_id, selected_label: label }),
      }).catch(() => {});
    }
  }
  const scorePill = document.getElementById("quiz-score-pill");
  if (quiz && scorePill) {
    const selections = window.quizSelections;
    const answeredCount = Object.keys(selections).length;
    const correctCount = quiz.questions.reduce(
      (acc, q, idx) => acc + (selections[idx] === q.correct_index ? 1 : 0),
      0
    );
    scorePill.textContent = `Score: ${correctCount} / ${quiz.questions.length}`;
    scorePill.className = `pill ${answeredCount === quiz.questions.length ? "pill-success" : "pill-indigo"}`;
  }
};
