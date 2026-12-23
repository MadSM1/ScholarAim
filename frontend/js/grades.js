/**
 * ScholarAim — Grades, GPA Calculator, and Trends Frontend (Phase 2)
 */

window.gradesSubTab = window.gradesSubTab || "grades";
window.activeQuarter = window.activeQuarter || "q2";
window.expandedClassIds = window.expandedClassIds || new Set();

window.renderGradesSection = async function (container) {
  container.innerHTML = `<div class="card muted">Loading grades &amp; GPA...</div>`;
  
  const subTab = window.gradesSubTab;
  
  // Render subtab header pills: Grades | GPA | Trends
  const headerHtml = `
    <div class="row-between" style="margin-bottom: 16px; flex-wrap: wrap; gap: 10px;">
      <h1 style="margin: 0; font-size: 1.6rem;">${subTab === "grades" ? "Grades" : subTab === "gpa" ? "GPA Calculator" : "Trends"}</h1>
      <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
        ${typeof renderBlurGradesButton === "function" ? renderBlurGradesButton() : ""}
        <div class="desktop-nav" style="display: flex;">
          <button type="button" class="nav-pill ${subTab === "grades" ? "active" : ""}" onclick="switchGradesSubTab('grades')">Grades</button>
          <button type="button" class="nav-pill ${subTab === "gpa" ? "active" : ""}" onclick="switchGradesSubTab('gpa')">GPA</button>
          <button type="button" class="nav-pill ${subTab === "trends" ? "active" : ""}" onclick="switchGradesSubTab('trends')">Trends</button>
        </div>
      </div>
    </div>
    <div id="grades-subtab-content"></div>
  `;
  container.innerHTML = headerHtml;
  
  const subContent = document.getElementById("grades-subtab-content");
  if (subTab === "grades") {
    await renderGradesSubTab(subContent);
  } else if (subTab === "gpa") {
    await renderGpaSubTab(subContent);
  } else {
    await renderTrendsSubTab(subContent);
  }
};

window.switchGradesSubTab = function(tab) {
  window.gradesSubTab = tab;
  window.renderGradesSection(document.getElementById("page-content"));
};

/* =========================================================================
   1. GRADES PORTAL (Q1-Q4, Expandable Assignments, Ephemeral What-If Calculator)
   ========================================================================= */

// Ephemeral in-memory What-If state (scoped per quarter): resets automatically on page refresh
window.whatIfByQuarter = {};
window.whatIfUi = { openAddClassId: null, editingKey: null };
window.gradesRawCache = null;

function getActiveWhatIfBucket() {
  const q = window.activeQuarter || "q2";
  if (!window.whatIfByQuarter[q]) {
    window.whatIfByQuarter[q] = { addedByClass: {}, editedByAssign: {} };
  }
  return window.whatIfByQuarter[q];
}

function letterFromPercentJs(pct) {
  if (pct === null || pct === undefined || isNaN(pct)) return "N/A";
  if (pct >= 97) return "A+";
  if (pct >= 93) return "A";
  if (pct >= 90) return "A-";
  if (pct >= 87) return "B+";
  if (pct >= 83) return "B";
  if (pct >= 80) return "B-";
  if (pct >= 77) return "C+";
  if (pct >= 73) return "C";
  if (pct >= 70) return "C-";
  return "F";
}

function gpaPointsForGradeJs(pct, tier) {
  const tierMax = { AP: 6.0, Adv: 5.5, Reg: 5.0 };
  if (pct === null || pct === undefined || isNaN(pct) || !(tier in tierMax)) {
    return null;
  }
  const rounded = Math.floor(Number(pct) + 0.5);
  const uw = rounded >= 90 ? 4.0 : rounded >= 80 ? 3.0 : rounded >= 70 ? 2.0 : 0.0;
  const w = rounded < 70 ? 0.0 : Math.round((tierMax[tier] - (100.0 - rounded) * 0.1) * 1000) / 1000;
  return { uw, w };
}

function hasAnyWhatIfChanges() {
  const q = window.activeQuarter || "q2";
  const st = window.whatIfByQuarter[q];
  if (!st) return false;
  const hasAdded = Object.values(st.addedByClass || {}).some(arr => arr && arr.length > 0);
  const hasEdited = Object.keys(st.editedByAssign || {}).length > 0;
  return hasAdded || hasEdited;
}

function classHasWhatIfChanges(classId, origAssignments) {
  const q = window.activeQuarter || "q2";
  const st = window.whatIfByQuarter[q];
  if (!st) return false;
  if ((st.addedByClass[classId] || []).length > 0) return true;
  return (origAssignments || []).some(a => st.editedByAssign[a.id] !== undefined);
}

window.resetAllWhatIfGrades = function(event) {
  if (event) event.stopPropagation();
  window.whatIfByQuarter = {};
  window.whatIfUi = { openAddClassId: null, editingKey: null };
  renderGradesSubTab(document.getElementById("grades-subtab-content"), { skipFetch: true, preserveScroll: true });
};

window.clearClassWhatIfs = function(classId, event) {
  if (event) event.stopPropagation();
  const st = getActiveWhatIfBucket();
  delete st.addedByClass[classId];
  const rawCls = (window.gradesRawCache?.classes || []).find(c => c.id === classId);
  if (rawCls && rawCls.assignments) {
    for (const a of rawCls.assignments) {
      delete st.editedByAssign[a.id];
    }
  }
  if (window.whatIfUi.openAddClassId === classId) window.whatIfUi.openAddClassId = null;
  window.whatIfUi.editingKey = null;
  renderGradesSubTab(document.getElementById("grades-subtab-content"), { skipFetch: true, preserveScroll: true });
};

function computeSingleClassWithWhatIf(origClass, addedList, editedByAssign, activeQuarter) {
  const origAssignments = origClass.assignments || [];
  const hasAdded = (addedList || []).length > 0;
  const hasEdited = origAssignments.some(a => editedByAssign[a.id] !== undefined);
  const hasChanges = hasAdded || hasEdited;

  const toPct = item => (Number(item.score) / (Number(item.total_points) || 100.0)) * 100.0;
  const avgArr = arr => (arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : null);

  const origAssess = origAssignments.filter(a => a.score !== null && a.score !== undefined && a.category === "Assessments").map(toPct);
  const origProg = origAssignments.filter(a => a.score !== null && a.score !== undefined && a.category !== "Assessments").map(toPct);
  const origAssessAvg = avgArr(origAssess);
  const origProgAvg = avgArr(origProg);

  const activePctNum = origClass.active_percent !== null && origClass.active_percent !== undefined
    ? Number(origClass.active_percent)
    : null;

  const matchesAssess100 = activePctNum !== null && origAssess.length > 0 && Math.abs(origAssessAvg - activePctNum) < 0.25;
  const matchesWeighted6040 = activePctNum !== null && origAssess.length > 0 && origProg.length > 0 &&
    Math.abs((origAssessAvg * 0.6 + origProgAvg * 0.4) - activePctNum) < 0.5;
  const progressCountsZero = matchesAssess100 && origProg.length > 0;

  if (!hasChanges) {
    return {
      ...origClass,
      orig_active_percent: origClass.active_percent,
      has_whatif: false,
      progress_counts_zero: progressCountsZero,
      assignments: origAssignments
    };
  }

  // Merge What-If additions (at top) + existing assignments with any score overrides
  const mergedAssignments = [
    ...(addedList || []).map(wi => ({ ...wi, isWhatIf: true })),
    ...origAssignments.map(a => {
      const override = editedByAssign[a.id];
      if (!override) return a;
      return {
        ...a,
        score: override.score,
        total_points: override.total_points,
        orig_score: a.score,
        orig_total_points: a.total_points,
        isEditedWhatIf: true
      };
    })
  ];

  const newAssess = mergedAssignments.filter(a => a.score !== null && a.score !== undefined && a.category === "Assessments").map(toPct);
  const newProg = mergedAssignments.filter(a => a.score !== null && a.score !== undefined && a.category !== "Assessments").map(toPct);
  const newAssessAvg = avgArr(newAssess);
  const newProgAvg = avgArr(newProg);

  const wiItems = [
    ...(addedList || []),
    ...mergedAssignments.filter(a => a.isEditedWhatIf)
  ].filter(a => a.score !== null && a.score !== undefined);

  let newActivePercent = origClass.active_percent;

  if (activePctNum === null) {
    // Unstarted quarter (e.g. Q3/Q4): compute purely from What-If items
    const wiAssess = wiItems.filter(a => a.category === "Assessments").map(toPct);
    const wiProg = wiItems.filter(a => a.category !== "Assessments").map(toPct);
    newActivePercent = wiAssess.length ? avgArr(wiAssess) : avgArr(wiProg);
  } else if (matchesAssess100) {
    newActivePercent = newAssessAvg !== null ? newAssessAvg : activePctNum;
  } else if (matchesWeighted6040 && newAssessAvg !== null && newProgAvg !== null) {
    newActivePercent = newAssessAvg * 0.6 + newProgAvg * 0.4;
  } else {
    // Baseline blend fallback (e.g. Band E with 0 graded rows, or Q1 prior-quarter standalone grade)
    const wiAssessPcts = wiItems.filter(a => a.category === "Assessments").map(toPct);
    const wiAllPcts = wiItems.map(toPct);
    const wiPcts = (progressCountsZero && (wiAssessPcts.length > 0 || origAssess.length > 0)) ? wiAssessPcts : wiAllPcts;
    if (wiPcts.length > 0) {
      const baseWeight = origAssess.length === 0 ? 1 : (activeQuarter === "q2" ? origAssess.length : Math.max(3, origAssess.length));
      newActivePercent = (activePctNum * baseWeight + wiPcts.reduce((s, v) => s + v, 0)) / (baseWeight + wiPcts.length);
    }
  }

  if (newActivePercent !== null && newActivePercent !== undefined) {
    newActivePercent = Math.round(newActivePercent * 100) / 100;
  }

  return {
    ...origClass,
    orig_active_percent: origClass.active_percent,
    active_percent: newActivePercent,
    active_letter: letterFromPercentJs(newActivePercent),
    assessments_avg: newAssessAvg !== null ? Math.round(newAssessAvg * 10) / 10 : null,
    progress_avg: newProgAvg !== null ? Math.round(newProgAvg * 10) / 10 : null,
    assignments: mergedAssignments,
    assignment_count: mergedAssignments.length,
    progress_counts_zero: progressCountsZero,
    has_whatif: true
  };
}

