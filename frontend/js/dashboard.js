/**
 * ScholarAim — Home Dashboard Renderer (Phase 2)
 * Renders greeting, privacy-aware GPA/Rank cards, Recently Posted, Missing Work,
 * and Current Grades list/grid snapshot.
 */

window.renderDashboardPage = async function (container) {
  container.innerHTML = `<div class="card muted">Loading dashboard...</div>`;
  try {
    const data = await api("/api/dashboard");
    const u = state.user;
    const s = state.settings;
    const todayStr = new Date().toLocaleDateString("en-US", {
      weekday: "long",
      month: "long",
      day: "numeric",
    });

    const showGpa = Boolean(s.show_gpa_on_dashboard);
    const rankMode = s.class_rank_card || "hide_rank";
    const gridView = localStorage.getItem("scholaraim_dash_grid") === "1";

    // Rank / Upcoming 3rd Card
    let thirdCardHtml = "";
    if (rankMode === "upcoming") {
      thirdCardHtml = `
        <div class="card">
          <div class="small muted">Upcoming Work</div>
          <div class="stat-value">${data.upcoming_work.length}</div>
          <div class="small muted" style="margin-top:6px">
            ${data.upcoming_work.length ? esc(data.upcoming_work[0].title) : "All caught up"}
          </div>
        </div>
      `;
    } else {
      const isHidden = rankMode === "hide_rank";
      const realRank = data.class_rank || "—";
      thirdCardHtml = `
        <div class="card" id="rank-card" style="cursor:pointer" title="Tap to reveal or hide class rank" role="button" tabindex="0" aria-pressed="${!isHidden}">
          <div class="small muted">Class Rank</div>
          <div class="stat-value" id="rank-value" data-revealed="${!isHidden}">${isHidden ? "•••" : esc(realRank)}</div>
          <div class="small muted" id="rank-hint" style="margin-top:6px">${isHidden ? "Tap to reveal · masked" : "from HAC transcript"}</div>
        </div>
      `;
    }

    // Recently Posted Feed
    const recentHtml = s.show_recently_posted
      ? `
      <div class="card">
        <div class="row-between" style="margin-bottom:10px;gap:8px;flex-wrap:wrap">
          <h2 style="margin:0;font-size:1.05rem">Recently posted</h2>
          <span class="small muted nowrap-meta">${data.last_synced_at ? "Synced " + esc(data.last_synced_at) : ""}</span>
        </div>
        ${
          data.recently_posted.length
            ? data.recently_posted
                .map(
                  (item) => `
                  <div class="list-row">
                    <div>
                      <strong>${esc(item.title)}</strong>
                      <div class="muted small">${esc(item.class_name)} · ${esc(item.posted_at)}</div>
                    </div>
                    <span class="pill ${item.score >= 90 ? "pill-success" : item.score >= 75 ? "pill-amber" : "pill-indigo"} grade-sensitive" tabindex="0">
                      ${esc(item.score)}/${esc(item.total_points)}
                    </span>
                  </div>
                `
                )
                .join("")
            : `<p class="muted small" style="margin:0">No graded assignments from the past 7 days.</p>`
        }
      </div>
    `
      : "";

    // Missing Work Card
    const missingHtml =
      s.show_missing_work && data.missing_work.length
        ? `
      <div class="card" style="border-color: rgba(245, 158, 11, 0.45)">
        <div class="row-between" style="margin-bottom:10px">
          <h2 style="margin:0;font-size:1.05rem">Missing work</h2>
          <span class="pill pill-amber">${data.missing_work.length} missing</span>
        </div>
        ${data.missing_work
          .map(
            (m) => `
            <div class="list-row">
              <div>
                <strong>${esc(m.title)}</strong>
                <div class="muted small">${esc(m.class_name)} · Due ${esc(m.due_date || "Soon")}</div>
              </div>
              <button class="btn btn-secondary btn-sm" onclick="setActiveTab('tasks')">View</button>
            </div>
          `
          )
          .join("")}
      </div>
    `
        : "";

    // Current Grades Snapshot
    const gradeItemsHtml = (data.classes || [])
      .filter((c) => !c.name.toLowerCase().includes("advisory"))
      .map((c) => {
        const hasNum = c.percent !== null && c.percent !== undefined;
        const pct = hasNum ? `${Number(c.percent).toFixed(2).replace(/\.00$/, "")}%` : "—";
        const badgeClass = !hasNum ? "" : c.percent >= 90 ? "pill-success" : c.percent >= 80 ? "pill-indigo" : "pill-amber";
        const pillText = hasNum ? `${pct} ${esc(c.letter_grade)}` : "—";
        const assignCount = Number(c.assignment_count) || 0;
        const assignLabel = `${assignCount} ${assignCount === 1 ? "assignment" : "assignments"}`;
        return `
          <div class="${gridView ? "card" : "list-row"}" style="cursor:pointer;margin-bottom:${gridView ? "0" : "8px"}" onclick="openGradesToClass(${c.id})">
            <div>
              <strong>${esc(c.name)}</strong>
              <div class="muted small">${esc(c.tier)} · ${assignLabel}</div>
            </div>
            <span class="pill ${badgeClass} ${hasNum ? "grade-sensitive" : ""}" ${hasNum ? 'tabindex="0"' : ""}>${pillText}</span>
          </div>
        `;
      })
      .join("");

    container.innerHTML = `
      <div class="row-between" style="margin-bottom:14px;flex-wrap:wrap;gap:8px">
        <div>
          <h1 style="margin-bottom:2px">Hey, ${esc(u.name.split(" ")[0])}</h1>
          <p class="muted small nowrap-meta" style="margin:0">Today is ${todayStr}</p>
        </div>
        <button class="btn btn-secondary btn-sm nowrap-meta" onclick="openConnectModal()">
          ${u.canvas_connected ? "HAC & Canvas ✓" : "Connect Canvas"}
        </button>
      </div>

      <div class="grid-3">
        <div class="card hero-card" style="cursor:pointer" id="dash-gpa-card">
          <div class="row-between">
            <span class="small muted">Your GPA</span>
            <span class="small muted">Open ›</span>
          </div>
          <div class="stat-value ${showGpa ? "grade-sensitive" : ""}" ${showGpa ? 'tabindex="0"' : ""} style="margin-top:4px">${showGpa ? esc(data.weighted_gpa_5dp || data.weighted_gpa.toFixed(4)) : "Hidden"}</div>
          <div class="small muted" style="margin-top:6px">
            ${showGpa ? `Unweighted <span class="grade-sensitive" tabindex="0">${esc(data.unweighted_gpa_3dp || data.unweighted_gpa.toFixed(2))}</span> · Weighted` : "Tap to open GPA calculator"}
          </div>
        </div>

        <div class="card">
          <div class="small muted">Official GPA</div>
          <div class="stat-value ${data.official_gpa ? "grade-sensitive" : ""}" ${data.official_gpa ? 'tabindex="0"' : ""} style="margin-top:4px">
            ${data.official_gpa ? esc(data.official_gpa) : "—"}
          </div>
          <div class="small muted" style="margin-top:6px">${data.official_gpa ? "from HAC transcript" : "Not published in HAC yet"}</div>
        </div>

        ${thirdCardHtml}
      </div>

      ${recentHtml}
      ${missingHtml}

      <div class="card">
        <div class="row-between" style="margin-bottom:12px;flex-wrap:wrap;gap:8px">
          <div>
            <h2 style="margin:0;font-size:1.08rem">Current grades — Q2</h2>
            <span class="muted small nowrap-meta">${data.last_synced_at ? "Updated " + esc(data.last_synced_at) : ""}</span>
          </div>
          <div class="row-between" style="gap:6px;flex-wrap:wrap">
            ${typeof renderBlurGradesButton === "function" ? renderBlurGradesButton() : ""}
            <button type="button" class="btn btn-secondary btn-sm" id="dash-toggle-grid">${gridView ? "List" : "Grid"}</button>
            <button type="button" class="btn btn-secondary btn-sm" id="dash-refresh-btn">Refresh</button>
            <button type="button" class="btn btn-primary btn-sm" onclick="setActiveTab('grades')">View all ›</button>
          </div>
        </div>

        <div class="${gridView ? "grid-2" : ""}">
          ${gradeItemsHtml}
        </div>
      </div>
    `;

    document.getElementById("dash-gpa-card").addEventListener("click", () => {
      window.gradesSubTab = "gpa";
      setActiveTab("grades");
    });

    const rankCard = document.getElementById("rank-card");
    if (rankCard) {
      const realRankText = data.class_rank || "—";
      const toggleRankVisibility = () => {
        const valEl = document.getElementById("rank-value");
        const hintEl = document.getElementById("rank-hint");
        if (!valEl) return;
        const currentlyRevealed = valEl.dataset.revealed === "true";
        const nextRevealed = !currentlyRevealed;
        valEl.dataset.revealed = String(nextRevealed);
        valEl.textContent = nextRevealed ? realRankText : "•••";
        rankCard.setAttribute("aria-pressed", String(nextRevealed));
        if (hintEl) {
          hintEl.textContent = nextRevealed ? "Tap to mask · from HAC" : "Tap to reveal · masked";
        }
      };
      rankCard.addEventListener("click", toggleRankVisibility);
      rankCard.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggleRankVisibility();
        }
      });
    }

    document.getElementById("dash-toggle-grid").addEventListener("click", () => {
      localStorage.setItem("scholaraim_dash_grid", gridView ? "0" : "1");
      window.renderDashboardPage(container);
    });

    document.getElementById("dash-refresh-btn").addEventListener("click", async () => {
      const btn = document.getElementById("dash-refresh-btn");
      if (btn) {
        btn.disabled = true;
        btn.textContent = "Syncing...";
      }
      try {
        const res = await api("/api/hac/refresh", { method: "POST" });
        if (res.needs_reauth) {
          const pwd = window.prompt(
            "One-time refresh setup: enter your HAC password once so future Refresh clicks sync automatically for this session:"
          );
          if (!pwd) {
            if (btn) {
              btn.disabled = false;
              btn.textContent = "Refresh";
            }
            return;
          }
          await api("/api/hac/resync", {
            method: "POST",
            body: JSON.stringify({ password: pwd }),
          });
        }
        window.renderDashboardPage(container);
      } catch (err) {
        alert(err.message || "HAC refresh failed.");
        if (btn) {
          btn.disabled = false;
          btn.textContent = "Refresh";
        }
      }
    });
  } catch (err) {
    container.innerHTML = `<div class="card alert-error">${esc(err.message)}</div>`;
  }
};

window.openGradesToClass = function (classId) {
  window.gradesSubTab = "grades";
  window.expandedClassIds = new Set([classId]);
  setActiveTab("grades");
};
