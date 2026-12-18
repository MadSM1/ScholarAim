/**
 * ScholarAim — Tasks, Canvas Sync, 7-Day Agenda & This Week (Phase 3)
 */

window.tasksSubTab = window.tasksSubTab || "upcoming";

window.renderTasksSection = async function (container) {
  container.innerHTML = `<div class="card muted">Loading tasks &amp; agenda...</div>`;
  try {
    const data = await api("/api/tasks");
    const subTab = window.tasksSubTab;

    const headerHtml = `
      <div class="row-between" style="margin-bottom: 16px; flex-wrap: wrap; gap: 10px;">
        <div>
          <h1 style="margin: 0; font-size: 1.5rem;">Tasks &amp; Agenda</h1>
          <p class="muted small" style="margin: 0;">Upcoming work, overdue highlights, 7-day schedule, and Canvas sync.</p>
        </div>
        <div style="display: flex; gap: 8px;">
          <button type="button" class="btn btn-secondary btn-sm" onclick="syncCanvasNow()">
            🔄 ${data.canvas_connected ? "Sync Canvas" : "Simulate Canvas Sync"}
          </button>
          <button type="button" class="btn btn-primary btn-sm" onclick="promptAddCustomTask()">+ Add Task</button>
        </div>
      </div>

      <div class="desktop-nav" style="display: flex; margin-bottom: 16px;">
        <button type="button" class="nav-pill ${subTab === 'upcoming' ? 'active' : ''}" onclick="switchTasksSubTab('upcoming')">
          Upcoming (${data.upcoming_tasks.length})
        </button>
        <button type="button" class="nav-pill ${subTab === 'agenda' ? 'active' : ''}" onclick="switchTasksSubTab('agenda')">
          7-Day Agenda
        </button>
        <button type="button" class="nav-pill ${subTab === 'this_week' ? 'active' : ''}" onclick="switchTasksSubTab('this_week')">
          This Week
        </button>
        <button type="button" class="nav-pill ${subTab === 'completed' ? 'active' : ''}" onclick="switchTasksSubTab('completed')">
          Completed (${data.completed_tasks.length})
        </button>
      </div>

      <div id="tasks-subtab-container"></div>
    `;

    container.innerHTML = headerHtml;
    const subContainer = document.getElementById("tasks-subtab-container");

    if (subTab === "upcoming") {
      renderUpcomingTasksView(subContainer, data);
    } else if (subTab === "agenda") {
      renderAgendaView(subContainer, data);
    } else if (subTab === "this_week") {
      renderThisWeekView(subContainer, data);
    } else {
      renderCompletedTasksView(subContainer, data);
    }
  } catch (err) {
    container.innerHTML = `<div class="card alert-error">${esc(err.message)}</div>`;
  }
};

window.switchTasksSubTab = function (tab) {
  window.tasksSubTab = tab;
  window.renderTasksSection(document.getElementById("page-content"));
};

