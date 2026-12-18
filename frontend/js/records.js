/**
 * ScholarAim — School Records (Schedule, Teachers, Interim Progress, Transcript, Attendance)
 */

window.renderRecordsSection = async function (container, recordType) {
  container.innerHTML = `<div class="card muted">Loading school records...</div>`;
  try {
    const data = await api("/api/records");

    if (recordType === "schedule") {
      renderScheduleView(container, data);
    } else if (recordType === "teachers") {
      renderTeachersView(container, data);
    } else if (recordType === "interim") {
      renderInterimView(container, data);
    } else if (recordType === "transcript") {
      renderTranscriptView(container, data);
    } else if (recordType === "attendance") {
      renderAttendanceView(container, data);
    } else {
      renderScheduleView(container, data);
    }
  } catch (err) {
    container.innerHTML = `<div class="card alert-error">${esc(err.message)}</div>`;
  }
};

function renderScheduleView(container, data) {
  container.innerHTML = `
    <div class="row-between" style="margin-bottom: 16px;">
      <div>
        <h1 style="margin: 0; font-size: 1.5rem;">Schedule</h1>
        <p class="muted small" style="margin: 0;">Your A-day and B-day classes, in order.</p>
      </div>
      <button class="btn btn-secondary btn-sm" onclick="api('/api/hac/refresh', {method:'POST'}).then(()=>renderRecordsSection(document.getElementById('page-content'), 'schedule'))">Refresh</button>
    </div>

    <div class="grid-2">
      <!-- A Day Column -->
      <div class="card">
        <div class="row-between" style="margin-bottom: 12px; border-bottom: 1px solid var(--border); padding-bottom: 8px;">
          <h2 style="margin: 0; font-size: 1.15rem;">A Day</h2>
          <span class="pill pill-indigo">${data.a_day.length} periods</span>
        </div>
        ${data.a_day.map(c => `
          <div class="list-row" style="background: var(--surface-muted); margin-bottom: 8px;">
            <div style="font-weight: 800; font-size: 1.2rem; width: 28px; color: var(--accent);">${esc(c.period)}</div>
            <div style="flex: 1;">
              <strong>${esc(c.name)}</strong>
              <div class="muted small">${esc(c.course_code)} · Room ${esc(c.room || '—')} · ${esc(c.teacher_name || 'Teacher')}</div>
            </div>
          </div>
        `).join("")}
      </div>

      <!-- B Day Column -->
      <div class="card">
        <div class="row-between" style="margin-bottom: 12px; border-bottom: 1px solid var(--border); padding-bottom: 8px;">
          <h2 style="margin: 0; font-size: 1.15rem;">B Day</h2>
          <span class="pill pill-amber">${data.b_day.length} periods</span>
        </div>
        ${data.b_day.map(c => `
          <div class="list-row" style="background: var(--surface-muted); margin-bottom: 8px;">
            <div style="font-weight: 800; font-size: 1.2rem; width: 28px; color: var(--accent-secondary);">${esc(c.period)}</div>
            <div style="flex: 1;">
              <strong>${esc(c.name)}</strong>
              <div class="muted small">${esc(c.course_code)} · Room ${esc(c.room || '—')} · ${esc(c.teacher_name || 'Teacher')}</div>
            </div>
          </div>
        `).join("")}
      </div>
    </div>
  `;
}