function computeClassesAndGpaWithWhatIf(rawData) {
  const activeQuarter = rawData.quarter || window.activeQuarter || "q2";
  const st = window.whatIfByQuarter[activeQuarter] || { addedByClass: {}, editedByAssign: {} };
  let uwSum = 0;
  let wSum = 0;
  let crSum = 0;

  const computedClasses = (rawData.classes || []).map(origClass => {
    const computed = computeSingleClassWithWhatIf(
      origClass,
      st.addedByClass[origClass.id] || [],
      st.editedByAssign,
      activeQuarter
    );
    const pts = gpaPointsForGradeJs(computed.active_percent, origClass.tier || "Reg");
    if (pts && (origClass.is_included ?? 1)) {
      const cr = Number(origClass.credits ?? 1.0);
      uwSum += pts.uw * cr;
      wSum += pts.w * cr;
      crSum += cr;
    }
    return computed;
  });

  const anyWhatIf = hasAnyWhatIfChanges();
  return {
    classes: computedClasses,
    quarter_weighted_gpa: anyWhatIf ? (crSum ? Math.round((wSum / crSum) * 10000) / 10000 : 0.0) : rawData.quarter_weighted_gpa,
    quarter_unweighted_gpa: anyWhatIf ? (crSum ? Math.round((uwSum / crSum) * 100) / 100 : 0.0) : rawData.quarter_unweighted_gpa,
    orig_quarter_weighted_gpa: rawData.quarter_weighted_gpa,
    orig_quarter_unweighted_gpa: rawData.quarter_unweighted_gpa,
    any_whatif: anyWhatIf
  };
}

