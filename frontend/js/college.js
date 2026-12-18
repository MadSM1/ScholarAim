/**
 * ScholarAim — College Planner, 4-Year Matrix, Course Requests, Activities & AI Tips (Phase 4)
 */

window.collegeSubTab = window.collegeSubTab || "matrix";

window.renderCollegeSection = async function (container) {
  container.innerHTML = `<div class="card muted">Loading 4-year college plan...</div>`;
  try {
    const data = await api("/api/college");
    const subTab = window.collegeSubTab;

    const headerHtml = `
      <div class="row-between" style="margin-bottom: 16px; flex-wrap: wrap; gap: 10px;">
        <div>
          <h1 style="margin: 0; font-size: 1.5rem;">4-Year College Plan</h1>
          <p class="muted small" style="margin: 0;">Classes, activities, target college, and AI fit suggestions mapped across grades 9 to 12.</p>
        </div>
        <div style="display: flex; gap: 8px;">
          <button type="button" class="btn btn-secondary btn-sm" onclick="openTargetCollegeSearch('${esc(data.plan.target_college).replace(/'/g, "\\'")}')">
            🎯 Target: ${esc(data.plan.target_college || "Search College")}
          </button>
          <button type="button" class="btn btn-primary btn-sm" onclick="refreshCollegeTipsNow()">
            ✨ Refresh AI Tips
          </button>
        </div>
      </div>

      <!-- Top Stats Row -->
      <div class="grid-3" style="margin-bottom: 16px;">
        <div class="card">
          <div class="small muted">Credits Earned</div>
          <div class="stat-value">${data.stats.credits_earned}</div>
          <div class="small muted" style="margin-top: 4px;">of ${data.stats.credits_needed} needed to graduate</div>
          <div class="small muted" style="margin-top: 2px;">+${data.stats.credits_in_progress ?? 0} in progress (Grade ${data.stats.current_grade || 9}) · ${data.stats.projected_credits ?? data.stats.credits_earned} projected</div>
        </div>
        <div class="card">
          <div class="small muted">Next Year Requests</div>
          <div class="stat-value">${data.stats.next_year_credits}</div>
          <div class="small muted" style="margin-top: 4px;">credits requested (Grade ${data.stats.next_grade || 10})</div>
        </div>
        <div class="card">
          <div class="small muted">Rigor Trajectory</div>
          <div class="stat-value" style="font-size: 1.4rem;">${esc(data.stats.rigor_summary)}</div>
          <div class="small muted" style="margin-top: 4px;">${esc(data.plan.endorsement)}</div>
        </div>
      </div>

      <!-- Subtab Selector -->
      <div class="desktop-nav college-subtabs" style="margin-bottom: 16px;">
        <button type="button" class="nav-pill ${subTab === 'matrix' ? 'active' : ''}" onclick="switchCollegeSubTab('matrix')">
          4-Year Plan
        </button>
        <button type="button" class="nav-pill ${subTab === 'requests' ? 'active' : ''}" onclick="switchCollegeSubTab('requests')">
          Course Requests
        </button>
        <button type="button" class="nav-pill ${subTab === 'activities' ? 'active' : ''}" onclick="switchCollegeSubTab('activities')">
          Activities &amp; Schedule
        </button>
        <button type="button" class="nav-pill ${subTab === 'tips' ? 'active' : ''}" onclick="switchCollegeSubTab('tips')">
          Fit for My Goal (AI)
        </button>
      </div>

      <div id="college-subtab-container"></div>
    `;

    container.innerHTML = headerHtml;
    const subContainer = document.getElementById("college-subtab-container");

    if (subTab === "matrix") {
      renderCollegeMatrixView(subContainer, data);
    } else if (subTab === "requests") {
      renderCourseRequestsView(subContainer, data);
    } else if (subTab === "activities") {
      renderActivitiesView(subContainer, data);
    } else {
      renderCollegeTipsView(subContainer, data);
    }
  } catch (err) {
    container.innerHTML = `<div class="card alert-error">${esc(err.message)}</div>`;
  }
};