function renderTeachersView(container, data) {
  container.innerHTML = `
    <div class="row-between" style="margin-bottom: 16px;">
      <div>
        <h1 style="margin: 0; font-size: 1.5rem;">Teachers</h1>
        <p class="muted small" style="margin: 0;">Tap an email to message a teacher or copy their address.</p>
      </div>
      <button class="btn btn-secondary btn-sm" onclick="api('/api/hac/refresh', {method:'POST'}).then(()=>renderRecordsSection(document.getElementById('page-content'), 'teachers'))">Refresh</button>
    </div>

    <div class="grid-2">
      ${data.teachers.map(t => {
        const initials = t.name.split(" ").map(w => w[0]).join("").slice(0, 2).toUpperCase();
        return `
          <div class="card" style="margin-bottom: 0;">
            <div style="display: flex; gap: 12px; align-items: flex-start; margin-bottom: 10px;">
              <div class="brand-badge brand-badge-sm" style="flex-shrink: 0; background: var(--surface-muted); color: var(--accent); border: 1px solid var(--border);">
                ${initials}
              </div>
              <div style="flex: 1;">
                <strong style="font-size: 1rem;">${esc(t.name)}</strong>
                <div class="muted small" style="margin-top: 2px;">${esc(t.courses.join(" • "))}</div>
              </div>
            </div>
            <div style="display: flex; gap: 8px; margin-top: 12px;">
              <a href="mailto:${esc(t.email)}" class="btn btn-secondary btn-sm" style="flex: 1; text-decoration: none;">
                ✉️ ${esc(t.email || 'Email')}
              </a>
              <button type="button" class="btn btn-ghost btn-sm" onclick="navigator.clipboard.writeText('${esc(t.email)}'); alert('Email copied!');">
                Copy
              </button>
            </div>
          </div>
        `;
      }).join("")}
    </div>
  `;
}