async function renderGradesSubTab(container, opts = {}) {
  if (!container) return;
  const prevScroll = opts.preserveScroll ? window.scrollY : null;
  try {
    let rawData = window.gradesRawCache;
    if (!opts.skipFetch || !rawData || rawData.quarter !== window.activeQuarter) {
      rawData = await api(`/api/grades?quarter=${window.activeQuarter}&_t=${Date.now()}`);
      rawData.classes = (rawData.classes || []).filter(c => !c.name.toLowerCase().includes("advisory"));
      window.gradesRawCache = rawData;
    }

    const q = window.activeQuarter;
    const view = computeClassesAndGpaWithWhatIf(rawData);
    const ui = window.whatIfUi;

    const hasAnyQuarterGrades = view.classes.some(c => c.active_percent !== null && c.active_percent !== undefined);
    const hasOrigQuarterGrades = (rawData.classes || []).some(c => c.active_percent !== null && c.active_percent !== undefined);
    const wGpaText = hasAnyQuarterGrades ? view.quarter_weighted_gpa.toFixed(4) : "—";
    const uwGpaText = hasAnyQuarterGrades ? view.quarter_unweighted_gpa.toFixed(2) : "—";
    const origWGpaText = hasOrigQuarterGrades ? view.orig_quarter_weighted_gpa.toFixed(4) : "—";
    const origUwGpaText = hasOrigQuarterGrades ? view.orig_quarter_unweighted_gpa.toFixed(2) : "—";

    // Controls: Q1 Q2 Q3 Q4, Reset What-Ifs, Expand all, Refresh
    const controlsHtml = `
      <div class="row-between" style="margin-bottom: 16px; flex-wrap: wrap; gap: 10px;">
        <div class="guide-tabs" style="margin-bottom: 0;">
          <button type="button" class="pill-tab ${q === 'q1' ? 'active' : ''}" onclick="changeQuarter('q1')">Q1</button>
          <button type="button" class="pill-tab ${q === 'q2' ? 'active' : ''}" onclick="changeQuarter('q2')">Q2</button>
          <button type="button" class="pill-tab ${q === 'q3' ? 'active' : ''}" onclick="changeQuarter('q3')">Q3</button>
          <button type="button" class="pill-tab ${q === 'q4' ? 'active' : ''}" onclick="changeQuarter('q4')">Q4</button>
        </div>
        <div style="display: flex; gap: 8px; flex-wrap: wrap; align-items: center;">
          ${view.any_whatif ? `
            <span class="pill pill-amber" style="font-size: 0.78rem;">What-If Preview Active</span>
            <button type="button" class="btn btn-danger btn-sm" onclick="resetAllWhatIfGrades(event)">Reset What-Ifs</button>
          ` : ""}
          <button type="button" class="btn btn-secondary btn-sm" onclick="toggleExpandAll(${view.classes.length})">
            ${window.expandedClassIds.size >= view.classes.length ? "Collapse all" : "Expand all"}
          </button>
          <button type="button" id="grades-refresh-btn" class="btn btn-secondary btn-sm" onclick="refreshGradesData(event)">Refresh</button>
        </div>
      </div>

      <div class="card" style="margin-bottom: 16px;">
        <div class="row-between" style="flex-wrap: wrap; gap: 10px;">
          <div>
            <div class="small muted" style="text-transform: uppercase; font-weight: 600;">
              ${q.toUpperCase()} GPA (this quarter only)
              ${view.any_whatif ? `<span class="pill pill-amber" style="margin-left: 8px; font-size: 0.7rem; text-transform: none;">What-If</span>` : ""}
            </div>
            <div style="display: flex; gap: 24px; align-items: baseline; margin-top: 6px; flex-wrap: wrap;">
              <div>
                <span class="small muted">Weighted</span>
                <div class="stat-value ${hasAnyQuarterGrades ? "grade-sensitive" : ""}" ${hasAnyQuarterGrades ? 'tabindex="0"' : ""} style="font-size: 1.8rem;">${wGpaText}</div>
                ${view.any_whatif ? `<div class="muted small">Original: <span class="grade-sensitive" tabindex="0">${origWGpaText}</span></div>` : ""}
              </div>
              <div>
                <span class="small muted">Unweighted · 4.0</span>
                <div class="stat-value ${hasAnyQuarterGrades ? "grade-sensitive" : ""}" ${hasAnyQuarterGrades ? 'tabindex="0"' : ""} style="font-size: 1.8rem;">${uwGpaText}</div>
                ${view.any_whatif ? `<div class="muted small">Original: <span class="grade-sensitive" tabindex="0">${origUwGpaText}</span></div>` : ""}
              </div>
            </div>
            ${!hasAnyQuarterGrades ? `<div class="muted small" style="margin-top: 6px;">No grades posted for ${q.toUpperCase()} yet — expand any class to test What-If scores.</div>` : ""}
          </div>
          <button class="btn btn-secondary btn-sm" onclick="switchGradesSubTab('gpa')">Cumulative ›</button>
        </div>
      </div>
    `;

    // Classes List
    const classesHtml = view.classes.map(c => {
      const isExpanded = window.expandedClassIds.has(c.id);
      const hasScore = c.active_percent !== null && c.active_percent !== undefined;
      const pctDisplay = hasScore
        ? `${Number(c.active_percent).toFixed(2).replace(/\.?0+$/, "")}%`
        : "—";
      const origPctDisplay = c.orig_active_percent !== null && c.orig_active_percent !== undefined
        ? `${Number(c.orig_active_percent).toFixed(2).replace(/\.?0+$/, "")}%`
        : "—";
      const pillLabel = hasScore && c.active_letter && c.active_letter !== "N/A"
        ? `${pctDisplay} ${esc(c.active_letter)}`
        : pctDisplay;
      const badgeClass = !hasScore ? "" : c.active_percent >= 90 ? "pill-success" : c.active_percent >= 80 ? "pill-indigo" : "pill-amber";

      let assignmentsHtml = "";
      if (isExpanded) {
        const showAddForm = ui.openAddClassId === c.id;
        const addFormHtml = showAddForm ? `
          <div class="card" style="background: var(--surface-muted); border: 1px dashed var(--accent); padding: 12px; margin-bottom: 10px; cursor: default;" onclick="event.stopPropagation()">
            <div class="small" style="font-weight: 600; margin-bottom: 8px; color: var(--accent);">Add Temporary What-If Grade (resets on page refresh)</div>
            <div style="display: flex; flex-wrap: wrap; gap: 8px; align-items: center;">
              <input type="text" id="wi-title-${c.id}" placeholder="Assignment name (e.g. Unit Test)" value="What-If Test" style="flex: 2; min-width: 150px; margin-bottom: 0; padding: 6px 10px;" onkeydown="if(event.key==='Enter'){event.preventDefault();submitAddWhatIf(${c.id}, event);}" />
              <select id="wi-cat-${c.id}" style="flex: 1; min-width: 150px; margin-bottom: 0; padding: 6px 8px;" onchange="updateAddWhatIfDraftPreview(${c.id})">
                <option value="Assessments" selected>Assessments (Test/Major)</option>
                <option value="Progress">${c.progress_counts_zero ? "Progress (0% weight in HAC)" : "Progress (Daily/Practice)"}</option>
              </select>
              <div style="display: flex; align-items: center; gap: 4px;">
                <input type="number" id="wi-score-${c.id}" value="95" min="0" max="200" step="0.5" style="width: 72px; margin-bottom: 0; padding: 6px 8px; text-align: center;" oninput="updateAddWhatIfDraftPreview(${c.id})" onkeydown="if(event.key==='Enter'){event.preventDefault();submitAddWhatIf(${c.id}, event);}" />
                <span class="muted">/</span>
                <input type="number" id="wi-total-${c.id}" value="100" min="1" max="500" step="1" style="width: 72px; margin-bottom: 0; padding: 6px 8px; text-align: center;" oninput="updateAddWhatIfDraftPreview(${c.id})" onkeydown="if(event.key==='Enter'){event.preventDefault();submitAddWhatIf(${c.id}, event);}" />
              </div>
              <div style="display: flex; gap: 6px;">
                <button type="button" id="wi-submit-${c.id}" class="btn btn-primary btn-sm" onclick="submitAddWhatIf(${c.id}, event)">+ Add Grade</button>
                <button type="button" class="btn btn-ghost btn-sm" onclick="cancelAddWhatIf(event)">Cancel</button>
              </div>
            </div>
            <div id="wi-preview-${c.id}" class="small grade-sensitive" style="margin-top: 8px; font-weight: 600; color: var(--accent);"></div>
          </div>
        ` : "";

        assignmentsHtml = `
          <div style="margin-top: 14px; border-top: 1px solid var(--border); padding-top: 12px; cursor: default;" onclick="event.stopPropagation()">
            <div class="row-between" style="margin-bottom: 10px; flex-wrap: wrap; gap: 8px;">
              <span class="small muted" style="font-weight: 600;">
                Category Averages: Assessments ${c.assessments_avg !== null ? `<span class="grade-sensitive" tabindex="0">${c.assessments_avg}%</span>` : '—'} · Progress ${c.progress_avg !== null ? `<span class="grade-sensitive" tabindex="0">${c.progress_avg}%</span>` : '—'}
              </span>
              <div style="display: flex; gap: 6px; align-items: center;">
                ${c.has_whatif ? `<button type="button" class="btn btn-ghost btn-sm" style="color: var(--danger, #dc2626);" onclick="clearClassWhatIfs(${c.id}, event)">Clear What-Ifs</button>` : ""}
                <button type="button" class="btn btn-secondary btn-sm" onclick="openAddWhatIfForm(${c.id}, event)">+ Add What-If</button>
              </div>
            </div>
            ${c.progress_counts_zero ? `<div class="muted small" style="margin-bottom: 8px;">ℹ️ In this class your HAC average equals your Assessments average, so <strong>Progress</strong> What-Ifs won't change the grade. Use <strong>Assessments</strong> to see an impact.</div>` : ""}
            ${addFormHtml}
            ${c.assignments && c.assignments.length ? c.assignments.map(a => {
              const itemKey = a.isWhatIf ? `wi_${a.id}` : `real_${a.id}`;
              const isEditingThis = ui.editingKey === itemKey;
              const scoreNum = a.score !== null && a.score !== undefined ? Number(a.score) : null;
              const totalNum = Number(a.total_points) || 100;
              const scorePct = scoreNum !== null ? (scoreNum / totalNum) * 100 : null;
              const rowStyle = (a.isWhatIf || a.isEditedWhatIf)
                ? "background: var(--surface-muted); border: 1px solid var(--accent); border-left: 4px solid var(--accent); margin-bottom: 6px;"
                : "background: var(--surface); border: 1px solid var(--border); margin-bottom: 6px;";

              const editorOrControls = isEditingThis ? `
                <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                  <input type="number" id="edit-score-${itemKey}" value="${scoreNum !== null ? scoreNum : 95}" min="0" max="500" step="0.5" style="width: 68px; margin-bottom: 0; padding: 4px 6px; text-align: center;" onkeydown="if(event.key==='Enter'){event.preventDefault();saveInlineScoreEdit(${c.id}, '${itemKey}', event);}" />
                  <span class="muted small">/</span>
                  <input type="number" id="edit-total-${itemKey}" value="${totalNum}" min="1" max="500" step="1" style="width: 68px; margin-bottom: 0; padding: 4px 6px; text-align: center;" onkeydown="if(event.key==='Enter'){event.preventDefault();saveInlineScoreEdit(${c.id}, '${itemKey}', event);}" />
                  <button type="button" class="btn btn-primary btn-sm" style="padding: 4px 8px; font-size: 0.75rem;" onclick="saveInlineScoreEdit(${c.id}, '${itemKey}', event)">Save</button>
                  <button type="button" class="btn btn-ghost btn-sm" style="padding: 4px 8px; font-size: 0.75rem;" onclick="cancelInlineScoreEdit(event)">Cancel</button>
                  ${a.isWhatIf ? `
                    <button type="button" class="whatif-x-btn" title="Remove this What-If grade" aria-label="Remove this What-If grade" onclick="removeWhatIfGrade(${c.id}, '${a.id}', event)">✕</button>
                  ` : ""}
                  ${a.isEditedWhatIf ? `
                    <button type="button" class="whatif-x-btn" title="Undo this What-If edit" aria-label="Undo this What-If edit" onclick="removeEditedWhatIf(${a.id}, event)">✕</button>
                  ` : ""}
                </div>
              ` : `
                <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                  <span class="pill ${scorePct === null ? '' : scorePct >= 90 ? 'pill-success' : scorePct >= 75 ? 'pill-amber' : 'pill-indigo'} ${scoreNum !== null ? 'grade-sensitive' : ''}" ${scoreNum !== null ? 'tabindex="0"' : ''}>
                    ${scoreNum !== null ? scoreNum : '—'}/${totalNum}
                  </span>
                  <button type="button" class="btn btn-secondary btn-sm" style="padding: 4px 8px; font-size: 0.75rem;" onclick="startInlineScoreEdit('${itemKey}', event)">Edit</button>
                  ${a.isWhatIf ? `
                    <button type="button" class="whatif-x-btn" title="Remove this What-If grade" aria-label="Remove this What-If grade" onclick="removeWhatIfGrade(${c.id}, '${a.id}', event)">✕</button>
                  ` : ""}
                  ${a.isEditedWhatIf ? `
                    <button type="button" class="whatif-x-btn" title="Undo this What-If edit" aria-label="Undo this What-If edit" onclick="removeEditedWhatIf(${a.id}, event)">✕</button>
                  ` : ""}
                </div>
              `;

              return `
                <div class="list-row" style="${rowStyle}">
                  <div style="flex: 1;">
                    <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                      <strong style="font-size: 0.9rem;">${esc(a.title)}</strong>
                      ${a.isWhatIf ? `<span class="pill pill-amber" style="font-size: 0.68rem; padding: 1px 6px;">What-If</span>` : ""}
                      ${a.isEditedWhatIf ? `<span class="pill pill-amber" style="font-size: 0.68rem; padding: 1px 6px;">What-If Edit</span>` : ""}
                    </div>
                    <div class="muted small">
                      ${esc(a.category)} · ${a.isWhatIf ? "Hypothetical Grade" : esc(a.due_date || a.posted_at || "Due date N/A")}
                      ${a.isEditedWhatIf ? ` · Original: <span class="grade-sensitive" tabindex="0">${a.orig_score !== null && a.orig_score !== undefined ? a.orig_score : "—"}/${a.orig_total_points || 100}</span>` : ""}
                    </div>
                  </div>
                  ${editorOrControls}
                </div>
              `;
            }).join("") : `<div class="muted small" style="padding: 8px 0;">No graded assignments recorded for this class yet. Click <strong>+ Add What-If</strong> to test hypothetical scores.</div>`}
          </div>
        `;
      }

      return `
        <div class="card" style="margin-bottom: 10px; cursor: pointer; ${c.has_whatif ? 'border-color: var(--accent);' : ''}" onclick="toggleClassExpand(${c.id})">
          <div class="row-between">
            <div>
              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <strong style="font-size: 1.05rem;">${esc(c.name)}</strong>
                ${c.has_whatif ? `<span class="pill pill-amber" style="font-size: 0.7rem; padding: 2px 7px;">What-If</span>` : ""}
              </div>
              <div class="muted small">
                ${esc(c.tier)} · ${Number(c.assignment_count) || 0} ${Number(c.assignment_count) === 1 ? "assignment" : "assignments"} · Room ${esc(c.room || '—')}
                ${c.has_whatif ? ` · Original grade: <span class="grade-sensitive" tabindex="0">${origPctDisplay}</span>` : ""}
              </div>
            </div>
            <div style="display: flex; align-items: center; gap: 10px;">
              <span class="pill ${badgeClass} ${hasScore ? "grade-sensitive" : ""}" ${hasScore ? 'tabindex="0"' : ""} style="font-size: 0.95rem; padding: 6px 12px;">${pillLabel}</span>
              <span class="muted small">${isExpanded ? '▲' : '▼'}</span>
            </div>
          </div>
          ${assignmentsHtml}
        </div>
      `;
    }).join("");

    container.innerHTML = controlsHtml + classesHtml;
    if (ui.openAddClassId !== null) {
      window.updateAddWhatIfDraftPreview(ui.openAddClassId);
    }
    if (prevScroll !== null) {
      window.scrollTo(0, prevScroll);
    }
  } catch (err) {
    container.innerHTML = `<div class="card alert-error">${esc(err.message)}</div>`;
  }
}

window.changeQuarter = function(q) {
  window.activeQuarter = q;
  window.whatIfUi.openAddClassId = null;
  window.whatIfUi.editingKey = null;
  renderGradesSubTab(document.getElementById("grades-subtab-content"));
};

window.toggleClassExpand = function(id) {
  if (window.expandedClassIds.has(id)) {
    window.expandedClassIds.delete(id);
    if (window.whatIfUi.openAddClassId === id) {
      window.whatIfUi.openAddClassId = null;
    }
  } else {
    window.expandedClassIds.add(id);
  }
  renderGradesSubTab(document.getElementById("grades-subtab-content"), { skipFetch: true, preserveScroll: true });
};

window.toggleExpandAll = async function(total) {
  if (window.expandedClassIds.size >= total) {
    window.expandedClassIds.clear();
  } else {
    const classes = window.gradesRawCache?.classes || (await api(`/api/grades?quarter=${window.activeQuarter}&_t=${Date.now()}`)).classes || [];
    window.expandedClassIds = new Set(classes.filter(c => !c.name.toLowerCase().includes("advisory")).map(c => c.id));
  }
  renderGradesSubTab(document.getElementById("grades-subtab-content"), { skipFetch: true, preserveScroll: true });
};

function showGradesToast(message, isError = false) {
  let toast = document.getElementById("grades-toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "grades-toast";
    toast.setAttribute("role", "status");
    toast.style.cssText = "position:fixed;left:50%;bottom:90px;transform:translateX(-50%);z-index:9999;padding:10px 16px;border-radius:10px;font-size:0.9rem;font-weight:600;box-shadow:0 6px 20px rgba(0,0,0,0.18);transition:opacity .25s;";
    document.body.appendChild(toast);
  }
  toast.textContent = message;
  toast.style.background = isError ? "#dc2626" : "var(--accent, #4f46e5)";
  toast.style.color = "#fff";
  toast.style.opacity = "1";
  clearTimeout(window._gradesToastTimer);
  window._gradesToastTimer = setTimeout(() => { toast.style.opacity = "0"; }, 2600);
}

window.refreshGradesData = async function(event) {
  const btn = event && event.currentTarget ? event.currentTarget : document.getElementById("grades-refresh-btn");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Refreshing…";
  }
  const hadWhatIfs = hasAnyWhatIfChanges();
  // Clear all temporary What-If grades and reload original grades from server
  window.whatIfByQuarter = {};
  window.whatIfUi = { openAddClassId: null, editingKey: null };
  window.gradesRawCache = null;
  try {
    await api("/api/hac/refresh", { method: "POST" }).catch(() => null);
    await renderGradesSubTab(document.getElementById("grades-subtab-content"), { preserveScroll: true });
    showGradesToast(hadWhatIfs ? "Grades refreshed · What-If grades cleared" : "Grades refreshed");
  } catch (err) {
    showGradesToast(`Refresh failed: ${err.message}`, true);
  } finally {
    const newBtn = document.getElementById("grades-refresh-btn");
    if (newBtn) {
      newBtn.disabled = false;
      newBtn.textContent = "Refresh";
    }
  }
};

function updateAddWhatIfDraftPreview(classId) {
  const previewEl = document.getElementById(`wi-preview-${classId}`);
  if (!previewEl || !window.gradesRawCache) return;
  const origClass = (window.gradesRawCache.classes || []).find(c => c.id === classId);
  if (!origClass) return;

  const scoreEl = document.getElementById(`wi-score-${classId}`);
  const totalEl = document.getElementById(`wi-total-${classId}`);
  const catEl = document.getElementById(`wi-cat-${classId}`);
  const score = parseFloat(scoreEl?.value ?? "");
  const totalPoints = parseFloat(totalEl?.value ?? "100");
  const category = catEl?.value === "Progress" ? "Progress" : "Assessments";

  if (isNaN(score) || score < 0 || isNaN(totalPoints) || totalPoints <= 0) {
    previewEl.textContent = "Enter a valid score & total points to preview grade impact.";
    return;
  }

  const st = getActiveWhatIfBucket();
  const activeQuarter = window.gradesRawCache.quarter || window.activeQuarter || "q2";
  const currentComputed = computeSingleClassWithWhatIf(
    origClass,
    st.addedByClass[classId] || [],
    st.editedByAssign,
    activeQuarter
  );
  const draftAdded = [
    ...(st.addedByClass[classId] || []),
    { id: "draft", title: "Draft", category, score, total_points: totalPoints, isWhatIf: true }
  ];
  const draftComputed = computeSingleClassWithWhatIf(
    origClass,
    draftAdded,
    st.editedByAssign,
    activeQuarter
  );

  const fmtPct = v => (v !== null && v !== undefined ? `${Number(v).toFixed(2).replace(/\.?0+$/, "")}%` : "N/A");
  const curLabel = `${fmtPct(currentComputed.active_percent)} ${currentComputed.active_letter}`;
  const nextLabel = `${fmtPct(draftComputed.active_percent)} ${draftComputed.active_letter}`;
  previewEl.textContent = `Live Preview: ${curLabel} → ${nextLabel} (click "+ Add Grade" or press Enter)`;
}
window.updateAddWhatIfDraftPreview = updateAddWhatIfDraftPreview;

window.openAddWhatIfForm = function(classId, event) {
  if (event) event.stopPropagation();
  window.expandedClassIds.add(classId);
  window.whatIfUi.openAddClassId = window.whatIfUi.openAddClassId === classId ? null : classId;
  window.whatIfUi.editingKey = null;
  renderGradesSubTab(document.getElementById("grades-subtab-content"), { skipFetch: true, preserveScroll: true });
  if (window.whatIfUi.openAddClassId === classId) {
    window.updateAddWhatIfDraftPreview(classId);
  }
  setTimeout(() => {
    const scoreInput = document.getElementById(`wi-score-${classId}`);
    if (scoreInput) {
      scoreInput.focus();
      scoreInput.select();
    }
  }, 0);
};

window.cancelAddWhatIf = function(event) {
  if (event) event.stopPropagation();
  window.whatIfUi.openAddClassId = null;
  renderGradesSubTab(document.getElementById("grades-subtab-content"), { skipFetch: true, preserveScroll: true });
};

window.submitAddWhatIf = function(classId, event) {
  if (event) event.stopPropagation();
  const titleEl = document.getElementById(`wi-title-${classId}`);
  const catEl = document.getElementById(`wi-cat-${classId}`);
  const scoreEl = document.getElementById(`wi-score-${classId}`);
  const totalEl = document.getElementById(`wi-total-${classId}`);

  const title = (titleEl?.value || "").trim() || "What-If Assignment";
  const category = catEl?.value === "Progress" ? "Progress" : "Assessments";
  const score = parseFloat(scoreEl?.value ?? "");
  const totalPoints = parseFloat(totalEl?.value ?? "100");

  if (isNaN(score) || score < 0) {
    alert("Please enter a valid What-If score.");
    return;
  }
  if (isNaN(totalPoints) || totalPoints <= 0) {
    alert("Total points must be greater than 0.");
    return;
  }

  const st = getActiveWhatIfBucket();
  if (!st.addedByClass[classId]) {
    st.addedByClass[classId] = [];
  }
  const wiId = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  st.addedByClass[classId].unshift({
    id: wiId,
    title,
    category,
    score,
    total_points: totalPoints,
    isWhatIf: true
  });
  window.whatIfUi.openAddClassId = null;
  renderGradesSubTab(document.getElementById("grades-subtab-content"), { skipFetch: true, preserveScroll: true });
  showGradesToast("What-If grade added · Click ✕ to remove");
};

window.removeWhatIfGrade = function(classId, wiId, event) {
  if (event) event.stopPropagation();
  const st = getActiveWhatIfBucket();
  const list = st.addedByClass[classId] || [];
  st.addedByClass[classId] = list.filter(item => String(item.id) !== String(wiId));
  if (st.addedByClass[classId].length === 0) {
    delete st.addedByClass[classId];
  }
  if (window.whatIfUi.editingKey === `wi_${wiId}`) {
    window.whatIfUi.editingKey = null;
  }
  renderGradesSubTab(document.getElementById("grades-subtab-content"), { skipFetch: true, preserveScroll: true });
};

window.startInlineScoreEdit = function(itemKey, event) {
  if (event) event.stopPropagation();
  window.whatIfUi.editingKey = itemKey;
  window.whatIfUi.openAddClassId = null;
  renderGradesSubTab(document.getElementById("grades-subtab-content"), { skipFetch: true, preserveScroll: true });
  setTimeout(() => {
    const inp = document.getElementById(`edit-score-${itemKey}`);
    if (inp) {
      inp.focus();
      inp.select();
    }
  }, 0);
};

window.cancelInlineScoreEdit = function(event) {
  if (event) event.stopPropagation();
  window.whatIfUi.editingKey = null;
  renderGradesSubTab(document.getElementById("grades-subtab-content"), { skipFetch: true, preserveScroll: true });
};

window.saveInlineScoreEdit = function(classId, itemKey, event) {
  if (event) event.stopPropagation();
  const scoreEl = document.getElementById(`edit-score-${itemKey}`);
  const totalEl = document.getElementById(`edit-total-${itemKey}`);
  const score = parseFloat(scoreEl?.value ?? "");
  const totalPoints = parseFloat(totalEl?.value ?? "100");

  if (isNaN(score) || score < 0 || isNaN(totalPoints) || totalPoints <= 0) {
    alert("Please enter valid score and total points.");
    return;
  }

  const st = getActiveWhatIfBucket();
  if (itemKey.startsWith("wi_")) {
    const wiId = itemKey.slice(3);
    const list = st.addedByClass[classId] || [];
    const target = list.find(i => String(i.id) === String(wiId));
    if (target) {
      target.score = score;
      target.total_points = totalPoints;
    }
  } else if (itemKey.startsWith("real_")) {
    const assignId = Number(itemKey.slice(5));
    st.editedByAssign[assignId] = { score, total_points: totalPoints };
  }

  window.whatIfUi.editingKey = null;
  renderGradesSubTab(document.getElementById("grades-subtab-content"), { skipFetch: true, preserveScroll: true });
};

window.removeEditedWhatIf = function(assignId, event) {
  if (event) event.stopPropagation();
  const st = getActiveWhatIfBucket();
  delete st.editedByAssign[assignId];
  if (window.whatIfUi.editingKey === `real_${assignId}`) {
    window.whatIfUi.editingKey = null;
  }
  renderGradesSubTab(document.getElementById("grades-subtab-content"), { skipFetch: true, preserveScroll: true });
};

/* =========================================================================
   2. INTERACTIVE GPA CALCULATOR (Weighted/Unweighted, What-If Edits, EA Toggle)
   ========================================================================= */
window.gpaLatestData = window.gpaLatestData || null;
let gpaWhatIfToastTimer = null;

function getGpaWhatIfStorageKey() {
  const uid =
    (typeof state !== "undefined" && state.user && (state.user.id || state.user.username)) ||
    "guest";
  return `scholaraim_gpa_whatif_snapshot_v1_${uid}`;
}

function normGpaNum(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (Number.isNaN(n)) return null;
  return Math.floor(n + 0.5);
}

function loadGpaWhatIfSnapshot() {
  try {
    const raw = localStorage.getItem(getGpaWhatIfStorageKey());
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !parsed.active) return null;
    parsed.classes = parsed.classes || {};
    parsed.transcript = parsed.transcript || {};
    return parsed;
  } catch {
    return null;
  }
}

function saveGpaWhatIfSnapshot(snapshot) {
  try {
    localStorage.setItem(getGpaWhatIfStorageKey(), JSON.stringify(snapshot));
  } catch {
    // Ignore storage quota errors
  }
}

window.clearGpaWhatIfSnapshot = function () {
  try {
    localStorage.removeItem(getGpaWhatIfStorageKey());
  } catch {
    // Ignore storage errors
  }
};

function captureOfficialGpaSnapshotIfNeeded(targetType, targetId) {
  const existing = loadGpaWhatIfSnapshot();
  const data = window.gpaLatestData || { classes: [], transcript: [] };
  if (!existing) {
    const snapshot = { active: true, classes: {}, transcript: {} };
    for (const c of data.classes || []) {
      snapshot.classes[String(c.id)] = {
        name: c.name,
        q1: c.q1 ?? null,
        q2: c.q2 ?? null,
        q3: c.q3 ?? null,
        q4: c.q4 ?? null,
        tier: c.tier,
      };
    }
    for (const t of data.transcript || []) {
      snapshot.transcript[String(t.id)] = {
        name: t.name,
        sem1: t.sem1 ?? null,
        sem2: t.sem2 ?? null,
        final_grade: t.final_grade ?? null,
        tier: t.tier,
      };
    }
    saveGpaWhatIfSnapshot(snapshot);
    return { snapshot, isFirstEdit: true };
  }

  const key = String(targetId);
  if (targetType === "class" && !existing.classes[key]) {
    const c = (data.classes || []).find((x) => String(x.id) === key);
    if (c) {
      existing.classes[key] = {
        name: c.name,
        q1: c.q1 ?? null,
        q2: c.q2 ?? null,
        q3: c.q3 ?? null,
        q4: c.q4 ?? null,
        tier: c.tier,
      };
      saveGpaWhatIfSnapshot(existing);
    }
  } else if (targetType === "transcript" && !existing.transcript[key]) {
    const t = (data.transcript || []).find((x) => String(x.id) === key);
    if (t) {
      existing.transcript[key] = {
        name: t.name,
        sem1: t.sem1 ?? null,
        sem2: t.sem2 ?? null,
        final_grade: t.final_grade ?? null,
        tier: t.tier,
      };
      saveGpaWhatIfSnapshot(existing);
    }
  }
  return { snapshot: existing, isFirstEdit: false };
}

function isClassFieldModified(cls, field, snapshot) {
  if (!snapshot || !snapshot.active) return false;
  const orig = snapshot.classes?.[String(cls.id)];
  if (!orig) return false;
  if (field === "tier") return cls.tier !== orig.tier;
  return normGpaNum(cls[field]) !== normGpaNum(orig[field]);
}

function isTranscriptFieldModified(tr, field, snapshot) {
  if (!snapshot || !snapshot.active) return false;
  const orig = snapshot.transcript?.[String(tr.id)];
  if (!orig) return false;
  if (field === "tier") return tr.tier !== orig.tier;
  return normGpaNum(tr[field]) !== normGpaNum(orig[field]);
}

function countGpaWhatIfChanges(data, snapshot) {
  if (!snapshot || !snapshot.active) return 0;
  let count = 0;
  for (const c of data.classes || []) {
    for (const f of ["q1", "q2", "q3", "q4", "tier"]) {
      if (isClassFieldModified(c, f, snapshot)) count += 1;
    }
  }
  for (const t of data.transcript || []) {
    for (const f of ["sem1", "sem2", "tier"]) {
      if (isTranscriptFieldModified(t, f, snapshot)) count += 1;
    }
  }
  return count;
}

function formatGpaTierLabel(tier) {
  if (tier === "AP") return "AP (6.0)";
  if (tier === "Adv") return "Adv (5.5)";
  if (tier === "Reg") return "Reg (5.0)";
  return "None";
}

window.closeGpaWhatIfModal = function () {
  const dlg = document.getElementById("gpa-whatif-modal");
  if (dlg && dlg.open) dlg.close();
};

window.dismissGpaWhatIfToast = function () {
  const el = document.getElementById("gpa-whatif-toast");
  if (el) el.classList.add("hidden");
  if (gpaWhatIfToastTimer) {
    clearTimeout(gpaWhatIfToastTimer);
    gpaWhatIfToastTimer = null;
  }
};

function showGpaWhatIfToast(title, subtitle, variant = "whatif") {
  const el = document.getElementById("gpa-whatif-toast");
  if (!el) return;
  el.classList.remove("hidden", "whatif-toast-success");
  if (variant === "success") el.classList.add("whatif-toast-success");
  el.innerHTML = `
    <div>
      <div class="whatif-toast-title">${esc(title)}</div>
      <div class="whatif-toast-sub">${esc(subtitle)}</div>
    </div>
    <button type="button" class="whatif-toast-close" onclick="dismissGpaWhatIfToast()" aria-label="Dismiss">✕</button>
  `;
  if (gpaWhatIfToastTimer) clearTimeout(gpaWhatIfToastTimer);
  gpaWhatIfToastTimer = setTimeout(() => {
    el.classList.add("hidden");
    gpaWhatIfToastTimer = null;
  }, 4000);
}

function showGpaWhatIfPopup({ isFirstEdit, courseName, fieldLabel, newValue }) {
  const summaryText = `You changed ${courseName} (${fieldLabel}) to ${newValue}.`;
  if (isFirstEdit) {
    const dlg = document.getElementById("gpa-whatif-modal");
    const bodyEl = document.getElementById("gpa-whatif-modal-body");
    if (bodyEl) {
      bodyEl.textContent = `${summaryText} This is a What-If grade preview — your official grades are safely saved.`;
    }
    if (dlg && typeof dlg.showModal === "function") {
      if (!dlg.open) dlg.showModal();
      return;
    }
  }
  showGpaWhatIfToast(
    "This is a What-If Grade",
    `${summaryText} Click Reset to Normal anytime to restore official grades.`
  );
}

async function renderGpaSubTab(container) {
  try {
    const data = await api("/api/gpa");
    data.classes = (data.classes || []).filter(c => !c.name.toLowerCase().includes("advisory"));
    window.gpaLatestData = data;
    const whatIfSnapshot = loadGpaWhatIfSnapshot();
    const isWhatIfMode = Boolean(whatIfSnapshot && whatIfSnapshot.active);
    const whatIfChangeCount = countGpaWhatIfChanges(data, whatIfSnapshot);
    const countEa = Boolean(data.count_ea_courses);
    const roundHalfUp = (v) => {
      if (v === null || v === undefined || v === "") return null;
      const n = Number(v);
      if (Number.isNaN(n)) return null;
      return Math.floor(n + 0.5);
    };
    const roundGrade = (v) => {
      const r = roundHalfUp(v);
      return r !== null ? r : "";
    };
    const formatClassSemAvg = (c) => {
      if (c.sem_avg_display && c.sem_avg_display !== "—") return c.sem_avg_display;
      const q1 = roundHalfUp(c.q1);
      const q2 = roundHalfUp(c.q2);
      const q3 = roundHalfUp(c.q3);
      const q4 = roundHalfUp(c.q4);
      const s1 = q1 !== null && q2 !== null ? roundHalfUp((q1 + q2) / 2) : (q1 !== null ? q1 : q2);
      const s2 = q3 !== null && q4 !== null ? roundHalfUp((q3 + q4) / 2) : (q3 !== null ? q3 : q4);
      if (s1 !== null && s2 !== null) return `${s1} / ${s2}`;
      if (s1 !== null) return String(s1);
      if (s2 !== null) return String(s2);
      const p = roundHalfUp(c.percent);
      return p !== null ? String(p) : "—";
    };
    const formatTranscriptFinal = (t) => {
      if (t.computed_final !== null && t.computed_final !== undefined) return String(t.computed_final);
      const s1 = roundHalfUp(t.sem1);
      const s2 = roundHalfUp(t.sem2);
      if (s1 !== null && s2 !== null) return String(roundHalfUp((s1 + s2) / 2));
      if (s1 !== null) return String(s1);
      if (s2 !== null) return String(s2);
      const f = roundHalfUp(t.final_grade);
      return f !== null ? String(f) : "—";
    };

    const selectedCount =
      data.classes.filter(c => c.is_included).length +
      data.transcript.filter(t => t.is_included && (!t.is_ea || countEa) && (t.final_grade !== null || t.sem1 !== null || t.sem2 !== null)).length;

    const wDisplay = data.cumulative_weighted_5dp || data.cumulative_weighted.toFixed(5);
    const uwDisplay = data.cumulative_unweighted_3dp || data.cumulative_unweighted.toFixed(3);
    const fs = data.frisco_summary || null;
    const engineBadge =
      data.gpa_engine === "gradepoint-api"
        ? `<span class="pill pill-indigo" style="font-size: 0.72rem;">GradePoint Exact · FISD 2026–27</span>`
        : `<span class="pill" style="font-size: 0.72rem;">FISD Exact Rational</span>`;

    const friscoPillsHtml = fs
      ? `
        <div style="display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 16px;">
          ${fs.honorRollStatus && fs.honorRollStatus !== "No Numeric Courses" ? `<span class="pill ${fs.honorRollStatus === "A Honor Roll" ? "pill-success" : "pill-indigo"} grade-sensitive" tabindex="0">🏅 ${esc(fs.honorRollStatus)}</span>` : ""}
          ${fs.gradeLevelClassification ? `<span class="pill">🎓 ${esc(fs.gradeLevelClassification)}</span>` : ""}
          ${fs.academicLettering?.statusText ? `<span class="pill ${fs.academicLettering.eligible ? "pill-success" : "pill-amber"} grade-sensitive" tabindex="0">★ ${esc(fs.academicLettering.statusText)}</span>` : ""}
          ${fs.apOnlyWeightedGpa5dp ? `<span class="pill">AP-Only GPA: <span class="grade-sensitive" tabindex="0">${esc(fs.apOnlyWeightedGpa5dp)}</span></span>` : ""}
        </div>
      `
      : "";

    const auditRows = Array.isArray(data.audit) ? data.audit : [];
    const auditHtml = auditRows.length
      ? `
        <details class="card" style="margin-top: 16px;">
          <summary style="cursor: pointer; font-weight: 700; font-size: 0.98rem;">
            📋 Frisco ISD Exact Audit Trail (${auditRows.length} semester entries · BigInt Rational)
          </summary>
          <div style="overflow-x: auto; margin-top: 12px;">
            <table style="width: 100%; border-collapse: collapse; font-size: 0.84rem;">
              <thead>
                <tr style="border-bottom: 1px solid var(--border); text-align: left;">
                  <th style="padding: 6px;">Course</th>
                  <th style="padding: 6px;">Term</th>
                  <th style="padding: 6px; text-align: center;">Grade</th>
                  <th style="padding: 6px; text-align: center;">Cr</th>
                  <th style="padding: 6px; text-align: right;">W Pts</th>
                  <th style="padding: 6px; text-align: right;">UW Pts</th>
                  <th style="padding: 6px;">FISD Rule / Derivation</th>
                </tr>
              </thead>
              <tbody>
                ${auditRows
                  .map(
                    (a) => `
                  <tr style="border-bottom: 1px solid var(--border);">
                    <td style="padding: 6px;"><strong>${esc(a.name)}</strong></td>
                    <td style="padding: 6px;" class="muted">${esc(a.term || "")}</td>
                    <td style="padding: 6px; text-align: center;"><span class="grade-sensitive" tabindex="0">${esc(a.resolvedLetter || a.inputGrade || "—")}</span></td>
                    <td style="padding: 6px; text-align: center;">${esc(a.credits || "—")}</td>
                    <td style="padding: 6px; text-align: right; font-weight: 600;"><span class="grade-sensitive" tabindex="0">${esc(a.weightedPoints ?? "—")}</span></td>
                    <td style="padding: 6px; text-align: right;"><span class="grade-sensitive" tabindex="0">${esc(a.unweightedPoints ?? "—")}</span></td>
                    <td style="padding: 6px;" class="small muted"><span class="grade-sensitive" tabindex="0">${esc(a.statusReason || "")}</span></td>
                  </tr>
                `
                  )
                  .join("")}
              </tbody>
            </table>
          </div>
        </details>
      `
      : "";

    const gradeLevelNum = Number(data.grade_level || state.user?.grade_level || 9);
    const semsLeftToGrad = Math.max(1, (12 - gradeLevelNum) * 2 + 1);
    const creditsToGrad = semsLeftToGrad * 4;
    const defaultGoalWeighted = Math.min(6, Number((data.cumulative_weighted + 0.1).toFixed(2)));

    container.innerHTML = `
      <div class="grid-2" style="margin-bottom: 12px;">
        <div class="card hero-card">
          <div class="row-between" style="gap: 8px;">
            <div class="small muted">Cumulative Weighted GPA (6.0)</div>
            ${engineBadge}
          </div>
          <div class="stat-value grade-sensitive" tabindex="0" style="font-size: 2.1rem; margin: 4px 0;">${esc(wDisplay)}</div>
          <div class="small muted">FISD Policy EIC (LOCAL) · ${selectedCount} graded courses · ${data.cumulative_credits} cr</div>
        </div>
        <div class="card">
          <div class="small muted">4.0 Unweighted Cumulative</div>
          <div class="stat-value grade-sensitive" tabindex="0" style="font-size: 2.1rem; margin: 4px 0;">${esc(uwDisplay)}</div>
          <div class="small muted">Unweighted 4.0 · ${data.cumulative_credits} cr · Sem: <span class="grade-sensitive" tabindex="0">${esc(data.semester_weighted_5dp || data.semester_weighted.toFixed(4))}</span></div>
        </div>
      </div>

      ${friscoPillsHtml}

      <details class="card" style="margin-bottom: 16px;">
        <summary style="cursor: pointer; font-weight: 700; font-size: 0.98rem;">
          🎯 Target GPA Planner <span class="muted small" style="font-weight: 400;">— Find out what grades you need in future classes to hit a GPA goal</span>
        </summary>
        <div class="small muted" style="margin-top: 10px; padding: 10px 12px; border-radius: 10px; background: var(--surface-muted); border: 1px solid var(--border); line-height: 1.5;">
          <strong>How to use this:</strong> Suppose you want to reach a <strong>5.20 weighted GPA</strong> (or <strong>3.95 unweighted</strong>) by next year or graduation. Pick your goal and how many future credits you have left — we'll calculate the exact average GPA you need across your upcoming classes and whether it's still reachable.
          <br /><span style="opacity: 0.85;">Quick credit guide: 1 full-year class = <strong>1.0 cr</strong> · 1 full semester (8 classes) = <strong>4.0 cr</strong> · 1 full school year = <strong>8.0 cr</strong>.</span>
        </div>
        <div style="display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-top: 10px;">
          <span class="small muted" style="font-weight: 600;">Timeframe presets:</span>
          <button type="button" class="btn btn-secondary btn-sm" onclick="setTargetCreditsPreset(4)">Next Semester (4 cr)</button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="setTargetCreditsPreset(8)">Next Full Year (8 cr)</button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="setTargetCreditsPreset(16)">Next 2 Years (16 cr)</button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="setTargetCreditsPreset(${creditsToGrad})">By Graduation (${creditsToGrad} cr)</button>
        </div>
        <form id="gpa-target-form" onsubmit="handleTargetGpaSolve(event)" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; align-items: end; margin-top: 10px;">
          <div>
            <label class="small muted" for="target-gpa-scale">Which GPA Scale?</label>
            <select id="target-gpa-scale" style="margin: 4px 0 0 0;" onchange="onTargetScaleChange(this.value, ${defaultGoalWeighted}, ${Math.min(4, Number(data.cumulative_unweighted.toFixed(2)))})">
              <option value="weighted" selected>Weighted (FISD 6.0)</option>
              <option value="unweighted">Unweighted (4.0)</option>
            </select>
          </div>
          <div>
            <label class="small muted" for="target-gpa-val">Your Goal GPA <span style="opacity: 0.75;">(now <span class="grade-sensitive" tabindex="0">${esc(wDisplay)}</span>)</span></label>
            <input id="target-gpa-val" type="number" step="0.01" min="0" max="6" value="${defaultGoalWeighted}" style="margin: 4px 0 0 0;" required />
          </div>
          <div>
            <label class="small muted" for="target-gpa-credits">Future Credits to Take</label>
            <input id="target-gpa-credits" type="number" step="0.5" min="0.5" max="40" value="8" style="margin: 4px 0 0 0;" required />
          </div>
          <button type="submit" id="target-gpa-btn" class="btn btn-primary" style="margin: 0;">Calculate Needed Grades</button>
        </form>
        <div id="target-gpa-result" style="margin-top: 12px;"></div>
      </details>

      <div class="card">
        <div class="row-between" style="flex-wrap: wrap; gap: 10px; margin-bottom: 16px;">
          <div>
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
              <h2 style="margin: 0; font-size: 1.15rem;">Courses that count</h2>
              ${isWhatIfMode ? `<span class="pill pill-amber">What-If Active${whatIfChangeCount > 0 ? ` · ${whatIfChangeCount} edit${whatIfChangeCount === 1 ? "" : "s"}` : ""}</span>` : ""}
            </div>
            <div class="muted small">${selectedCount} counted in GPA · ${data.semester_credits} cr this semester</div>
          </div>
          <div style="display: flex; align-items: center; gap: 12px; flex-wrap: wrap;">
            <label class="checkbox-row" style="margin-bottom: 0;">
              <input type="checkbox" id="gpa-ea-toggle" ${countEa ? "checked" : ""} onchange="toggleEaCourses(this.checked)" />
              <span class="small">Count credit-by-exam (EA)</span>
            </label>
            <button class="btn btn-secondary btn-sm" onclick="selectAllGpa(true)">Select all</button>
            <button class="btn btn-secondary btn-sm" onclick="selectAllGpa(false)">Clear</button>
            <button class="btn btn-primary btn-sm" onclick="promptAddCustomCourse()">+ Add Course</button>
            ${
              isWhatIfMode
                ? `<button type="button" id="gpa-reset-normal-btn" class="btn btn-whatif-reset btn-sm" onclick="resetGpaToNormal()" title="Restore all current and transcript courses back to your official grades and tiers">↺ Reset to Normal</button>`
                : ""
            }
          </div>
        </div>

        <!-- Current Year Courses Table -->
        <div class="sidebar-label" style="padding-left: 0;">CURRENT YEAR · LIVE GRADES (EDIT QUARTERS TO PREDICT)</div>
        <div style="overflow-x: auto; margin-bottom: 24px;">
          <table style="width: 100%; border-collapse: collapse; font-size: 0.88rem;">
            <thead>
              <tr style="border-bottom: 1px solid var(--border); text-align: left;">
                <th style="padding: 8px 4px;">Inc</th>
                <th style="padding: 8px 6px;">Course</th>
                <th style="padding: 8px 4px; width: 64px; text-align: center;">Q1</th>
                <th style="padding: 8px 4px; width: 64px; text-align: center;">Q2</th>
                <th style="padding: 8px 4px; width: 64px; text-align: center;">Q3</th>
                <th style="padding: 8px 4px; width: 64px; text-align: center;">Q4</th>
                <th style="padding: 8px 6px; width: 118px; min-width: 118px;">Tier</th>
                <th style="padding: 8px 6px; text-align: right; width: 78px; white-space: nowrap;" title="Frisco ISD semester average: (Q1+Q2)/2 for S1, (Q3+Q4)/2 for S2">Sem Avg</th>
              </tr>
            </thead>
            <tbody>
              ${data.classes.map(c => `
                <tr style="border-bottom: 1px solid var(--border);">
                  <td style="padding: 8px 4px;">
                    <input type="checkbox" ${c.is_included ? "checked" : ""} onchange="toggleCourseInc(${c.id}, this.checked, false)" />
                  </td>
                  <td style="padding: 8px 6px;">
                    <strong>${esc(c.name)}</strong>
                    <div class="muted small">${esc(c.period ? 'Period ' + c.period : 'Custom')}</div>
                  </td>
                  <td style="padding: 4px;">
                    <input class="gpa-num-input grade-sensitive ${isClassFieldModified(c, "q1", whatIfSnapshot) ? "gpa-whatif-changed" : ""}" style="width: 68px; min-width: 68px; padding: 6px 4px; margin-bottom: 0; text-align: center;" type="number" min="0" max="105" value="${roundGrade(c.q1)}" onchange="editClassGrade(${c.id}, 'q1', this.value)" />
                  </td>
                  <td style="padding: 4px;">
                    <input class="gpa-num-input grade-sensitive ${isClassFieldModified(c, "q2", whatIfSnapshot) ? "gpa-whatif-changed" : ""}" style="width: 68px; min-width: 68px; padding: 6px 4px; margin-bottom: 0; text-align: center;" type="number" min="0" max="105" value="${roundGrade(c.q2)}" onchange="editClassGrade(${c.id}, 'q2', this.value)" />
                  </td>
                  <td style="padding: 4px;">
                    <input class="gpa-num-input grade-sensitive ${isClassFieldModified(c, "q3", whatIfSnapshot) ? "gpa-whatif-changed" : ""}" style="width: 68px; min-width: 68px; padding: 6px 4px; margin-bottom: 0; text-align: center;" type="number" min="0" max="105" value="${roundGrade(c.q3)}" onchange="editClassGrade(${c.id}, 'q3', this.value)" />
                  </td>
                  <td style="padding: 4px;">
                    <input class="gpa-num-input grade-sensitive ${isClassFieldModified(c, "q4", whatIfSnapshot) ? "gpa-whatif-changed" : ""}" style="width: 68px; min-width: 68px; padding: 6px 4px; margin-bottom: 0; text-align: center;" type="number" min="0" max="105" value="${roundGrade(c.q4)}" onchange="editClassGrade(${c.id}, 'q4', this.value)" />
                  </td>
                  <td style="padding: 4px 6px;">
                    <select class="gpa-tier-select ${isClassFieldModified(c, "tier", whatIfSnapshot) ? "gpa-whatif-changed" : ""}" onchange="editClassTier(${c.id}, this.value)">
                      <option value="AP" ${c.tier === "AP" ? "selected" : ""}>AP (6.0)</option>
                      <option value="Adv" ${c.tier === "Adv" ? "selected" : ""}>Adv (5.5)</option>
                      <option value="Reg" ${c.tier === "Reg" ? "selected" : ""}>Reg (5.0)</option>
                      <option value="Not Counted" ${c.tier === "Not Counted" ? "selected" : ""}>None</option>
                    </select>
                  </td>
                  <td style="padding: 8px 6px; text-align: right; font-weight: 700; white-space: nowrap;">
                    <span class="grade-sensitive" tabindex="0">${esc(formatClassSemAvg(c))}</span>
                  </td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>

        <!-- Transcript Courses Table -->
        <div class="sidebar-label" style="padding-left: 0;">TRANSCRIPT COURSES · PRIOR YEARS</div>
        <div style="overflow-x: auto;">
          <table style="width: 100%; border-collapse: collapse; font-size: 0.88rem;">
            <thead>
              <tr style="border-bottom: 1px solid var(--border); text-align: left;">
                <th style="padding: 8px 4px;">Inc</th>
                <th style="padding: 8px 6px;">Course &amp; Year</th>
                <th style="padding: 8px 4px; width: 64px; text-align: center;">Sem 1</th>
                <th style="padding: 8px 4px; width: 64px; text-align: center;">Sem 2</th>
                <th style="padding: 8px 6px; width: 118px; min-width: 118px;">Tier</th>
                <th style="padding: 8px 6px; text-align: right; width: 60px;">Final</th>
              </tr>
            </thead>
            <tbody>
              ${data.transcript.map(t => `
                <tr style="border-bottom: 1px solid var(--border); opacity: ${t.is_ea && !countEa ? '0.45' : '1'}">
                  <td style="padding: 8px 4px;">
                    <input type="checkbox" ${t.is_included && (!t.is_ea || countEa) ? "checked" : ""} ${t.is_ea && !countEa ? "disabled" : ""} onchange="toggleCourseInc(${t.id}, this.checked, true)" />
                  </td>
                  <td style="padding: 8px 6px;">
                    <strong>${esc(t.name)}</strong>
                    ${t.is_ea ? '<span class="pill pill-amber" style="font-size:0.7rem; padding: 1px 6px; margin-left: 4px;">EA</span>' : ''}
                    <div class="muted small">${esc(t.school_year)} · ${esc(t.grade_level)}</div>
                  </td>
                  <td style="padding: 4px;">
                    <input class="gpa-num-input grade-sensitive ${isTranscriptFieldModified(t, "sem1", whatIfSnapshot) ? "gpa-whatif-changed" : ""}" style="width: 68px; min-width: 68px; padding: 6px 4px; margin-bottom: 0; text-align: center;" type="number" min="0" max="100" value="${roundGrade(t.sem1)}" onchange="editTranscriptGrade(${t.id}, 'sem1', this.value)" />
                  </td>
                  <td style="padding: 4px;">
                    <input class="gpa-num-input grade-sensitive ${isTranscriptFieldModified(t, "sem2", whatIfSnapshot) ? "gpa-whatif-changed" : ""}" style="width: 68px; min-width: 68px; padding: 6px 4px; margin-bottom: 0; text-align: center;" type="number" min="0" max="100" value="${roundGrade(t.sem2)}" onchange="editTranscriptGrade(${t.id}, 'sem2', this.value)" />
                  </td>
                  <td style="padding: 4px 6px;">
                    <select class="gpa-tier-select ${isTranscriptFieldModified(t, "tier", whatIfSnapshot) ? "gpa-whatif-changed" : ""}" onchange="editTranscriptTier(${t.id}, this.value)">
                      <option value="AP" ${t.tier === "AP" ? "selected" : ""}>AP (6.0)</option>
                      <option value="Adv" ${t.tier === "Adv" ? "selected" : ""}>Adv (5.5)</option>
                      <option value="Reg" ${t.tier === "Reg" ? "selected" : ""}>Reg (5.0)</option>
                      <option value="Not Counted" ${t.tier === "Not Counted" ? "selected" : ""}>None</option>
                    </select>
                  </td>
                  <td style="padding: 8px 6px; text-align: right; font-weight: 700; white-space: nowrap;">
                    <span class="grade-sensitive" tabindex="0">${esc(formatTranscriptFinal(t))}</span>
                  </td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </div>
      ${auditHtml}
    `;
  } catch (err) {
    container.innerHTML = `<div class="card alert-error">${esc(err.message)}</div>`;
  }
}

window.setTargetCreditsPreset = function (credits) {
  const inp = document.getElementById("target-gpa-credits");
  if (inp) {
    inp.value = String(credits);
    inp.focus();
  }
};

window.onTargetScaleChange = function (scale, defaultWeighted, defaultUnweighted) {
  const inp = document.getElementById("target-gpa-val");
  if (!inp) return;
  if (scale === "unweighted") {
    inp.max = "4";
    inp.value = String(Math.min(4, defaultUnweighted || 3.9));
  } else {
    inp.max = "6";
    inp.value = String(Math.min(6, defaultWeighted || 5.2));
  }
};

function describeRequiredGpaInGrades(reqNum, scaleMode) {
  if (Number.isNaN(reqNum)) return "";
  if (scaleMode === "unweighted") {
    if (reqNum > 4.0) return "Above 4.0 max — you'll need more future credits or a lower target.";
    if (reqNum >= 3.95) return "Basically straight A's (90%+) in every future class.";
    if (reqNum >= 3.5) return "Mostly A's with only a few B's allowed across your remaining classes.";
    if (reqNum >= 3.0) return "At least B's (80%+) or better across your remaining classes.";
    return "Very comfortable — steady passing grades will keep you above your goal.";
  }
  if (reqNum > 6.0) return "Above the 6.0 AP ceiling — increase your future credits or choose a slightly lower goal.";
  if (reqNum >= 5.7) return "Almost all AP (6.0) classes with 97%+ semester averages.";
  if (reqNum >= 5.3) return "Mostly AP (6.0) & Adv (5.5) classes with mid-to-high 90s averages.";
  if (reqNum >= 5.0) return "A strong mix of AP/Adv classes (90%+) and high-90s in On-Level electives.";
  if (reqNum >= 4.5) return "Solid A's in On-Level classes or high B's / A's in Adv/AP classes.";
  return "Very comfortable — keeping B's and A's will easily stay above your goal.";
}

window.handleTargetGpaSolve = async function (e) {
  e.preventDefault();
  const box = document.getElementById("target-gpa-result");
  const btn = document.getElementById("target-gpa-btn");
  const scale_mode = document.getElementById("target-gpa-scale")?.value || "weighted";
  const target_gpa = parseFloat(document.getElementById("target-gpa-val")?.value || "5.2");
  const planned_credits = parseFloat(document.getElementById("target-gpa-credits")?.value || "8");
  if (!box) return;

  if (btn) btn.disabled = true;
  box.innerHTML = `<div class="small muted">Calculating exact future grades needed...</div>`;
  try {
    const res = await api("/api/gpa/target", {
      method: "POST",
      body: JSON.stringify({ target_gpa, planned_credits, scale_mode }),
    });
    if (!res.ok || !res.result) {
      box.innerHTML = `<div class="alert-error small">${esc(res.error || "Could not solve target GPA.")}</div>`;
      return;
    }
    const r = res.result;
    const reqNum = parseFloat(r.requiredGpa);
    const plainHint = describeRequiredGpaInGrades(reqNum, scale_mode);
    const scenarios = Array.isArray(res.scenarios) ? res.scenarios : [];
    box.innerHTML = `
      <div class="card" style="background: var(--surface-muted); border-left: 3px solid ${r.achievable ? "var(--success)" : "var(--danger)"}; padding: 12px;">
        <div style="font-weight: 700; margin-bottom: 4px;">
          ${r.alreadyAchieved ? "✅ Goal Already Reached" : r.achievable ? "✅ Reachable Goal" : "⚠️ Above Scale Maximum"} — Average needed across your next ${planned_credits} cr: <strong class="grade-sensitive" tabindex="0">${esc(r.requiredGpa)}</strong>
        </div>
        <div class="small" style="margin-bottom: 4px;"><strong>What that looks like:</strong> ${esc(plainHint)}</div>
        <div class="small muted">${esc(r.verdict || "")}</div>
        <div class="small muted" style="margin-top: 4px;">
          Highest GPA mathematically possible after ${esc(r.totalCreditsAfterPlan)} total credits: <strong class="grade-sensitive" tabindex="0">${esc(r.maxPossibleGpaWithPlan)}</strong>
          ${r.minCreditsNeededAtExpectedGpa ? ` · Min credits needed: <strong>${esc(r.minCreditsNeededAtExpectedGpa)}</strong>` : ""}
        </div>
        ${
          scenarios.length
            ? `<div class="small muted" style="margin-top: 8px; margin-bottom: 4px; font-weight: 600;">What-If Future Pace Scenarios:</div>
               <div style="display: flex; flex-wrap: wrap; gap: 6px;">
                ${scenarios
                  .slice(0, 4)
                  .map(
                    (s) => `<span class="pill ${s.meetsTarget ? "pill-success" : ""}" style="font-size: 0.76rem;">${esc(s.label)} → <span class="grade-sensitive" tabindex="0">${esc(s.projectedCumulativeGpa)}</span></span>`
                  )
                  .join("")}
              </div>`
            : ""
        }
      </div>
    `;
  } catch (err) {
    box.innerHTML = `<div class="alert-error small">${esc(err.message)}</div>`;
  } finally {
    if (btn) btn.disabled = false;
  }
};

window.toggleEaCourses = async function(checked) {
  await saveSettings({ count_ea_courses: checked });
  renderGpaSubTab(document.getElementById("grades-subtab-content"));
};

window.toggleCourseInc = async function(id, isIncluded, isTranscript) {
  const url = isTranscript ? `/api/gpa/transcript/${id}` : `/api/gpa/classes/${id}`;
  await api(url, {
    method: "PATCH",
    body: JSON.stringify({ is_included: isIncluded })
  });
  renderGpaSubTab(document.getElementById("grades-subtab-content"));
};

window.editClassGrade = async function(id, quarter, val) {
  const num = val.trim() ? Math.round(parseFloat(val)) : null;
  const cur = (window.gpaLatestData?.classes || []).find((c) => c.id === id);
  if (cur && normGpaNum(cur[quarter]) === num) return;

  const { isFirstEdit } = captureOfficialGpaSnapshotIfNeeded("class", id);
  await api(`/api/gpa/classes/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ [quarter]: num })
  });
  await renderGpaSubTab(document.getElementById("grades-subtab-content"));
  showGpaWhatIfPopup({
    isFirstEdit,
    courseName: cur?.name || "Course",
    fieldLabel: quarter.toUpperCase(),
    newValue: num !== null ? String(num) : "blank",
  });
};

window.editClassTier = async function(id, tier) {
  const cur = (window.gpaLatestData?.classes || []).find((c) => c.id === id);
  if (cur && cur.tier === tier) return;

  const { isFirstEdit } = captureOfficialGpaSnapshotIfNeeded("class", id);
  await api(`/api/gpa/classes/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ tier })
  });
  await renderGpaSubTab(document.getElementById("grades-subtab-content"));
  showGpaWhatIfPopup({
    isFirstEdit,
    courseName: cur?.name || "Course",
    fieldLabel: "Tier",
    newValue: formatGpaTierLabel(tier),
  });
};

window.editTranscriptGrade = async function(id, semField, val) {
  const num = val.trim() ? Math.round(parseFloat(val)) : null;
  const cur = (window.gpaLatestData?.transcript || []).find((t) => t.id === id);
  if (cur && normGpaNum(cur[semField]) === num) return;

  const { isFirstEdit } = captureOfficialGpaSnapshotIfNeeded("transcript", id);
  await api(`/api/gpa/transcript/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ [semField]: num })
  });
  await renderGpaSubTab(document.getElementById("grades-subtab-content"));
  showGpaWhatIfPopup({
    isFirstEdit,
    courseName: cur?.name || "Transcript Course",
    fieldLabel: semField === "sem1" ? "Sem 1" : "Sem 2",
    newValue: num !== null ? String(num) : "blank",
  });
};