function renderUpcomingTasksView(container, data) {
  const overdue = data.upcoming_tasks.filter(t => t.is_overdue);
  const dueSoon = data.upcoming_tasks.filter(t => !t.is_overdue);

  container.innerHTML = `
    <!-- Overdue Alert Section -->
    ${overdue.length ? `
      <div class="card" style="border-left: 4px solid var(--danger); margin-bottom: 16px;">
        <div class="row-between" style="margin-bottom: 10px;">
          <h2 style="margin: 0; font-size: 1.1rem; color: var(--danger);">⚠️ Overdue &amp; Missing</h2>
          <span class="pill pill-danger">${overdue.length} ${overdue.length === 1 ? "item" : "items"}</span>
        </div>
        ${overdue.map(t => renderTaskRow(t)).join("")}
      </div>
    ` : ''}

    <!-- Due Soon Checklist -->
    <div class="card">
      <div class="row-between" style="margin-bottom: 12px;">
        <h2 style="margin: 0; font-size: 1.1rem;">Due Soon</h2>
        <span class="muted small">${dueSoon.length} ${dueSoon.length === 1 ? "item" : "items"}</span>
      </div>
      ${dueSoon.length ? dueSoon.map(t => renderTaskRow(t)).join("") : `<p class="muted small" style="margin: 0;">No upcoming tasks. You're all caught up!</p>`}
    </div>
  `;
}

function renderAgendaView(container, data) {
  container.innerHTML = `
    <div class="grid-2">
      ${data.agenda.map(day => `
        <div class="card" style="margin-bottom: 0; ${day.is_today ? 'border: 2px solid var(--accent);' : ''}">
          <div class="row-between" style="margin-bottom: 10px; border-bottom: 1px solid var(--border); padding-bottom: 6px;">
            <div>
              <strong style="font-size: 1rem;">${esc(day.display)}</strong>
              ${day.is_today ? '<span class="pill pill-indigo" style="font-size: 0.68rem; margin-left: 6px;">Today</span>' : ''}
            </div>
            <button class="btn btn-ghost btn-sm" onclick="promptAddDayTask('${day.date_str}')">+ Add</button>
          </div>
          ${day.tasks.length ? day.tasks.map(t => `
            <div class="list-row" style="background: var(--surface-muted); margin-bottom: 6px; padding: 8px 10px;">
              <div style="flex: 1;">
                <div style="font-size: 0.9rem; font-weight: 600; text-decoration: ${t.completed ? 'line-through' : 'none'};">
                  ${esc(t.title)}
                </div>
                <div class="muted small">${esc(t.class_name)} · ${esc(t.category)}</div>
              </div>
              <input type="checkbox" ${t.completed ? 'checked' : ''} onchange="toggleTaskDone(${t.id}, this.checked)" />
            </div>
          `).join("") : `<div class="muted small" style="padding: 10px 0;">No tasks scheduled for this day.</div>`}
        </div>
      `).join("")}
    </div>
  `;
}

function renderThisWeekView(container, data) {
  container.innerHTML = `
    <div class="card">
      <div class="row-between" style="margin-bottom: 12px;">
        <h2 style="margin: 0; font-size: 1.15rem;">This Week's Activity &amp; Graded Timeline</h2>
        <span class="pill">${data.this_week.length} activities</span>
      </div>
      ${data.this_week.length ? data.this_week.map(t => `
        <div class="list-row" style="margin-bottom: 8px;">
          <div style="flex: 1;">
            <div style="display: flex; align-items: center; gap: 8px;">
              <strong style="font-size: 0.95rem;">${esc(t.title)}</strong>
              <span class="pill ${t.source === 'canvas' ? 'pill-amber' : 'pill-indigo'}" style="font-size: 0.7rem;">
                ${esc(t.source.toUpperCase())}
              </span>
            </div>
            <div class="muted small" style="margin-top: 2px;">
              ${esc(t.class_name)} · Due ${esc(t.due_date || 'N/A')}
            </div>
          </div>
          <div style="display: flex; align-items: center; gap: 10px;">
            ${t.score !== null ? `<span class="pill pill-success grade-sensitive" tabindex="0">${t.score}%</span>` : `<span class="pill">Pending</span>`}
            <button class="btn btn-secondary btn-sm" onclick="openAiHelpForTask('${esc(t.title)}')">Help 🤖</button>
          </div>
        </div>
      `).join("") : `<p class="muted small" style="margin: 0;">No items found for this week.</p>`}
    </div>
  `;
}

function renderCompletedTasksView(container, data) {
  container.innerHTML = `
    <div class="card">
      <div class="row-between" style="margin-bottom: 12px;">
        <h2 style="margin: 0; font-size: 1.15rem;">Completed Tasks</h2>
        <span class="pill pill-success">${data.completed_tasks.length} done</span>
      </div>
      ${data.completed_tasks.length ? data.completed_tasks.map(t => `
        <div class="list-row" style="margin-bottom: 8px; opacity: 0.8;">
          <div style="flex: 1;">
            <div style="text-decoration: line-through; font-weight: 600;">${esc(t.title)}</div>
            <div class="muted small">${esc(t.class_name)} · Completed</div>
          </div>
          <button class="btn btn-ghost btn-sm" onclick="toggleTaskDone(${t.id}, false)">Undo</button>
        </div>
      `).join("") : `<p class="muted small" style="margin: 0;">No completed tasks yet.</p>`}
    </div>
  `;
}

function renderTaskRow(t) {
  return `
    <div class="list-row" style="background: var(--surface-muted); margin-bottom: 8px;">
      <div style="display: flex; align-items: center; gap: 12px; flex: 1;">
        <input type="checkbox" ${t.completed ? 'checked' : ''} style="width: 18px; height: 18px; cursor: pointer;" onchange="toggleTaskDone(${t.id}, this.checked)" />
        <div>
          <div style="font-weight: 600; font-size: 0.95rem;">${esc(t.title)}</div>
          <div class="muted small">${esc(t.class_name)} · Due ${esc(t.due_date || 'Soon')} · ${esc(t.category)}</div>
        </div>
      </div>
      <div style="display: flex; align-items: center; gap: 8px;">
        <button class="btn btn-secondary btn-sm" onclick="openAiHelpForTask('${esc(t.title)}')">Help ✨</button>
      </div>
    </div>
  `;
}

window.toggleTaskDone = async function (id, isDone) {
  await api(`/api/tasks/${id}/toggle`, {
    method: "PATCH",
    body: JSON.stringify({ completed: isDone })
  });
  window.renderTasksSection(document.getElementById("page-content"));
};

window.syncCanvasNow = async function () {
  const res = await api("/api/tasks/canvas/sync", { method: "POST" });
  alert(res.message || "Canvas sync complete!");
  window.renderTasksSection(document.getElementById("page-content"));
};

window.promptAddCustomTask = async function () {
  const title = prompt("Task or assignment title:", "Essay Final Polish");
  if (!title) return;
  const dueDate = prompt("Due date (YYYY-MM-DD):", new Date().toISOString().slice(0, 10));

  await api("/api/tasks", {
    method: "POST",
    body: JSON.stringify({ title, due_date: dueDate, category: "Homework" })
  });
  window.renderTasksSection(document.getElementById("page-content"));
};

window.promptAddDayTask = async function (dateStr) {
  const title = prompt(`Task for ${dateStr}:`, "Lab Report Questions");
  if (!title) return;

  await api("/api/tasks", {
    method: "POST",
    body: JSON.stringify({ title, due_date: dateStr, category: "Homework" })
  });
  window.renderTasksSection(document.getElementById("page-content"));
};

window.openAiHelpForTask = function (taskTitle) {
  window.activeHomeworkTask = taskTitle;
  setActiveTab("ai_help");
};