function renderInterimView(container, data) {
  const dates = [...new Set(data.interim.map(r => r.report_date))];
  const activeDate = window.activeInterimDate || dates[0];
  window.activeInterimDate = activeDate;

  const currentRows = data.interim.filter(r => r.report_date === activeDate);

  container.innerHTML = `
    <div class="row-between" style="margin-bottom: 16px;">
      <div>
        <h1 style="margin: 0; font-size: 1.5rem;">Interim Progress</h1>
        <p class="muted small" style="margin: 0;">Mid-quarter progress reports from HAC.</p>
      </div>
      <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
        ${typeof renderBlurGradesButton === "function" ? renderBlurGradesButton() : ""}
        <button class="btn btn-secondary btn-sm" onclick="api('/api/hac/refresh', {method:'POST'}).then(()=>renderRecordsSection(document.getElementById('page-content'), 'interim'))">Refresh</button>
      </div>
    </div>

    <div class="guide-tabs" style="margin-bottom: 14px;">
      ${dates.map(d => `
        <button type="button" class="pill-tab ${d === activeDate ? 'active' : ''}" onclick="window.activeInterimDate='${d}'; renderRecordsSection(document.getElementById('page-content'), 'interim')">
          ${d}
        </button>
      `).join("")}
    </div>

    <div class="card">
      <div style="overflow-x: auto;">
        <table style="width: 100%; border-collapse: collapse; font-size: 0.9rem;">
          <thead>
            <tr style="border-bottom: 1px solid var(--border); text-align: left;">
              <th style="padding: 8px 4px; width: 44px;">Period</th>
              <th style="padding: 8px 6px;">Class</th>
              <th style="padding: 8px 6px;">Teacher</th>
              <th style="padding: 8px 6px; width: 70px;">Room</th>
              <th style="padding: 8px 6px; text-align: right; width: 80px;">Progress</th>
            </tr>
          </thead>
          <tbody>
            ${currentRows.map(r => `
              <tr style="border-bottom: 1px solid var(--border);">
                <td style="padding: 8px 4px; font-weight: 700; color: var(--accent);">${esc(r.period)}</td>
                <td style="padding: 8px 6px;"><strong>${esc(r.course_name)}</strong></td>
                <td style="padding: 8px 6px;" class="muted">${esc(r.teacher_name)}</td>
                <td style="padding: 8px 6px;" class="muted">${esc(r.room)}</td>
                <td style="padding: 8px 6px; text-align: right; font-weight: 700;">
                  <span class="pill pill-success grade-sensitive" tabindex="0">${esc(r.progress_grade)}%</span>
                </td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderTranscriptView(container, data) {
  // Group transcript by school year & grade level
  const groups = {};
  data.transcript.forEach(t => {
    const key = `${t.school_year} · ${t.grade_level}`;
    groups[key] = groups[key] || [];
    groups[key].push(t);
  });

  const totalEarnedCredits = (data.transcript || []).reduce((acc, c) => acc + (Number(c.credits) || 0), 0);
  const fmtCr = (v) => Number(v || 0).toFixed(2).replace(/\.?0+$/, "");

  container.innerHTML = `
    <div class="row-between" style="margin-bottom: 16px; flex-wrap: wrap; gap: 8px;">
      <div>
        <h1 style="margin: 0; font-size: 1.5rem;">Transcript</h1>
        <p class="muted small" style="margin: 0;">Full academic history by school year from HAC.</p>
      </div>
      <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
        ${typeof renderBlurGradesButton === "function" ? renderBlurGradesButton() : ""}
        <span class="pill pill-indigo">Total Earned: ${fmtCr(totalEarnedCredits)} cr</span>
        <button class="btn btn-secondary btn-sm" onclick="api('/api/hac/refresh', {method:'POST'}).then(()=>renderRecordsSection(document.getElementById('page-content'), 'transcript'))">Refresh</button>
      </div>
    </div>

    ${Object.entries(groups).map(([groupTitle, courses]) => {
      const totalCredits = courses.reduce((acc, c) => acc + (Number(c.credits) || 0), 0);
      return `
        <div class="card">
          <div class="row-between" style="margin-bottom: 12px; border-bottom: 1px solid var(--border); padding-bottom: 8px;">
            <h2 style="margin: 0; font-size: 1.15rem;">${esc(groupTitle)}</h2>
            <span class="pill">Credits Earned: ${fmtCr(totalCredits)}</span>
          </div>
          <div style="overflow-x: auto;">
            <table style="width: 100%; border-collapse: collapse; font-size: 0.9rem;">
              <thead>
                <tr style="border-bottom: 1px solid var(--border); text-align: left;">
                  <th style="padding: 8px 6px;">Course</th>
                  <th style="padding: 8px 6px; width: 64px;">Sem 1</th>
                  <th style="padding: 8px 6px; width: 64px;">Sem 2</th>
                  <th style="padding: 8px 6px; width: 64px;">Final</th>
                  <th style="padding: 8px 6px; text-align: right; width: 60px;">Credit</th>
                </tr>
              </thead>
              <tbody>
                ${courses.map(c => `
                  <tr style="border-bottom: 1px solid var(--border);">
                    <td style="padding: 8px 6px;">
                      <strong>${esc(c.name)}</strong>
                      ${c.is_ea ? '<span class="pill pill-amber" style="font-size: 0.7rem; padding: 1px 6px; margin-left: 4px;">EA</span>' : ''}
                      <div class="muted small">${esc(c.course_code)} · ${esc(c.tier)}</div>
                    </td>
                    <td style="padding: 8px 6px;">${c.sem1 !== null ? '<span class="pill pill-success grade-sensitive" tabindex="0">' + c.sem1 + '%</span>' : (c.is_ea ? '<span class="pill">P</span>' : 'N/A')}</td>
                    <td style="padding: 8px 6px;">${c.sem2 !== null ? '<span class="pill pill-success grade-sensitive" tabindex="0">' + c.sem2 + '%</span>' : (c.is_ea ? '<span class="pill">P</span>' : 'N/A')}</td>
                    <td style="padding: 8px 6px;">${c.final_grade !== null ? '<span class="pill pill-success grade-sensitive" tabindex="0">' + c.final_grade + '%</span>' : 'N/A'}</td>
                    <td style="padding: 8px 6px; text-align: right; font-weight: 600;">${fmtCr(c.credits)}</td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>
        </div>
      `;
    }).join("")}
  `;
}

window.attendanceViewYear = window.attendanceViewYear ?? new Date().getFullYear();
window.attendanceViewMonth = window.attendanceViewMonth ?? new Date().getMonth(); // 0-indexed
window.attendanceSelectedDate = window.attendanceSelectedDate || null;
window.showAttendanceLogForm = window.showAttendanceLogForm || false;
window.lastRecordsData = window.lastRecordsData || null;

function parseAttendancePeriodLabel(details) {
  const m = String(details || "").match(/\[periods:([^,\]]+)/i);
  if (!m) return "All Periods";
  const raw = m[1].trim().toLowerCase();
  if (raw === "all") return "All Periods (Full Day)";
  const parts = raw.split(",").map(s => s.trim().toUpperCase()).filter(Boolean);
  if (parts.length === 1) return parts[0] === "ADV" ? "Advisory Only" : `Period ${parts[0]} Only`;
  return `Periods ${parts.join(", ")}`;
}

function renderAttendanceView(container, data) {
  window.lastRecordsData = data;
  const now = new Date();
  const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

  const viewYear = window.attendanceViewYear;
  const viewMonth = window.attendanceViewMonth;
  const monthNames = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"
  ];
  const monthName = `${monthNames[viewMonth]} ${viewYear}`;
  const monthNumStr = String(viewMonth + 1).padStart(2, "0");

  const firstDay = new Date(viewYear, viewMonth, 1).getDay(); // Sunday=0
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();

  // Group events by YYYY-MM-DD so multiple incidents on one day never overwrite each other
  const eventMap = {};
  (data.attendance || []).forEach(a => {
    if (!eventMap[a.event_date]) eventMap[a.event_date] = [];
    eventMap[a.event_date].push(a);
  });

  const closedSet = new Set(data.school_closed_dates || []);
  const summary = data.attendance_summary || {
    school_days_elapsed: 1,
    present_days: 1,
    absences: 0,
    excused_absences: 0,
    unexcused_absences: 0,
    sem_absences: 0,
    tardies: 0,
    early_dismissals: 0,
    school_activities: 0,
    attendance_rate: 100.0,
    texas_max_absences_sem: 8,
    texas_on_track: true,
    is_demo: false,
    last_synced_at: ""
  };

  function getEventStyle(ev) {
    const cat = String(ev.category || "").toLowerCase();
    const det = String(ev.details || "").toLowerCase();
    if (det.includes("color:red") || cat.includes("unexcused") || cat.includes("unresolved") || cat === "absence") {
      return { bg: "rgba(220, 38, 38, 0.22)", border: "#dc2626", badge: "Unexcused", pill: "pill-danger" };
    }
    if (det.includes("color:yellow") || cat.includes("excused")) {
      return { bg: "rgba(250, 204, 21, 0.28)", border: "#eab308", badge: "Excused", pill: "pill-amber" };
    }
    if (det.includes("color:blue") || cat.includes("tardy")) {
      return { bg: "rgba(37, 99, 235, 0.22)", border: "#2563eb", badge: "Tardy", pill: "pill-indigo" };
    }
    if (det.includes("color:brown") || cat.includes("leaving") || cat.includes("early")) {
      return { bg: "rgba(153, 102, 0, 0.26)", border: "#996600", badge: "Early", pill: "pill-amber" };
    }
    if (det.includes("color:green") || cat.includes("activity") || cat.includes("school")) {
      return { bg: "rgba(22, 163, 74, 0.22)", border: "#16a34a", badge: "Activity", pill: "pill-success" };
    }
    return { bg: "rgba(245, 158, 11, 0.18)", border: "var(--accent-secondary)", badge: "Event", pill: "pill-amber" };
  }

  let calDaysHtml = "";
  for (let i = 0; i < firstDay; i++) {
    calDaysHtml += `<div class="cal-day cal-empty"></div>`;
  }

  for (let d = 1; d <= daysInMonth; d++) {
    const dStr = String(d).padStart(2, "0");
    const dateKey = `${viewYear}-${monthNumStr}-${dStr}`;
    const dayOfWeek = new Date(viewYear, viewMonth, d).getDay();
    const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
    const isClosed = isWeekend || closedSet.has(dateKey);
    const isToday = dateKey === todayKey;
    const isSelected = window.attendanceSelectedDate === dateKey;
    const dayEvents = eventMap[dateKey] || [];

    let dotClass = "";
    let bgStyle = isClosed ? "background: rgba(148, 163, 184, 0.22); opacity: 0.72;" : "";
    let badgeText = isClosed && !isWeekend ? "Closed" : "";
    let tooltip = isToday ? "Today" : (isClosed && !isWeekend ? "School Closed" : "");

    if (dayEvents.length) {
      const st = getEventStyle(dayEvents[0]);
      dotClass = "cal-flagged";
      bgStyle = `background: ${st.bg}; border: 1.5px solid ${st.border};`;
      badgeText = dayEvents.length > 1 ? `${st.badge} (${dayEvents.length})` : st.badge;
      tooltip = dayEvents.map(e => String(e.details).split(" [")[0]).join(" | ");
    }

    if (isToday) {
      bgStyle += " box-shadow: inset 0 0 0 2px var(--accent);";
    }
    if (isSelected) {
      bgStyle += " outline: 2px solid var(--text);";
    }

    calDaysHtml += `
      <div class="cal-day ${dotClass}" style="${bgStyle} cursor: pointer;" title="${esc(tooltip)}" onclick="selectAttendanceDay('${dateKey}')">
        <span class="cal-date-num">${d}${isToday ? ' ·' : ''}</span>
        ${badgeText ? `<span class="cal-badge">${esc(badgeText)}</span>` : (isToday ? `<span class="cal-badge" style="color: var(--accent);">Today</span>` : '')}
      </div>
    `;
  }

  const allAttendance = data.attendance || [];
  const filteredAttendance = window.attendanceSelectedDate
    ? allAttendance.filter(a => a.event_date === window.attendanceSelectedDate)
    : allAttendance;

  const logFormHtml = window.showAttendanceLogForm ? `
    <form class="card" style="margin-bottom: 16px; background: var(--surface-muted); border: 1px dashed var(--accent);" onsubmit="submitManualAttendance(event)">
      <div class="small" style="font-weight: 700; color: var(--accent); margin-bottom: 10px;">Log Attendance Note (preserved across HAC syncs)</div>
      <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px;">
        <input type="date" id="att-log-date" value="${window.attendanceSelectedDate || todayKey}" style="margin-bottom: 0;" required />
        <select id="att-log-cat" style="margin-bottom: 0;">
          <option value="Excused Absence">Excused Absence</option>
          <option value="Unexcused Absence">Unexcused Absence</option>
          <option value="Tardy">Tardy</option>
          <option value="Leaving Early">Leaving Early</option>
          <option value="School Activity">School Activity / Medical (Present)</option>
        </select>
        <input type="text" id="att-log-periods" placeholder="Periods (e.g. all, 1, 4)" value="all" style="margin-bottom: 0;" />
        <input type="text" id="att-log-details" placeholder="Reason / note (e.g. Doctor appointment)" style="margin-bottom: 0;" />
      </div>
      <div style="display: flex; gap: 8px; justify-content: flex-end; margin-top: 10px;">
        <button type="button" class="btn btn-ghost btn-sm" onclick="toggleAttendanceLogForm(false)">Cancel</button>
        <button type="submit" class="btn btn-primary btn-sm">Save Entry</button>
      </div>
    </form>
  ` : "";

  container.innerHTML = `
    <div class="row-between" style="margin-bottom: 16px; flex-wrap: wrap; gap: 10px;">
      <div>
        <h1 style="margin: 0; font-size: 1.5rem;">Attendance</h1>
        <p class="muted small" style="margin: 0;">
          Accurate school-year attendance calendar, period breakdown &amp; Texas 90% rule tracking.
          ${summary.last_synced_at ? ` · Last HAC sync: ${esc(summary.last_synced_at)}` : ""}
        </p>
      </div>
      <div style="display: flex; gap: 8px; flex-wrap: wrap;">
        <button type="button" class="btn btn-secondary btn-sm" onclick="toggleAttendanceLogForm()">
          ${window.showAttendanceLogForm ? "Close" : "+ Log Note"}
        </button>
        <button type="button" class="btn btn-primary btn-sm" onclick="syncAttendanceFromHac(${summary.is_demo ? 'true' : 'false'})">
          ${summary.is_demo ? "Refresh" : "↻ Sync from HAC"}
        </button>
      </div>
    </div>

    ${logFormHtml}

    <!-- Accurate Summary Stats -->
    <div class="grid-3" style="margin-bottom: 16px;">
      <div class="card">
        <div class="small muted">Attendance Rate</div>
        <div class="stat-value">${Number(summary.attendance_rate).toFixed(1).replace(/\.0$/, "")}%</div>
        <div class="small muted" style="margin-top: 4px;">
          ${summary.present_days} of ${summary.school_days_elapsed} school days ·
          <span style="color: ${summary.texas_on_track ? 'var(--success, #16a34a)' : 'var(--danger, #dc2626)'}; font-weight: 600;">
            ${summary.texas_on_track ? "On track" : "At risk"} (${summary.sem_absences}/${summary.texas_max_absences_sem} TX 90% rule)
          </span>
        </div>
      </div>
      <div class="card">
        <div class="small muted">Absences</div>
        <div class="stat-value">${summary.absences}</div>
        <div class="small muted" style="margin-top: 4px;">
          ${summary.excused_absences ?? 0} excused · ${summary.unexcused_absences ?? 0} unexcused
          ${summary.school_activities ? ` · ${summary.school_activities} green activit${summary.school_activities === 1 ? "y" : "ies"} excluded` : ""}
        </div>
      </div>
      <div class="card">
        <div class="small muted">Tardies &amp; Early Leaves</div>
        <div class="stat-value">${summary.tardies + summary.early_dismissals}</div>
        <div class="small muted" style="margin-top: 4px;">${summary.tardies} ${summary.tardies === 1 ? "tardy" : "tardies"} · ${summary.early_dismissals} ${summary.early_dismissals === 1 ? "early dismissal" : "early dismissals"}</div>
      </div>
    </div>

    <!-- Monthly Calendar View with Prev/Today/Next Navigation -->
    <div class="card" style="margin-bottom: 16px;">
      <div class="row-between" style="margin-bottom: 12px; flex-wrap: wrap; gap: 10px;">
        <div style="display: flex; align-items: center; gap: 8px;">
          <button type="button" class="btn btn-secondary btn-sm" onclick="changeAttendanceMonth(-1)" aria-label="Previous month">‹</button>
          <h2 style="margin: 0; font-size: 1.15rem; min-width: 155px; text-align: center;">📅 ${monthName}</h2>
          <button type="button" class="btn btn-secondary btn-sm" onclick="changeAttendanceMonth(1)" aria-label="Next month">›</button>
          <button type="button" class="btn btn-ghost btn-sm" onclick="jumpAttendanceToday()">Today</button>
        </div>
        <div style="display: flex; gap: 10px; font-size: 0.76rem; flex-wrap: wrap;">
          <span style="display: flex; align-items: center; gap: 4px;"><span style="width: 10px; height: 10px; border-radius: 3px; background: #eab308; display: inline-block;"></span> Excused</span>
          <span style="display: flex; align-items: center; gap: 4px;"><span style="width: 10px; height: 10px; border-radius: 3px; background: #dc2626; display: inline-block;"></span> Unexcused</span>
          <span style="display: flex; align-items: center; gap: 4px;"><span style="width: 10px; height: 10px; border-radius: 3px; background: #2563eb; display: inline-block;"></span> Tardy</span>
          <span style="display: flex; align-items: center; gap: 4px;"><span style="width: 10px; height: 10px; border-radius: 3px; background: #996600; display: inline-block;"></span> Leaving Early</span>
          <span style="display: flex; align-items: center; gap: 4px;"><span style="width: 10px; height: 10px; border-radius: 3px; background: #16a34a; display: inline-block;"></span> Activity/Present</span>
          <span style="display: flex; align-items: center; gap: 4px;"><span style="width: 10px; height: 10px; border-radius: 3px; background: #94a3b8; display: inline-block;"></span> Closed</span>
        </div>
      </div>

      <div class="cal-grid">
        <div class="cal-header">Sun</div>
        <div class="cal-header">Mon</div>
        <div class="cal-header">Tue</div>
        <div class="cal-header">Wed</div>
        <div class="cal-header">Thu</div>
        <div class="cal-header">Fri</div>
        <div class="cal-header">Sat</div>
        ${calDaysHtml}
      </div>
    </div>

    <!-- Flagged Incidents Detailed Breakdown -->
    <div class="card">
      <div class="row-between" style="margin-bottom: 12px; flex-wrap: wrap; gap: 8px;">
        <h2 style="font-size: 1.15rem; margin: 0;">
          ${window.attendanceSelectedDate ? `Records for ${esc(window.attendanceSelectedDate)}` : "Flagged days & impacted periods (Full School Year)"}
        </h2>
        ${window.attendanceSelectedDate ? `<button type="button" class="btn btn-ghost btn-sm" onclick="selectAttendanceDay(null)">Show all days</button>` : ""}
      </div>
      ${filteredAttendance.length ? filteredAttendance.map(a => {
        const st = getEventStyle(a);
        const cleanDetails = String(a.details || "").split(" [")[0];
        const periodHighlight = parseAttendancePeriodLabel(a.details);
        const borderColor = st.border;
        const pillClass = st.pill;

        return `
          <div class="list-row" style="background: var(--surface-muted); margin-bottom: 10px; border-left: 4px solid ${borderColor};">
            <div style="flex: 1;">
              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <strong style="font-size: 0.95rem;">${esc(a.event_date)} (${esc(a.day_label || 'Day')})</strong>
                <span class="pill ${pillClass}" style="font-size: 0.75rem;">
                  ${esc(a.category)}
                </span>
              </div>
              <div style="margin-top: 4px; font-weight: 500;">${esc(cleanDetails)}</div>
            </div>
            <div style="display: flex; align-items: center; gap: 8px;">
              <span class="pill" style="font-weight: 600;">
                ${esc(periodHighlight)}
              </span>
              <button type="button" class="btn btn-ghost btn-sm" title="Remove entry" onclick="deleteAttendanceEntry(${a.id})">✕</button>
            </div>
          </div>
        `;
      }).join("") : `
        <p class="muted small" style="margin: 0;">
          ${window.attendanceSelectedDate
            ? `No absences, tardies, or flags recorded on ${esc(window.attendanceSelectedDate)} — Present all day!`
            : (summary.is_demo
                ? "No attendance incidents recorded."
                : "No attendance incidents synced yet. Click <strong>↻ Sync from HAC</strong> above to pull your full school-year attendance directly from Home Access Center (or 100% present if HAC has no flagged days).")}
        </p>
      `}
    </div>
  `;
}

window.changeAttendanceMonth = function (delta) {
  let m = window.attendanceViewMonth + delta;
  let y = window.attendanceViewYear;
  if (m < 0) { m = 11; y -= 1; }
  if (m > 11) { m = 0; y += 1; }
  window.attendanceViewMonth = m;
  window.attendanceViewYear = y;
  if (window.lastRecordsData) {
    renderAttendanceView(document.getElementById("page-content"), window.lastRecordsData);
  }
};

window.jumpAttendanceToday = function () {
  const now = new Date();
  window.attendanceViewYear = now.getFullYear();
  window.attendanceViewMonth = now.getMonth();
  window.attendanceSelectedDate = null;
  if (window.lastRecordsData) {
    renderAttendanceView(document.getElementById("page-content"), window.lastRecordsData);
  }
};

window.selectAttendanceDay = function (dateKey) {
  window.attendanceSelectedDate = window.attendanceSelectedDate === dateKey ? null : dateKey;
  if (window.lastRecordsData) {
    renderAttendanceView(document.getElementById("page-content"), window.lastRecordsData);
  }
};

window.toggleAttendanceLogForm = function (forceState) {
  window.showAttendanceLogForm = typeof forceState === "boolean" ? forceState : !window.showAttendanceLogForm;
  if (window.lastRecordsData) {
    renderAttendanceView(document.getElementById("page-content"), window.lastRecordsData);
  }
};

window.submitManualAttendance = async function (e) {
  e.preventDefault();
  const event_date = document.getElementById("att-log-date").value;
  const category = document.getElementById("att-log-cat").value;
  const periods = document.getElementById("att-log-periods").value.trim() || "all";
  const details = document.getElementById("att-log-details").value.trim();
  try {
    await api("/api/records/attendance", {
      method: "POST",
      body: JSON.stringify({ event_date, category, periods, details })
    });
    window.showAttendanceLogForm = false;
    await renderRecordsSection(document.getElementById("page-content"), "attendance");
  } catch (err) {
    alert("Could not save attendance entry: " + err.message);
  }
};

window.deleteAttendanceEntry = async function (eventId) {
  if (!confirm("Remove this attendance entry?")) return;
  await api(`/api/records/attendance/${eventId}`, { method: "DELETE" });
  await renderRecordsSection(document.getElementById("page-content"), "attendance");
};

window.syncAttendanceFromHac = async function (isDemo) {
  if (isDemo) {
    await api("/api/hac/refresh", { method: "POST" });
    await renderRecordsSection(document.getElementById("page-content"), "attendance");
    return;
  }
  if (typeof window.openConnectModal === "function") {
    window.openConnectModal();
  } else {
    alert("Sign in with your HAC credentials via Connect HAC & Canvas at the top right to pull your latest monthly attendance.");
  }
};