window.editTranscriptTier = async function(id, tier) {
  const cur = (window.gpaLatestData?.transcript || []).find((t) => t.id === id);
  if (cur && cur.tier === tier) return;

  const { isFirstEdit } = captureOfficialGpaSnapshotIfNeeded("transcript", id);
  await api(`/api/gpa/transcript/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ tier })
  });
  await renderGpaSubTab(document.getElementById("grades-subtab-content"));
  showGpaWhatIfPopup({
    isFirstEdit,
    courseName: cur?.name || "Transcript Course",
    fieldLabel: "Tier",
    newValue: formatGpaTierLabel(tier),
  });
};

window.resetGpaToNormal = async function() {
  const snapshot = loadGpaWhatIfSnapshot();
  window.closeGpaWhatIfModal();
  const btn = document.getElementById("gpa-reset-normal-btn");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Resetting...";
  }
  try {
    const currentData = window.gpaLatestData || (await api("/api/gpa"));
    const tasks = [];

    if (snapshot) {
      for (const c of currentData.classes || []) {
        const orig = snapshot.classes?.[String(c.id)];
        if (!orig) continue;
        const needsRestore =
          c.q1 !== orig.q1 ||
          c.q2 !== orig.q2 ||
          c.q3 !== orig.q3 ||
          c.q4 !== orig.q4 ||
          c.tier !== orig.tier;
        if (needsRestore) {
          tasks.push(
            api(`/api/gpa/classes/${c.id}`, {
              method: "PATCH",
              body: JSON.stringify({
                q1: orig.q1,
                q2: orig.q2,
                q3: orig.q3,
                q4: orig.q4,
                tier: orig.tier,
              }),
            })
          );
        }
      }

      for (const t of currentData.transcript || []) {
        const orig = snapshot.transcript?.[String(t.id)];
        if (!orig) continue;
        const needsRestore =
          t.sem1 !== orig.sem1 ||
          t.sem2 !== orig.sem2 ||
          t.final_grade !== orig.final_grade ||
          t.tier !== orig.tier;
        if (needsRestore) {
          tasks.push(
            api(`/api/gpa/transcript/${t.id}`, {
              method: "PATCH",
              body: JSON.stringify({
                sem1: orig.sem1,
                sem2: orig.sem2,
                final_grade: orig.final_grade,
                tier: orig.tier,
              }),
            })
          );
        }
      }
    }

    if (tasks.length > 0) {
      await Promise.all(tasks);
    }
    window.clearGpaWhatIfSnapshot();
    await renderGpaSubTab(document.getElementById("grades-subtab-content"));
    showGpaWhatIfToast(
      "Official Grades Restored",
      "All current and transcript courses are back to your official grades and tiers.",
      "success"
    );
  } catch (err) {
    showGpaWhatIfToast("Could not reset grades", err.message || "Please try again.");
    if (btn) {
      btn.disabled = false;
      btn.textContent = "↺ Reset to Normal";
    }
  }
};

window.selectAllGpa = async function(selectState) {
  const data = await api("/api/gpa");
  for (const c of data.classes) {
    await api(`/api/gpa/classes/${c.id}`, { method: "PATCH", body: JSON.stringify({ is_included: selectState }) });
  }
  for (const t of data.transcript) {
    await api(`/api/gpa/transcript/${t.id}`, { method: "PATCH", body: JSON.stringify({ is_included: selectState }) });
  }
  renderGpaSubTab(document.getElementById("grades-subtab-content"));
};

window.promptAddCustomCourse = async function() {
  const name = prompt("Course name (e.g. Summer AP Chemistry):", "Summer Course");
  if (!name) return;
  const gradeStr = prompt("Final or estimated grade (0-100):", "95");
  if (gradeStr === null) return;
  const grade = parseFloat(gradeStr);
  const tier = prompt("Tier: AP, Adv, or Reg:", "Adv") || "Adv";

  await api("/api/gpa/courses", {
    method: "POST",
    body: JSON.stringify({ name, grade, tier, credits: 1.0 })
  });
  renderGpaSubTab(document.getElementById("grades-subtab-content"));
};

/* =========================================================================
   3. TRENDS ANALYTICS (KPIs, Mini Sparklines, Quarter-by-Quarter Table)
   ========================================================================= */
async function renderTrendsSubTab(container) {
  try {
    const data = await api("/api/trends");
    data.classes = (data.classes || []).filter(c => !c.name.toLowerCase().includes("advisory"));

    container.innerHTML = `
      <div class="grid-3" style="margin-bottom: 16px;">
        <div class="card hero-card">
          <div class="small muted">Semester GPA</div>
          <div class="stat-value grade-sensitive" tabindex="0">${data.semester_gpa.toFixed(4)}</div>
          <div class="small muted" style="margin-top: 4px;">from current live grades</div>
        </div>
        <div class="card">
          <div class="small muted">Q2 Class Average</div>
          <div class="stat-value grade-sensitive" tabindex="0">${data.q2_avg}</div>
          <div class="small" style="margin-top: 4px; color: ${data.avg_delta >= 0 ? 'var(--success)' : 'var(--danger)'};">
            <span class="grade-sensitive" tabindex="0">${data.avg_delta >= 0 ? '▲' : '▼'} ${Math.abs(data.avg_delta)}</span> since Q1
          </div>
        </div>
        <div class="card">
          <div class="small muted">Most Improved</div>
          <div class="stat-value" style="font-size: 1.3rem;">${esc(data.most_improved.name)}</div>
          <div class="small" style="margin-top: 4px; color: var(--success);">
            <span class="grade-sensitive" tabindex="0">▲ ${data.most_improved.delta}</span> since Q1
          </div>
        </div>
      </div>

      <!-- Class by Class Cards -->
      <div class="card">
        <h2 style="font-size: 1.15rem; margin-bottom: 14px;">Class by class progression</h2>
        <div class="grid-2">
          ${data.classes.map(c => `
            <div class="card" style="margin-bottom: 0; background: var(--surface-muted); border: 1px solid var(--border);">
              <div class="row-between">
                <strong>${esc(c.name)}</strong>
                <span class="pill ${c.delta >= 0 ? 'pill-success' : 'pill-amber'} grade-sensitive" tabindex="0">
                  ${c.delta >= 0 ? '▲' : '▼'} ${Math.abs(c.delta)} vs Q1
                </span>
              </div>
              <div style="display: flex; gap: 16px; margin-top: 10px; font-size: 0.88rem;">
                <div><span class="muted">Q1:</span> <span class="grade-sensitive" tabindex="0">${c.q1 !== null ? c.q1 : '—'}</span></div>
                <div><span class="muted">Q2:</span> <strong class="grade-sensitive" tabindex="0">${c.q2 !== null ? c.q2 : '—'}</strong></div>
              </div>
              <div class="muted small" style="margin-top: 8px;">
                Tests avg: ${c.tests_avg !== null ? `<span class="grade-sensitive" tabindex="0">${c.tests_avg}%</span>` : '—'} · Practice avg: ${c.practice_avg !== null ? `<span class="grade-sensitive" tabindex="0">${c.practice_avg}%</span>` : '—'}
              </div>
            </div>
          `).join("")}
        </div>
      </div>

      <!-- Quarter by Quarter Table -->
      <div class="card">
        <h2 style="font-size: 1.15rem; margin-bottom: 12px;">Quarter by quarter comparison</h2>
        <div style="overflow-x: auto;">
          <table style="width: 100%; border-collapse: collapse; font-size: 0.9rem;">
            <thead>
              <tr style="border-bottom: 1px solid var(--border); text-align: left;">
                <th style="padding: 8px 6px;">Class</th>
                <th style="padding: 8px 6px; width: 60px;">Q1</th>
                <th style="padding: 8px 6px; width: 60px;">Q2</th>
                <th style="padding: 8px 6px; width: 60px;">Q3</th>
                <th style="padding: 8px 6px; width: 60px;">Q4</th>
                <th style="padding: 8px 6px; text-align: right; width: 70px;">Change</th>
              </tr>
            </thead>
            <tbody>
              ${data.classes.map(c => `
                <tr style="border-bottom: 1px solid var(--border);">
                  <td style="padding: 8px 6px;"><strong>${esc(c.name)}</strong></td>
                  <td style="padding: 8px 6px;"><span class="${c.q1 !== null ? 'grade-sensitive' : ''}" ${c.q1 !== null ? 'tabindex="0"' : ''}>${c.q1 !== null ? c.q1 : '—'}</span></td>
                  <td style="padding: 8px 6px;"><span class="${c.q2 !== null ? 'grade-sensitive' : ''}" ${c.q2 !== null ? 'tabindex="0"' : ''}>${c.q2 !== null ? c.q2 : '—'}</span></td>
                  <td style="padding: 8px 6px;"><span class="${c.q3 !== null ? 'grade-sensitive' : ''}" ${c.q3 !== null ? 'tabindex="0"' : ''}>${c.q3 !== null ? c.q3 : '—'}</span></td>
                  <td style="padding: 8px 6px;"><span class="${c.q4 !== null ? 'grade-sensitive' : ''}" ${c.q4 !== null ? 'tabindex="0"' : ''}>${c.q4 !== null ? c.q4 : '—'}</span></td>
                  <td style="padding: 8px 6px; text-align: right; color: ${c.delta >= 0 ? 'var(--success)' : 'var(--danger)'}; font-weight: 700;">
                    <span class="grade-sensitive" tabindex="0">${c.delta >= 0 ? '▲' : '▼'} ${Math.abs(c.delta)}</span>
                  </td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;
  } catch (err) {
    container.innerHTML = `<div class="card alert-error">${esc(err.message)}</div>`;
  }
}