window.switchCollegeSubTab = function (tab) {
  window.collegeSubTab = tab;
  window.renderCollegeSection(document.getElementById("page-content"));
};

function renderCollegeMatrixView(container, data) {
  const subjects = Object.keys(data.matrix);

  container.innerHTML = `
    <div class="card">
      <div class="row-between" style="margin-bottom: 12px;">
        <h2 style="margin: 0; font-size: 1.15rem;">Subject area 4-year mapping</h2>
        <span class="muted small">Grades 8 through 12</span>
      </div>

      <div style="overflow-x: auto;">
        <table style="width: 100%; border-collapse: collapse; font-size: 0.88rem;">
          <thead>
            <tr style="border-bottom: 1px solid var(--border); text-align: left;">
              <th style="padding: 10px 8px; width: 140px;">Subject Area</th>
              <th style="padding: 10px 8px; width: 150px;">Grade 8</th>
              <th style="padding: 10px 8px; width: 150px; background: var(--accent-soft);">Grade 9</th>
              <th style="padding: 10px 8px; width: 150px;">Grade 10</th>
              <th style="padding: 10px 8px; width: 150px;">Grade 11</th>
              <th style="padding: 10px 8px; width: 150px;">Grade 12</th>
            </tr>
          </thead>
          <tbody>
            ${subjects.map(subj => {
              const row = data.matrix[subj];
              return `
                <tr style="border-bottom: 1px solid var(--border); vertical-align: top;">
                  <td style="padding: 10px 8px; font-weight: 700;">${esc(subj)}</td>
                  <td style="padding: 6px 8px;">${renderMatrixCell(row["8"])}</td>
                  <td style="padding: 6px 8px; background: var(--accent-soft);">${renderMatrixCell(row["9"])}</td>
                  <td style="padding: 6px 8px;">${renderMatrixCell(row["10"])}</td>
                  <td style="padding: 6px 8px;">${renderMatrixCell(row["11"])}</td>
                  <td style="padding: 6px 8px;">${renderMatrixCell(row["12"])}</td>
                </tr>
              `;
            }).join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderMatrixCell(coursesList) {
  if (!coursesList || !coursesList.length) {
    return `<span class="muted small">—</span>`;
  }
  return coursesList.map(c => `
    <div style="background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 6px 8px; margin-bottom: 4px;">
      <div style="font-weight: 600; font-size: 0.82rem;">${esc(c.course_name)}</div>
      <div class="muted small" style="font-size: 0.72rem;">${esc(c.tier)} · ${c.credits} cr</div>
    </div>
  `).join("");
}

function renderCourseRequestsView(container, data) {
  const defaultNextGrade = Math.min(12, Math.max(9, Number(data.stats?.next_grade || 10)));
  container.innerHTML = `
    <div class="card" style="margin-bottom: 16px;">
      <div class="row-between" style="margin-bottom: 10px; flex-wrap: wrap; gap: 8px;">
        <div>
          <h2 style="margin: 0; font-size: 1.15rem;">📚 Frisco ISD 2026–28 Course Catalog Search</h2>
          <p class="muted small" style="margin: 2px 0 0 0;">Cross-referenced directly with Frisco ISD's official course catalog (codes, GPA weights, credits &amp; prerequisites).</p>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" onclick="promptAddCourseRequest()">+ Custom Course</button>
      </div>

      <div style="display: grid; grid-template-columns: minmax(180px, 2fr) 150px 115px 115px; gap: 8px; align-items: center; margin-bottom: 10px;">
        <input id="fisd-cat-q" type="text" placeholder="Search courses (e.g. AP Physics, Calculus, CS 3, ISM, Spanish)..." style="margin: 0;" oninput="debouncedSearchFisdCatalog()" />
        <select id="fisd-cat-subj" style="margin: 0;" onchange="searchFisdCatalog()">
          <option value="">All Subjects</option>
          <option value="Mathematics">Mathematics</option>
          <option value="Science">Science</option>
          <option value="Language Arts">Language Arts</option>
          <option value="Social Studies">Social Studies</option>
          <option value="World Languages">World Languages</option>
          <option value="Technology">Technology</option>
          <option value="Fine Arts">Fine Arts</option>
          <option value="Electives">Electives / CTE</option>
        </select>
        <select id="fisd-cat-tier" style="margin: 0;" onchange="searchFisdCatalog()">
          <option value="">All Tiers</option>
          <option value="AP">AP (6.0)</option>
          <option value="Adv">Adv (5.5)</option>
          <option value="Reg">Reg (5.0)</option>
        </select>
        <select id="fisd-cat-grade" style="margin: 0;" onchange="searchFisdCatalog()">
          <option value="9" ${defaultNextGrade === 9 ? "selected" : ""}>Add to Gr 9</option>
          <option value="10" ${defaultNextGrade === 10 ? "selected" : ""}>Add to Gr 10</option>
          <option value="11" ${defaultNextGrade === 11 ? "selected" : ""}>Add to Gr 11</option>
          <option value="12" ${defaultNextGrade === 12 ? "selected" : ""}>Add to Gr 12</option>
        </select>
      </div>

      <div id="fisd-cat-results" class="muted small">Loading official Frisco ISD 2026–28 courses...</div>
    </div>

    <div class="card">
      <div class="row-between" style="margin-bottom: 12px; flex-wrap: wrap; gap: 8px;">
        <div>
          <h2 style="margin: 0; font-size: 1.15rem;">Your Planned &amp; Requested Courses</h2>
          <p class="muted small" style="margin: 0;">${data.courses.length} ${data.courses.length === 1 ? "course" : "courses"} across Grades 8–12 · Planning sandbox (edits stay in ScholarAim — copy FISD codes into HAC during course selection).</p>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" id="copy-hac-codes-btn" onclick="copyHacCourseCodes()">📋 Copy HAC Codes</button>
      </div>

      <div class="grid-2">
        ${data.courses.map(c => `
          <div class="card" style="margin-bottom: 0; background: var(--surface-muted); border: 1px solid var(--border);">
            <div class="row-between">
              <div>
                <strong>${esc(c.course_name)}</strong>
                <div class="muted small">${esc(c.subject_area)} · Grade ${c.grade_level} · ${esc(c.tier)} · ${c.credits} cr${c.course_code ? " · " + esc(c.course_code) : ""}</div>
              </div>
              <button class="btn btn-ghost btn-sm" style="color: var(--danger);" onclick="dropCourseRequest(${c.id})">Drop</button>
            </div>
          </div>
        `).join("")}
      </div>
    </div>
  `;
  searchFisdCatalog();
}

window._fisdCatTimer = null;
window.debouncedSearchFisdCatalog = function () {
  clearTimeout(window._fisdCatTimer);
  window._fisdCatTimer = setTimeout(() => searchFisdCatalog(), 180);
};

window.searchFisdCatalog = async function () {
  const box = document.getElementById("fisd-cat-results");
  if (!box) return;
  const q = (document.getElementById("fisd-cat-q")?.value || "").trim();
  const subj = document.getElementById("fisd-cat-subj")?.value || "";
  const tier = document.getElementById("fisd-cat-tier")?.value || "";
  const targetGrade = parseInt(document.getElementById("fisd-cat-grade")?.value || "10", 10);

  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (subj) params.set("subject_area", subj);
  if (tier) params.set("tier", tier);
  params.set("limit", "18");

  try {
    const res = await api(`/api/college/catalog?${params.toString()}`);
    const list = res.courses || [];
    if (!list.length) {
      box.innerHTML = `<div class="muted small" style="padding: 8px 0;">No matching Frisco ISD 2026–28 courses found. Try another keyword or click <strong>+ Custom Course</strong>.</div>`;
      return;
    }
    const tierBadge = (t) =>
      t === "AP" ? `<span class="pill pill-indigo" style="font-size:0.72rem;">AP (6.0)</span>`
      : t === "Adv" ? `<span class="pill pill-success" style="font-size:0.72rem;">Adv (5.5)</span>`
      : `<span class="pill" style="font-size:0.72rem;">Reg (5.0)</span>`;

    box.innerHTML = `
      <div class="small muted" style="margin-bottom: 8px;">Showing ${list.length} of ${res.total_matches} official FISD courses (2026–27 &amp; 2027–28)</div>
      <div style="display: grid; gap: 8px; max-height: 360px; overflow-y: auto; padding-right: 4px;">
        ${list.map((c) => {
          const gradesTxt = (c.grades || []).length ? `Grades ${c.grades.join(", ")}` : "HS";
          const prereqTxt = c.prerequisites && c.prerequisites !== "None" ? ` · Prereq: ${esc(c.prerequisites)}` : "";
          const noteTxt = c.gpa_note ? ` · ${esc(c.gpa_note)}` : "";
          const safeName = esc(c.name).replace(/'/g, "\\'");
          const safeCode = esc(c.course_code).replace(/'/g, "\\'");
          const safeSubj = esc(c.subject_area).replace(/'/g, "\\'");
          const safeTier = esc(c.tier).replace(/'/g, "\\'");
          return `
            <div class="list-row" style="background: var(--surface-muted); border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; margin-bottom: 0; align-items: flex-start;">
              <div style="flex: 1;">
                <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                  <strong style="font-size: 0.92rem;">${esc(c.name)}</strong>
                  ${tierBadge(c.tier)}
                  <span class="muted small">${esc(c.course_code)} · ${c.credits} cr</span>
                </div>
                <div class="muted small" style="margin-top: 2px;">
                  ${esc(c.subject_area)} · ${gradesTxt}${prereqTxt}${noteTxt}
                </div>
              </div>
              <button type="button" class="btn btn-primary btn-sm" style="white-space: nowrap;" onclick="addCatalogCourseRequest('${safeSubj}', '${safeName}', '${safeCode}', '${safeTier}', ${Number(c.credits || 1)}, ${targetGrade})">
                + Gr ${targetGrade}
              </button>
            </div>
          `;
        }).join("")}
      </div>
    `;
  } catch (err) {
    box.innerHTML = `<div class="alert-error small">${esc(err.message)}</div>`;
  }
};

window.addCatalogCourseRequest = async function (subject_area, course_name, course_code, tier, credits, grade_level) {
  await api("/api/college/courses", {
    method: "POST",
    body: JSON.stringify({ subject_area, course_name, course_code, tier, credits, grade_level }),
  });
  window.renderCollegeSection(document.getElementById("page-content"));
};

function renderActivitiesView(container, data) {
  const daysOrder = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const schedItems = data.weekly_schedule || [];
  const grouped = {};
  for (const d of daysOrder) grouped[d] = [];
  for (const item of schedItems) {
    const day = daysOrder.includes(item.day_of_week) ? item.day_of_week : "Monday";
    grouped[day].push(item);
  }
  const activeDays = daysOrder.filter(d => grouped[d].length > 0);

  container.innerHTML = `
    <div class="card" style="margin-bottom: 16px;">
      <div class="row-between" style="margin-bottom: 12px; flex-wrap: wrap; gap: 8px;">
        <div>
          <h2 style="margin: 0; font-size: 1.15rem;">Extracurriculars &amp; Leadership</h2>
          <p class="muted small" style="margin: 0;">Track clubs, leadership roles, and weekly hours for college applications.</p>
        </div>
        <button type="button" class="btn btn-primary btn-sm" onclick="promptAddActivity()">+ Add Activity</button>
      </div>

      ${
        data.activities.length
          ? `<div class="grid-3">
              ${data.activities.map(a => `
                <div class="card" style="margin-bottom: 0; background: var(--surface-muted); border-left: 4px solid var(--accent);">
                  <div class="row-between" style="align-items: flex-start; gap: 6px;">
                    <div>
                      <strong style="font-size: 1.02rem;">${esc(a.name)}</strong>
                      <div class="muted small">${esc(a.role || a.category || "Member")}</div>
                    </div>
                    <button type="button" class="btn btn-ghost btn-sm" style="padding: 2px 6px;" title="Remove" onclick="deleteActivityItem(${a.id})">✕</button>
                  </div>
                  <div class="stat-value" style="font-size: 1.25rem; margin: 6px 0;">${a.hours_per_week} h / wk</div>
                  <div style="display: flex; gap: 4px; margin-top: 6px; flex-wrap: wrap;">
                    ${["M", "T", "W", "Th", "F", "Sat"].map(day => {
                      const active = (a.days || []).includes(day);
                      return `<span class="pill ${active ? 'pill-indigo' : ''}" style="padding: 2px 6px; font-size: 0.7rem;">${day}</span>`;
                    }).join("")}
                  </div>
                </div>
              `).join("")}
            </div>`
          : `<p class="muted small" style="margin: 0;">No extracurriculars added yet — add your clubs, band, sports, or volunteer roles so AI tips factor in your leadership.</p>`
      }
    </div>

    <div class="card" style="margin-bottom: 16px;">
      <div style="margin-bottom: 14px;">
        <h2 style="margin: 0; font-size: 1.15rem;">Weekly schedule</h2>
        <p class="muted small" style="margin: 0;">Your practices, clubs, and commitments by day.</p>
      </div>

      ${
        activeDays.length
          ? activeDays.map(day => `
              <div style="margin-bottom: 14px;">
                <div class="small muted" style="font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; margin-bottom: 6px;">
                  ${day}
                </div>
                ${grouped[day].map(item => `
                  <div class="list-row" style="background: var(--surface-muted); border: 1px solid var(--border); border-radius: 10px; padding: 10px 14px; margin-bottom: 6px;">
                    <div>
                      <strong style="font-size: 0.96rem;">${esc(item.title)}</strong>
                      <div class="muted small" style="margin-top: 2px;">🕒 ${esc(item.time_str || "4:00 PM")}</div>
                    </div>
                    <button type="button" class="btn btn-ghost btn-sm" style="color: var(--muted);" title="Remove" onclick="deleteWeeklyScheduleItem(${item.id})">✕</button>
                  </div>
                `).join("")}
              </div>
            `).join("")
          : `<p class="muted small" style="margin-bottom: 14px;">No weekly commitments added yet. Use the bar below to add practices, club meetings, or tutoring.</p>`
      }

      <form id="weekly-sched-form" style="display: grid; grid-template-columns: 140px 1fr 140px auto; gap: 8px; padding-top: 12px; border-top: 1px solid var(--border); align-items: center;">
        <select id="ws-day" class="input" style="margin: 0;">
          ${daysOrder.map(d => `<option value="${d}">${d}</option>`).join("")}
        </select>
        <input id="ws-title" class="input" style="margin: 0;" type="text" placeholder="e.g. Band practice, Debate Club" required />
        <input id="ws-time" class="input" style="margin: 0;" type="text" placeholder="4:00 PM" value="4:00 PM" />
        <button type="submit" class="btn btn-primary btn-sm" style="white-space: nowrap;">+ Add</button>
      </form>
    </div>
  `;

  document.getElementById("weekly-sched-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const day_of_week = document.getElementById("ws-day").value;
    const title = document.getElementById("ws-title").value.trim();
    const time_str = document.getElementById("ws-time").value.trim() || "4:00 PM";
    if (!title) return;
    await api("/api/college/schedule", {
      method: "POST",
      body: JSON.stringify({ day_of_week, title, time_str }),
    });
    window.renderCollegeSection(document.getElementById("page-content"));
  });
}

function renderCollegeTipsView(container, data) {
  const doTips = data.tips.do || [];
  const skipTips = data.tips.skip || [];
  const collegeName = data.plan.target_college || "Your Target College";

  container.innerHTML = `
    <div class="card" style="margin-bottom: 16px; border: 1px solid rgba(245, 158, 11, 0.35); background: linear-gradient(180deg, rgba(245, 158, 11, 0.06), transparent);">
      <div class="row-between" style="margin-bottom: 14px; flex-wrap: wrap; gap: 10px;">
        <div>
          <h2 style="margin: 0; font-size: 1.18rem;">✨ Do / Skip for ${esc(collegeName)}</h2>
          <div class="small" style="color: #d97706; font-weight: 700; letter-spacing: 0.04em; margin-top: 2px;">
            AI SUGGESTIONS · NOT GUARANTEES
          </div>
        </div>
        <button type="button" class="btn btn-primary btn-sm" style="background: #d97706; border-color: #d97706;" onclick="refreshCollegeTipsNow()">✨ Refresh</button>
      </div>

      <div class="grid-2">
        <!-- DO PANEL -->
        <div>
          <div style="color: var(--success); font-weight: 700; font-size: 0.88rem; letter-spacing: 0.04em; margin-bottom: 10px;">
            ✓ DO
          </div>
          ${doTips.length ? doTips.map(tip => `
            <div class="card" style="background: var(--surface); border: 1px solid var(--border); padding: 12px 14px; margin-bottom: 8px; font-size: 0.9rem; line-height: 1.45;">
              ${esc(tip)}
            </div>
          `).join("") : `<p class="muted small">Click 'Refresh' to generate tailored gap-analysis guidance for ${esc(collegeName)}.</p>`}
        </div>

        <!-- SKIP PANEL -->
        <div>
          <div style="color: #b45309; font-weight: 700; font-size: 0.88rem; letter-spacing: 0.04em; margin-bottom: 10px;">
            ⊖ SKIP
          </div>
          ${skipTips.length ? skipTips.map(tip => `
            <div class="card" style="background: var(--surface); border: 1px solid var(--border); padding: 12px 14px; margin-bottom: 8px; font-size: 0.9rem; line-height: 1.45;">
              ${esc(tip)}
            </div>
          `).join("") : `<p class="muted small">Click 'Refresh' to generate tailored gap-analysis guidance for ${esc(collegeName)}.</p>`}
        </div>
      </div>

      <p class="muted small" style="margin-top: 12px; margin-bottom: 0; font-style: italic;">
        These suggestions reflect competitive trends and your current 4-year courses, but final admissions decisions remain holistic and unpredictable.
      </p>
    </div>
  `;
}

window._lastCollegeData = null;

window.copyHacCourseCodes = async function () {
  const btn = document.getElementById("copy-hac-codes-btn");
  try {
    const data = await api("/api/college");
    const planned = (data.courses || []).filter((c) => c.status === "requested" || c.status === "planned");
    const list = planned.length ? planned : (data.courses || []);
    const lines = list.map(
      (c) => `Grade ${c.grade_level} | ${c.course_code || "—"} | ${c.course_name} (${c.tier}, ${c.credits} cr)`
    );
    await navigator.clipboard.writeText(lines.join("\n"));
    if (btn) {
      btn.textContent = "✅ Copied!";
      setTimeout(() => { btn.textContent = "📋 Copy HAC Codes"; }, 2200);
    }
  } catch (err) {
    alert("Could not copy course codes: " + err.message);
  }
};

window.openTargetCollegeSearch = function (current) {
  let dlg = document.getElementById("college-search-dialog");
  if (!dlg) {
    dlg = document.createElement("dialog");
    dlg.id = "college-search-dialog";
    dlg.className = "modal-dialog";
    dlg.setAttribute("role", "dialog");
    dlg.setAttribute("aria-modal", "true");
    dlg.setAttribute("aria-labelledby", "college-search-title");
    dlg.innerHTML = `
      <div class="modal-card modal-card-lg" style="max-width: 560px; width: 100%;">
        <div class="modal-header">
          <h2 id="college-search-title" style="margin: 0;">🎯 Find Your Target College</h2>
          <button type="button" class="icon-btn" aria-label="Close" onclick="document.getElementById('college-search-dialog').close()">✕</button>
        </div>
        <p class="muted small" style="margin: 0 0 10px 0;">
          Search any college or university — if multiple campuses or schools share a name, we show each school's <strong>location</strong> so you can pick the exact one.
        </p>
        <form id="college-search-form" onsubmit="runCollegeSearch(event)" style="display: flex; gap: 8px; margin-bottom: 12px;">
          <input id="college-search-input" type="text" placeholder="e.g. Miami, Washington, UT Austin, Texas A&M, Loyola..." style="flex: 1; margin: 0;" required />
          <button type="submit" class="btn btn-primary" id="college-search-btn" style="white-space: nowrap;">🔍 Search</button>
        </form>
        <div id="college-search-results" style="max-height: 340px; overflow-y: auto; display: grid; gap: 8px;"></div>
        <div style="margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--border); display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap;">
          <span class="muted small">Can't find it? Save your exact text instead.</span>
          <button type="button" class="btn btn-secondary btn-sm" onclick="saveCustomCollegeFromSearch()">Use Typed Name</button>
        </div>
      </div>
    `;
    document.body.appendChild(dlg);
  }
  const inp = document.getElementById("college-search-input");
  const resBox = document.getElementById("college-search-results");
  if (inp) inp.value = (current || "").replace(/\s*\([^)]*\)\s*$/, "").trim();
  if (resBox) {
    resBox.innerHTML = `<div class="muted small" style="padding: 8px 0;">Type a college name above and click <strong>Search</strong> to see matching schools with locations.</div>`;
  }
  dlg.showModal();
  if (inp) {
    inp.focus();
    inp.select();
    if (inp.value.length >= 2) {
      window.runCollegeSearch();
    }
  }
};

window.runCollegeSearch = async function (e) {
  if (e) e.preventDefault();
  const inp = document.getElementById("college-search-input");
  const btn = document.getElementById("college-search-btn");
  const box = document.getElementById("college-search-results");
  const q = (inp?.value || "").trim();
  if (!box || q.length < 2) return;

  if (btn) btn.disabled = true;
  box.innerHTML = `<div class="muted small" style="padding: 8px 0;">Searching colleges &amp; campus locations for "${esc(q)}"...</div>`;
  try {
    const res = await api(`/api/college/search?q=${encodeURIComponent(q)}&limit=8`);
    const list = res.colleges || [];
    if (!list.length) {
      box.innerHTML = `<div class="muted small" style="padding: 8px 0;">No exact college matches found for "${esc(q)}". Try a fuller name or click <strong>Use Typed Name</strong> below.</div>`;
      return;
    }
    const sourceBadge =
      res.source === "google_search"
        ? `<span class="pill pill-indigo" style="font-size: 0.7rem;">Google Search Verified</span>`
        : `<span class="pill" style="font-size: 0.7rem;">Higher-Ed Directory</span>`;
    const multiNotice =
      list.length > 1
        ? `<div class="small" style="padding: 8px 10px; border-radius: 8px; background: var(--accent-soft); border: 1px solid var(--border); display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap;">
             <span>📍 <strong>${list.length} matching colleges found</strong> — check the city &amp; state to pick the exact campus.</span>
             ${sourceBadge}
           </div>`
        : `<div class="small muted" style="display: flex; justify-content: space-between; align-items: center;">
             <span>1 matching college found:</span> ${sourceBadge}
           </div>`;

    box.innerHTML =
      multiNotice +
      list
        .map((c) => {
          const safeVal = esc(c.display_value || c.name).replace(/'/g, "\\'");
          const locHtml = c.location
            ? `<span class="pill ${list.length > 1 ? "pill-amber" : "pill-indigo"}" style="font-size: 0.74rem;">📍 ${esc(c.location)}</span>`
            : "";
          const noteHtml = c.note ? `<span class="muted small"> · ${esc(c.note)}</span>` : "";
          const webDomain = c.website ? c.website.replace(/^https?:\/\/(www\.)?/i, "").split("/")[0] : "";
          const webHtml = webDomain ? `<div class="muted small" style="font-size: 0.74rem; margin-top: 2px;">${esc(webDomain)}</div>` : "";
          return `
            <div class="list-row" style="background: var(--surface-muted); border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; margin-bottom: 0; align-items: center; gap: 10px;">
              <div style="flex: 1;">
                <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                  <strong style="font-size: 0.94rem;">${esc(c.name)}</strong>
                  ${locHtml}
                </div>
                ${noteHtml ? `<div style="margin-top: 2px;">${noteHtml}</div>` : ""}
                ${webHtml}
              </div>
              <button type="button" class="btn btn-primary btn-sm" style="white-space: nowrap;" onclick="selectTargetCollege('${safeVal}')">
                Select
              </button>
            </div>
          `;
        })
        .join("");
  } catch (err) {
    box.innerHTML = `<div class="alert-error small">${esc(err.message)}</div>`;
  } finally {
    if (btn) btn.disabled = false;
  }
};

window.selectTargetCollege = async function (displayValue) {
  await api("/api/college/plan", {
    method: "PATCH",
    body: JSON.stringify({ target_college: displayValue }),
  });
  const dlg = document.getElementById("college-search-dialog");
  if (dlg && dlg.open) dlg.close();
  window.renderCollegeSection(document.getElementById("page-content"));
};

window.saveCustomCollegeFromSearch = async function () {
  const val = (document.getElementById("college-search-input")?.value || "").trim();
  if (!val) return;
  await window.selectTargetCollege(val);
};

window.promptEditTargetCollege = window.openTargetCollegeSearch;

window.refreshCollegeTipsNow = async function () {
  const container = document.getElementById("college-subtab-container");
  if (container) container.innerHTML = `<div class="card muted">Consulting Gemini AI advisor...</div>`;
  await api("/api/college/tips/refresh", { method: "POST" });
  window.collegeSubTab = "tips";
  window.renderCollegeSection(document.getElementById("page-content"));
};

window.promptAddCourseRequest = async function () {
  const course_name = prompt("Course Name (e.g. AP Chemistry):", "AP Chemistry");
  if (!course_name) return;
  const subject_area = prompt("Subject Area (Mathematics, Science, Language Arts, Social Studies, World Languages, Technology, Fine Arts, Electives):", "Science") || "Science";
  const tier = prompt("Tier (AP, Adv, Reg):", "AP") || "AP";
  const grade_level = parseInt(prompt("Grade Level (9, 10, 11, 12):", "11") || "11", 10);

  await api("/api/college/courses", {
    method: "POST",
    body: JSON.stringify({ course_name, subject_area, tier, grade_level, credits: 1.0 })
  });
  window.renderCollegeSection(document.getElementById("page-content"));
};

window.dropCourseRequest = async function (id) {
  if (!confirm("Remove this course request?")) return;
  await api(`/api/college/courses/${id}`, { method: "DELETE" });
  window.renderCollegeSection(document.getElementById("page-content"));
};

window.promptAddActivity = async function () {
  const name = prompt("Activity or Club Name:", "Robotics Team");
  if (!name) return;
  const role = prompt("Your Role / Position (e.g. Captain, Officer, Member):", "Member") || "Member";
  const hours = parseFloat(prompt("Hours per week:", "4") || "4");

  await api("/api/college/activities", {
    method: "POST",
    body: JSON.stringify({ name, role, hours_per_week: hours, days: ["M", "W", "F"], color: "indigo" })
  });
  window.renderCollegeSection(document.getElementById("page-content"));
};

window.deleteActivityItem = async function (id) {
  await api(`/api/college/activities/${id}`, { method: "DELETE" });
  window.renderCollegeSection(document.getElementById("page-content"));
};

window.deleteWeeklyScheduleItem = async function (id) {
  await api(`/api/college/schedule/${id}`, { method: "DELETE" });
  window.renderCollegeSection(document.getElementById("page-content"));
};
