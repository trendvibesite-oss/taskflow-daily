(function (global) {
  'use strict';

  const DB = global.TaskFlowDB;
  const IS_STANDALONE_FILE = Boolean(global.__TASKFLOW_OFFLINE_FILE__) || global.location.protocol === 'file:';

  const DEFAULT_APP_INFO = {
    name: 'TaskFlow Daily',
    version: '1.0.0',
    buildNumber: 1,
    bundleHash: '',
    changelog: []
  };

  const DEFAULT_STANDALONE_HOST =
    (IS_STANDALONE_FILE && global.__TASKFLOW_DEFAULT_HOST__)
      ? global.__TASKFLOW_DEFAULT_HOST__
      : 'http://localhost:4173';

  const state = {
    tasks: [],
    selectedDate: getTodayLocalDate(),
    activeTab: 'created',
    searchQuery: '',
    priorityFilter: 'all',
    carryDismissedDate: null,
    theme: 'light',
    appInfo: { ...DEFAULT_APP_INFO },
    updateUrl: IS_STANDALONE_FILE ? DEFAULT_STANDALONE_HOST : global.location.origin,
    remoteVersion: null,
    swRegistration: null,
    deferredInstallPrompt: null
  };

  // ---------- Utility Helpers ----------

  function getTodayLocalDate() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function shiftDate(dateStr, deltaDays) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    dt.setDate(dt.getDate() + deltaDays);
    const ny = dt.getFullYear();
    const nm = String(dt.getMonth() + 1).padStart(2, '0');
    const nd = String(dt.getDate()).padStart(2, '0');
    return `${ny}-${nm}-${nd}`;
  }

  function formatDisplayDate(dateStr) {
    const today = getTodayLocalDate();
    const yesterday = shiftDate(today, -1);
    const tomorrow = shiftDate(today, 1);

    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const shortStr = dt.toLocaleDateString(undefined, {
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    });

    if (dateStr === today) return `Today • ${shortStr}`;
    if (dateStr === yesterday) return `Yesterday • ${shortStr}`;
    if (dateStr === tomorrow) return `Tomorrow • ${shortStr}`;
    return shortStr;
  }

  function formatTime(isoStr) {
    if (!isoStr) return '';
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }

  function formatDuration(startIso, endIso) {
    if (!startIso) return '';
    const start = new Date(startIso).getTime();
    const end = endIso ? new Date(endIso).getTime() : Date.now();
    if (Number.isNaN(start) || Number.isNaN(end) || end < start) return '';
    const mins = Math.floor((end - start) / 60000);
    if (mins < 1) return '<1m';
    if (mins < 60) return `${mins}m`;
    const hrs = Math.floor(mins / 60);
    const rem = mins % 60;
    return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`;
  }

  function generateId() {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return global.crypto.randomUUID();
    }
    return `task_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  }

  function escapeHtml(text) {
    return String(text || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function parseVersion(ver) {
    return String(ver || '0.0.0')
      .replace(/^v/i, '')
      .split('.')
      .map((n) => parseInt(n, 10) || 0);
  }

  function compareVersions(a, b) {
    const pa = parseVersion(a);
    const pb = parseVersion(b);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
      const va = pa[i] || 0;
      const vb = pb[i] || 0;
      if (va > vb) return 1;
      if (va < vb) return -1;
    }
    return 0;
  }

  function isRemoteNewer(remote, local) {
    if (!remote || !remote.version) return false;
    const cmp = compareVersions(remote.version, local.version);
    if (cmp > 0) return true;
    if (cmp < 0) return false;
    const rb = Number(remote.buildNumber || 0);
    const lb = Number(local.buildNumber || 0);
    if (rb > lb) return true;
    if (rb < lb) return false;
    return Boolean(remote.bundleHash && local.bundleHash && remote.bundleHash !== local.bundleHash);
  }

  function normalizeHostUrl(raw) {
    const trimmed = String(raw || '').trim().replace(/\/+$/, '');
    if (!trimmed) return IS_STANDALONE_FILE ? 'http://localhost:4173' : global.location.origin;
    if (!/^https?:\/\//i.test(trimmed)) {
      return `http://${trimmed}`;
    }
    return trimmed;
  }

  function stageLabel(status) {
    if (status === 'in_progress') return 'Under Process';
    if (status === 'finished') return 'Finish';
    return 'Create Task';
  }

  // ---------- Toast & Modals ----------

  function showToast(message, actionLabel, actionHandler) {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = 'toast';

    const span = document.createElement('span');
    span.textContent = message;
    toast.appendChild(span);

    if (actionLabel && typeof actionHandler === 'function') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-action';
      btn.textContent = actionLabel;
      btn.addEventListener('click', () => {
        actionHandler();
        toast.remove();
      });
      toast.appendChild(btn);
    }

    container.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, 4500);
  }

  function openModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.remove('hidden');
  }

  function closeModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.add('hidden');
  }

  // ---------- Task CRUD & Filtering ----------

  function getTasksForSelectedDate() {
    const q = state.searchQuery.trim().toLowerCase();
    const p = state.priorityFilter;
    const priorityRank = { high: 0, medium: 1, low: 2 };

    return state.tasks
      .filter((t) => t.date === state.selectedDate)
      .filter((t) => {
        if (p !== 'all' && t.priority !== p) return false;
        if (!q) return true;
        return (
          t.title.toLowerCase().includes(q) ||
          (t.notes || '').toLowerCase().includes(q) ||
          (t.tag || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const pr = (priorityRank[a.priority] ?? 1) - (priorityRank[b.priority] ?? 1);
        if (pr !== 0) return pr;
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      });
  }

  function getUnfinishedPreviousTasks() {
    return state.tasks
      .filter((t) => t.date < state.selectedDate && t.status !== 'finished')
      .sort((a, b) => b.date.localeCompare(a.date));
  }

  async function addTask({ title, notes = '', priority = 'medium', tag = '', status = 'created' }) {
    const cleanTitle = title.trim();
    if (!cleanTitle) return;

    const now = new Date().toISOString();
    const task = {
      id: generateId(),
      date: state.selectedDate,
      title: cleanTitle,
      notes: notes.trim(),
      priority,
      tag: tag.trim(),
      status,
      createdAt: now,
      startedAt: status === 'in_progress' ? now : null,
      finishedAt: status === 'finished' ? now : null,
      updatedAt: now
    };

    await DB.saveTask(task);
    state.tasks.push(task);
    render();
    showToast(`Added "${cleanTitle}" to ${stageLabel(status)}`);
  }

  async function moveTaskStage(taskId, nextStatus) {
    const idx = state.tasks.findIndex((t) => t.id === taskId);
    if (idx === -1) return;

    const prevSnapshot = { ...state.tasks[idx] };
    const now = new Date().toISOString();
    const updated = { ...prevSnapshot, status: nextStatus, updatedAt: now };

    if (nextStatus === 'in_progress') {
      updated.startedAt = updated.startedAt || now;
      updated.finishedAt = null;
    } else if (nextStatus === 'finished') {
      updated.finishedAt = now;
    } else if (nextStatus === 'created') {
      updated.finishedAt = null;
    }

    state.tasks[idx] = updated;
    await DB.saveTask(updated);
    render();

    showToast(`Moved to ${stageLabel(nextStatus)}`, 'Undo', async () => {
      const curIdx = state.tasks.findIndex((t) => t.id === prevSnapshot.id);
      if (curIdx !== -1) {
        state.tasks[curIdx] = prevSnapshot;
        await DB.saveTask(prevSnapshot);
        render();
      }
    });
  }

  async function removeTask(taskId) {
    const idx = state.tasks.findIndex((t) => t.id === taskId);
    if (idx === -1) return;

    const snapshot = { ...state.tasks[idx] };
    state.tasks.splice(idx, 1);
    await DB.deleteTask(taskId);
    render();

    showToast(`Deleted "${snapshot.title}"`, 'Undo', async () => {
      state.tasks.push(snapshot);
      await DB.saveTask(snapshot);
      render();
    });
  }

  async function clearFinishedForDate() {
    const finished = state.tasks.filter(
      (t) => t.date === state.selectedDate && t.status === 'finished'
    );
    if (finished.length === 0) return;

    if (!global.confirm(`Remove ${finished.length} finished task(s) from ${state.selectedDate}?`)) {
      return;
    }

    const snapshots = finished.map((t) => ({ ...t }));
    const ids = new Set(snapshots.map((t) => t.id));
    state.tasks = state.tasks.filter((t) => !ids.has(t.id));
    for (const id of ids) {
      await DB.deleteTask(id);
    }
    render();

    showToast(`Cleared ${snapshots.length} finished task(s)`, 'Undo', async () => {
      await DB.bulkSaveTasks(snapshots);
      state.tasks = await DB.getAllTasks();
      render();
    });
  }

  // ---------- Rendering ----------

  function renderTaskCard(task) {
    const card = document.createElement('article');
    card.className = `task-card stage-${task.status}`;

    const timeParts = [`Created ${formatTime(task.createdAt)}`];
    if (task.status === 'in_progress' && task.startedAt) {
      timeParts.push(`Started ${formatTime(task.startedAt)} (${formatDuration(task.startedAt)})`);
    }
    if (task.status === 'finished' && task.finishedAt) {
      timeParts.push(`Finished ${formatTime(task.finishedAt)}`);
      if (task.startedAt) {
        timeParts.push(`Took ${formatDuration(task.startedAt, task.finishedAt)}`);
      }
    }

    const tagHtml = task.tag ? `<span class="tag-pill">${escapeHtml(task.tag)}</span>` : '';
    const notesHtml = task.notes ? `<p class="task-notes">${escapeHtml(task.notes)}</p>` : '';

    let primaryBtns = '';
    if (task.status === 'created') {
      primaryBtns = `
        <button type="button" class="btn btn-sm btn-primary" data-action="move-process" data-id="${escapeHtml(task.id)}">Under Process →</button>
        <button type="button" class="btn btn-sm btn-success" data-action="move-finish" data-id="${escapeHtml(task.id)}" title="Mark Finished">✓ Finish</button>
      `;
    } else if (task.status === 'in_progress') {
      primaryBtns = `
        <button type="button" class="btn btn-sm btn-success" data-action="move-finish" data-id="${escapeHtml(task.id)}">✓ Finish</button>
        <button type="button" class="btn btn-sm btn-secondary" data-action="move-created" data-id="${escapeHtml(task.id)}">← Back</button>
      `;
    } else {
      primaryBtns = `
        <button type="button" class="btn btn-sm btn-secondary" data-action="move-process" data-id="${escapeHtml(task.id)}">↺ Reopen</button>
      `;
    }

    card.innerHTML = `
      <div class="task-main">
        <div class="task-title-line">
          <span class="priority-pill priority-${escapeHtml(task.priority)}">${escapeHtml(task.priority)}</span>
          <span class="task-title">${escapeHtml(task.title)}</span>
          ${tagHtml}
        </div>
        ${notesHtml}
        <div class="task-meta">
          ${timeParts.map((p) => `<span>${escapeHtml(p)}</span>`).join('')}
        </div>
      </div>
      <div class="task-actions">
        ${primaryBtns}
        <button type="button" class="btn btn-sm btn-ghost" data-action="edit" data-id="${escapeHtml(task.id)}">Edit</button>
        <button type="button" class="btn btn-sm btn-danger-ghost" data-action="delete" data-id="${escapeHtml(task.id)}">Delete</button>
      </div>
    `;

    return card;
  }

  function renderStageList(containerId, items, emptyTitle, emptySubtitle) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = '';

    if (items.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <strong>${escapeHtml(emptyTitle)}</strong>
          <span>${escapeHtml(emptySubtitle)}</span>
        </div>
      `;
      return;
    }

    const frag = document.createDocumentFragment();
    for (const task of items) {
      frag.appendChild(renderTaskCard(task));
    }
    container.appendChild(frag);
  }

  function render() {
    // Date controls
    const datePicker = document.getElementById('date-picker');
    if (datePicker && datePicker.value !== state.selectedDate) {
      datePicker.value = state.selectedDate;
    }
    const friendly = document.getElementById('date-friendly-label');
    if (friendly) {
      friendly.textContent = formatDisplayDate(state.selectedDate);
    }

    const todayBtn = document.getElementById('today-btn');
    if (todayBtn) {
      const isToday = state.selectedDate === getTodayLocalDate();
      todayBtn.classList.toggle('btn-primary', !isToday);
      todayBtn.classList.toggle('btn-secondary', isToday);
    }

    // Filtered tasks for date
    const allForDate = state.tasks.filter((t) => t.date === state.selectedDate);
    const totalCount = allForDate.length;
    const totalCreated = allForDate.filter((t) => t.status === 'created').length;
    const totalProcess = allForDate.filter((t) => t.status === 'in_progress').length;
    const totalFinish = allForDate.filter((t) => t.status === 'finished').length;
    const percent = totalCount > 0 ? Math.round((totalFinish / totalCount) * 100) : 0;

    document.getElementById('stat-total').textContent = String(totalCount);
    document.getElementById('stat-created').textContent = String(totalCreated);
    document.getElementById('stat-process').textContent = String(totalProcess);
    document.getElementById('stat-finish').textContent = String(totalFinish);
    document.getElementById('stat-percent').textContent = `${percent}% done`;
    document.getElementById('progress-fill').style.width = `${percent}%`;

    document.getElementById('count-created').textContent = String(totalCreated);
    document.getElementById('count-in_progress').textContent = String(totalProcess);
    document.getElementById('count-finished').textContent = String(totalFinish);

    const visibleTasks = getTasksForSelectedDate();
    const createdTasks = visibleTasks.filter((t) => t.status === 'created');
    const processTasks = visibleTasks.filter((t) => t.status === 'in_progress');
    const finishedTasks = visibleTasks.filter((t) => t.status === 'finished');

    renderStageList(
      'list-created',
      createdTasks,
      'No tasks waiting in Create Task',
      'Type a task above to start planning your day.'
    );
    renderStageList(
      'list-in_progress',
      processTasks,
      'Nothing under process right now',
      'Move a task from "Create Task" here when you begin working on it.'
    );
    renderStageList(
      'list-finished',
      finishedTasks,
      'No finished tasks for this date yet',
      'Completed tasks will appear here with timestamps.'
    );

    // Tabs active state
    ['created', 'in_progress', 'finished'].forEach((tab) => {
      const btn = document.getElementById(`tab-btn-${tab}`);
      const panel = document.getElementById(`panel-${tab}`);
      const isActive = state.activeTab === tab;
      if (btn) {
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-selected', String(isActive));
      }
      if (panel) {
        panel.classList.toggle('active', isActive);
      }
    });

    // Carry-forward banner on Today
    const banner = document.getElementById('carry-forward-banner');
    const prevUnfinished = getUnfinishedPreviousTasks();
    if (
      banner &&
      state.selectedDate === getTodayLocalDate() &&
      prevUnfinished.length > 0 &&
      state.carryDismissedDate !== state.selectedDate
    ) {
      document.getElementById('carry-forward-text').textContent =
        `You have ${prevUnfinished.length} unfinished task${prevUnfinished.length > 1 ? 's' : ''} from earlier dates.`;
      banner.classList.remove('hidden');
    } else if (banner) {
      banner.classList.add('hidden');
    }

    // Version badge
    const versionBadge = document.getElementById('version-badge');
    if (versionBadge) {
      versionBadge.textContent = `v${state.appInfo.version}`;
    }
    const modalVersion = document.getElementById('update-current-version');
    if (modalVersion) {
      modalVersion.textContent = `v${state.appInfo.version} (build #${state.appInfo.buildNumber})`;
    }
  }

  function switchTab(tabName) {
    state.activeTab = tabName;
    render();
  }

  // ---------- History / All Dates ----------

  function renderHistoryModal() {
    const listEl = document.getElementById('history-list');
    const resultsEl = document.getElementById('history-global-results');
    const query = (document.getElementById('history-search-input').value || '').trim().toLowerCase();

    if (query) {
      const matches = state.tasks
        .filter(
          (t) =>
            t.title.toLowerCase().includes(query) ||
            (t.notes || '').toLowerCase().includes(query) ||
            (t.tag || '').toLowerCase().includes(query)
        )
        .sort((a, b) => b.date.localeCompare(a.date));

      resultsEl.classList.remove('hidden');
      listEl.classList.add('hidden');
      resultsEl.innerHTML = '';

      if (matches.length === 0) {
        resultsEl.innerHTML = `<div class="empty-state"><strong>No matching tasks across all dates</strong></div>`;
        return;
      }

      for (const task of matches) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'history-date-row';
        row.innerHTML = `
          <div>
            <strong>${escapeHtml(task.title)}</strong>
            <div class="text-xs muted">${escapeHtml(formatDisplayDate(task.date))} • ${escapeHtml(stageLabel(task.status))}</div>
          </div>
          <span class="priority-pill priority-${escapeHtml(task.priority)}">${escapeHtml(task.priority)}</span>
        `;
        row.addEventListener('click', () => {
          state.selectedDate = task.date;
          state.activeTab = task.status;
          closeModal('history-modal');
          render();
        });
        resultsEl.appendChild(row);
      }
      return;
    }

    resultsEl.classList.add('hidden');
    listEl.classList.remove('hidden');
    listEl.innerHTML = '';

    const byDate = new Map();
    for (const task of state.tasks) {
      if (!byDate.has(task.date)) {
        byDate.set(task.date, { created: 0, in_progress: 0, finished: 0, total: 0 });
      }
      const bucket = byDate.get(task.date);
      bucket.total += 1;
      if (task.status === 'created') bucket.created += 1;
      else if (task.status === 'in_progress') bucket.in_progress += 1;
      else if (task.status === 'finished') bucket.finished += 1;
    }

    const dates = Array.from(byDate.keys()).sort((a, b) => b.localeCompare(a));
    if (dates.length === 0) {
      listEl.innerHTML = `<div class="empty-state"><strong>No date-wise history yet</strong><span>Create your first task to start recording daily history.</span></div>`;
      return;
    }

    for (const dt of dates) {
      const stats = byDate.get(dt);
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'history-date-row';
      row.innerHTML = `
        <div>
          <strong>${escapeHtml(formatDisplayDate(dt))}</strong>
          <div class="text-xs muted">${escapeHtml(dt)} • ${stats.total} task${stats.total > 1 ? 's' : ''}</div>
        </div>
        <div class="history-counts">
          <span class="badge text-blue">Create: ${stats.created}</span>
          <span class="badge text-amber">Process: ${stats.in_progress}</span>
          <span class="badge text-green">Finish: ${stats.finished}</span>
        </div>
      `;
      row.addEventListener('click', () => {
        state.selectedDate = dt;
        closeModal('history-modal');
        render();
      });
      listEl.appendChild(row);
    }
  }

  // ---------- Carry Forward ----------

  function renderCarryModal() {
    const items = getUnfinishedPreviousTasks();
    const container = document.getElementById('carry-list');
    container.innerHTML = '';

    if (items.length === 0) {
      container.innerHTML = `<div class="empty-state"><strong>All previous tasks are already finished!</strong></div>`;
      return;
    }

    for (const task of items) {
      const row = document.createElement('div');
      row.className = 'carry-item';
      row.innerHTML = `
        <label>
          <input type="checkbox" class="carry-check" value="${escapeHtml(task.id)}" checked />
          <span class="flex-1">
            <strong>${escapeHtml(task.title)}</strong>
            <span class="text-xs muted"> (${escapeHtml(task.date)} • ${escapeHtml(stageLabel(task.status))})</span>
          </span>
        </label>
      `;
      container.appendChild(row);
    }
  }

  async function carryForwardIds(ids) {
    if (!ids.length) return;
    const idSet = new Set(ids);
    const now = new Date().toISOString();
    const updatedTasks = [];

    for (const task of state.tasks) {
      if (idSet.has(task.id)) {
        task.date = state.selectedDate;
        task.updatedAt = now;
        updatedTasks.push(task);
      }
    }

    await DB.bulkSaveTasks(updatedTasks);
    closeModal('carry-modal');
    render();
    showToast(`Moved ${updatedTasks.length} task(s) to ${state.selectedDate}`);
  }

  // ---------- Export / Import / Backup ----------

  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function exportAllJson() {
    const payload = {
      app: 'TaskFlow Daily',
      version: state.appInfo.version,
      exportedAt: new Date().toISOString(),
      tasks: state.tasks
    };
    downloadFile(`taskflow-backup-${getTodayLocalDate()}.json`, JSON.stringify(payload, null, 2), 'application/json');
    showToast('Exported date-wise JSON backup');
  }

  function csvCell(val) {
    const str = String(val ?? '');
    const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
    return `"${safe.replace(/"/g, '""')}"`;
  }

  function exportTasksCsv(tasks, filename) {
    const header = ['Date', 'Title', 'Stage', 'Priority', 'Tag', 'Notes', 'CreatedAt', 'StartedAt', 'FinishedAt'];
    const lines = [header.map(csvCell).join(',')];
    const sorted = [...tasks].sort((a, b) => a.date.localeCompare(b.date));
    for (const t of sorted) {
      lines.push([
        t.date,
        t.title,
        stageLabel(t.status),
        t.priority,
        t.tag || '',
        t.notes || '',
        t.createdAt || '',
        t.startedAt || '',
        t.finishedAt || ''
      ].map(csvCell).join(','));
    }
    // Prepend UTF-8 BOM for clean Windows Excel opening
    downloadFile(filename, '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8');
    showToast(`Exported ${tasks.length} task(s) to CSV`);
  }

  async function importBackupFile(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed : parsed.tasks;
      if (!Array.isArray(list)) {
        showToast('Invalid backup JSON format');
        return;
      }

      const valid = list.filter((t) => t && t.id && t.title && t.date);
      const mode = document.getElementById('import-mode-select').value;
      if (mode === 'replace') {
        await DB.replaceAllTasks(valid);
        state.tasks = await DB.getAllTasks();
      } else {
        await DB.bulkSaveTasks(valid);
        state.tasks = await DB.getAllTasks();
      }
      render();
      showToast(`Imported ${valid.length} task(s) (${mode})`);
    } catch (err) {
      showToast(`Import failed: ${err.message}`);
    }
  }

  async function syncBackupToHost(direction) {
    const statusEl = document.getElementById('host-backup-status');
    const baseUrl = normalizeHostUrl(state.updateUrl);
    try {
      if (direction === 'save') {
        statusEl.textContent = 'Saving to host...';
        const res = await fetch(`${baseUrl}/api/backup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tasks: state.tasks })
        });
        if (res.status === 404 || res.status === 405) {
          statusEl.textContent = 'Host folder backup is only for local Start-Host.bat mode. Use Export All Dates (.json) above.';
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        statusEl.textContent = `Saved ${data.taskCount} tasks to host folder (${formatTime(data.savedAt)})`;
        showToast('Backup saved to host folder');
      } else {
        statusEl.textContent = 'Loading from host...';
        const res = await fetch(`${baseUrl}/api/backup`, { cache: 'no-store' });
        if (res.status === 404 || res.status === 405) {
          statusEl.textContent = 'Host folder backup is only for local Start-Host.bat mode. Use Import Backup (.json) above.';
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (!Array.isArray(data.tasks) || data.tasks.length === 0) {
          statusEl.textContent = 'No host backup found yet.';
          return;
        }
        await DB.bulkSaveTasks(data.tasks);
        state.tasks = await DB.getAllTasks();
        render();
        statusEl.textContent = `Merged ${data.tasks.length} tasks from host backup.`;
        showToast(`Restored ${data.tasks.length} tasks from host`);
      }
    } catch (err) {
      statusEl.textContent = `Host unreachable (${baseUrl}).`;
    }
  }

  // ---------- Offline PWA & Standalone Download ----------

  function updateOfflineBadge() {
    const pill = document.getElementById('offline-status-pill');
    const pwaStatus = document.getElementById('pwa-install-status');
    const pwaBtn = document.getElementById('pwa-install-btn');
    const modeLabel = document.getElementById('update-mode-label');

    const isStandalonePwa =
      global.matchMedia && global.matchMedia('(display-mode: standalone)').matches;

    if (IS_STANDALONE_FILE) {
      pill.textContent = global.navigator.onLine ? 'Offline File • Online' : 'Offline File • Ready';
      pill.className = 'status-pill status-ready';
      if (modeLabel) modeLabel.textContent = 'Standalone Offline HTML';
      if (pwaStatus) pwaStatus.textContent = 'Opened from file';
      if (pwaBtn) {
        pwaBtn.textContent = 'Open Host to Install PWA';
        pwaBtn.disabled = false;
      }
      return;
    }

    const hasSw = Boolean(global.navigator.serviceWorker && global.navigator.serviceWorker.controller);
    if (!global.navigator.onLine) {
      pill.textContent = hasSw ? 'Offline Mode • Cached' : 'Offline';
      pill.className = 'status-pill status-offline';
    } else if (isStandalonePwa) {
      pill.textContent = 'Desktop App • Offline Ready';
      pill.className = 'status-pill status-ready';
    } else if (hasSw) {
      pill.textContent = 'Offline Ready';
      pill.className = 'status-pill status-ready';
    } else {
      pill.textContent = 'Host Online';
      pill.className = 'status-pill status-neutral';
    }

    if (modeLabel) {
      modeLabel.textContent = isStandalonePwa ? 'Installed Desktop App (PWA)' : 'Hosted Web / PWA';
    }

    if (pwaStatus && pwaBtn) {
      if (isStandalonePwa) {
        pwaStatus.textContent = 'Installed';
        pwaBtn.textContent = 'Already Installed as Desktop App';
        pwaBtn.disabled = true;
      } else if (state.deferredInstallPrompt) {
        pwaStatus.textContent = 'Ready to Install';
        pwaBtn.textContent = 'Install Offline Desktop App';
        pwaBtn.disabled = false;
      } else {
        pwaStatus.textContent = 'Browser Menu Install';
        pwaBtn.textContent = 'How to Install Desktop App';
        pwaBtn.disabled = false;
      }
    }
  }

  async function registerServiceWorker() {
    if (IS_STANDALONE_FILE || !('serviceWorker' in global.navigator)) {
      updateOfflineBadge();
      return;
    }

    try {
      const reg = await global.navigator.serviceWorker.register('/sw.js');
      state.swRegistration = reg;

      global.navigator.serviceWorker.addEventListener('controllerchange', () => {
        updateOfflineBadge();
      });

      if (reg.active) {
        updateOfflineBadge();
      } else {
        reg.addEventListener('updatefound', () => {
          const worker = reg.installing;
          if (!worker) return;
          worker.addEventListener('statechange', () => {
            if (worker.state === 'activated') {
              updateOfflineBadge();
            }
          });
        });
      }
    } catch (err) {
      updateOfflineBadge();
    }
  }

  async function handlePwaInstallClick() {
    if (IS_STANDALONE_FILE) {
      global.open(normalizeHostUrl(state.updateUrl), '_blank');
      return;
    }
    if (state.deferredInstallPrompt) {
      state.deferredInstallPrompt.prompt();
      const choice = await state.deferredInstallPrompt.userChoice;
      if (choice && choice.outcome === 'accepted') {
        showToast('TaskFlow Daily installed as an offline desktop app!');
      }
      state.deferredInstallPrompt = null;
      updateOfflineBadge();
      return;
    }
    alert(
      'To install TaskFlow Daily as an offline Windows Desktop App:\n\n' +
      '• In Microsoft Edge: Click the "App available" icon in the right side of the address bar, or open Menu (⋯) → Apps → Install this site as an app.\n' +
      '• In Google Chrome: Click the "Install" icon in the address bar, or Menu (⋮) → Cast, save, and share → Install page as app.'
    );
  }

  async function handleDownloadOfflineHtml() {
    const baseUrl = normalizeHostUrl(state.updateUrl);
    try {
      const res = await fetch(`${baseUrl}/api/download-offline`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      let html = await res.text();
      const bakedHost = JSON.stringify(baseUrl).replace(/</g, '\\u003c');
      html = html.replace(
        /window\.__TASKFLOW_DEFAULT_HOST__\s*=\s*[^;]*;/,
        `window.__TASKFLOW_DEFAULT_HOST__ = ${bakedHost};`
      );
      downloadFile(`TaskFlow-Offline-v${state.appInfo.version}.html`, html, 'text/html;charset=utf-8');
      showToast('Downloaded TaskFlow-Offline.html!');
    } catch (err) {
      if (IS_STANDALONE_FILE) {
        downloadFile(
          `TaskFlow-Offline-v${state.appInfo.version}.html`,
          '<!DOCTYPE html>\n' + document.documentElement.outerHTML,
          'text/html;charset=utf-8'
        );
        showToast('Saved current offline HTML copy');
      } else {
        showToast(`Could not download from ${baseUrl}. Make sure host server is running.`);
      }
    }
  }

  // ---------- Live App Updater ----------

  async function fetchVersionInfoWithTimeout(baseUrl, timeoutMs = 3500) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${baseUrl}/api/version`, {
        cache: 'no-store',
        signal: controller.signal
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  function renderUpdateModalState(statusHtml, variant = 'neutral', changelog = null, showApplyBtn = false) {
    const box = document.getElementById('update-status-box');
    const logBox = document.getElementById('update-changelog-box');
    const logList = document.getElementById('update-changelog-list');
    const applyBtn = document.getElementById('update-apply-btn');

    box.innerHTML = statusHtml;
    box.className = 'update-status-box';
    if (variant === 'available') box.classList.add('is-available');
    if (variant === 'error') box.classList.add('is-error');

    if (Array.isArray(changelog) && changelog.length > 0) {
      logList.innerHTML = changelog.map((item) => `<li>${escapeHtml(item)}</li>`).join('');
      logBox.classList.remove('hidden');
    } else {
      logBox.classList.add('hidden');
      logList.innerHTML = '';
    }

    applyBtn.classList.toggle('hidden', !showApplyBtn);
  }

  async function checkForUpdates({ silent = false } = {}) {
    const baseUrl = normalizeHostUrl(state.updateUrl);
    if (!silent) {
      renderUpdateModalState(`Checking for updates at <code>${escapeHtml(baseUrl)}</code>...`);
    }

    try {
      const remote = await fetchVersionInfoWithTimeout(baseUrl);
      state.remoteVersion = remote;
      const hasUpdate = isRemoteNewer(remote, state.appInfo);
      document.getElementById('update-dot').classList.toggle('hidden', !hasUpdate);

      if (!silent) {
        if (hasUpdate) {
          renderUpdateModalState(
            `<strong>New Update Available: v${escapeHtml(remote.version)}</strong> (build #${escapeHtml(String(remote.buildNumber || 1))}).<br>Your saved date-wise tasks will stay 100% safe.`,
            'available',
            remote.changelog || [],
            true
          );
        } else {
          renderUpdateModalState(
            `You are running the latest version (<strong>v${escapeHtml(state.appInfo.version)}</strong>).`,
            'neutral',
            remote.changelog || [],
            false
          );
        }
      }
      return hasUpdate;
    } catch (err) {
      if (!silent) {
        renderUpdateModalState(
          `Could not reach Update Host at <code>${escapeHtml(baseUrl)}</code>.<br>Start your local host server (<code>Start-Host.bat</code>) when updating, or use a manual update <code>.json</code> file below.`,
          'error',
          null,
          false
        );
      }
      return false;
    }
  }

  function sendSwMessage(worker, msg) {
    return new Promise((resolve, reject) => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => reject(new Error('Service worker update timed out')), 12000);
      channel.port1.onmessage = (event) => {
        clearTimeout(timer);
        if (event.data && event.data.ok) resolve(event.data);
        else reject(new Error((event.data && event.data.error) || 'Cache refresh failed'));
      };
      worker.postMessage(msg, [channel.port2]);
    });
  }

  function waitForWorkerActivation(worker) {
    return new Promise((resolve) => {
      if (!worker || worker.state === 'activated') {
        resolve();
        return;
      }
      const timer = setTimeout(resolve, 10000);
      worker.addEventListener('statechange', () => {
        if (worker.state === 'waiting') {
          worker.postMessage({ type: 'SKIP_WAITING' });
        } else if (worker.state === 'activated' || worker.state === 'redundant') {
          clearTimeout(timer);
          resolve();
        }
      });
    });
  }

  async function applyRemoteUpdate() {
    const baseUrl = normalizeHostUrl(state.updateUrl);
    const applyBtn = document.getElementById('update-apply-btn');
    applyBtn.disabled = true;
    applyBtn.textContent = 'Updating...';

    try {
      if (IS_STANDALONE_FILE) {
        const res = await fetch(`${baseUrl}/api/update-bundle`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const bundle = await res.json();
        await applyBundleObject(bundle);
        return;
      }

      // PWA / Hosted mode: update Service Worker or force-refresh Cache Storage
      if ('serviceWorker' in global.navigator) {
        const reg = state.swRegistration || (await global.navigator.serviceWorker.getRegistration());
        if (reg) {
          await reg.update();
          const pendingWorker = reg.installing || reg.waiting;
          if (pendingWorker) {
            if (reg.waiting) {
              reg.waiting.postMessage({ type: 'SKIP_WAITING' });
            }
            await waitForWorkerActivation(pendingWorker);
          } else if (reg.active) {
            await sendSwMessage(reg.active, {
              type: 'FORCE_REFRESH_CACHE',
              assets: [
                '/',
                '/index.html',
                '/styles.css',
                '/db.js',
                '/app.js',
                '/manifest.webmanifest',
                '/version.json',
                '/icons/icon.svg',
                '/icons/icon-192.png',
                '/icons/icon-512.png'
              ]
            });
          }
        }
      }

      showToast('Features updated! Reloading app...');
      setTimeout(() => global.location.reload(), 650);
    } catch (err) {
      renderUpdateModalState(
        `Update failed: ${escapeHtml(err.message)}`,
        'error',
        null,
        true
      );
      applyBtn.disabled = false;
      applyBtn.textContent = 'Update Features Now';
    }
  }

  async function applyBundleObject(bundle) {
    if (!bundle || !bundle.html || !bundle.styles || !bundle.dbJs || !bundle.appJs) {
      throw new Error('Invalid update package format');
    }
    const payload = {
      ...bundle,
      appliedAt: new Date().toISOString()
    };
    await DB.saveRuntimeBundle(payload);
    showToast(`Updated to v${bundle.version}! Reloading...`);
    setTimeout(() => global.location.reload(), 650);
  }

  async function handleManualUpdateFile(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const bundle = JSON.parse(text);
      if (!IS_STANDALONE_FILE) {
        showToast('In Hosted/PWA mode, click "Update Features Now" directly from the host. Offline file packages apply to standalone TaskFlow-Offline.html.');
        return;
      }
      await applyBundleObject(bundle);
    } catch (err) {
      renderUpdateModalState(`Failed to apply update file: ${escapeHtml(err.message)}`, 'error');
    }
  }

  // ---------- Theme ----------

  function applyTheme(theme) {
    state.theme = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', state.theme);
  }

  async function toggleTheme() {
    const next = state.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    await DB.setMeta('theme', next);
  }

  // ---------- Load Current App Metadata ----------

  async function loadAppMetadata() {
    if (IS_STANDALONE_FILE && global.__TASKFLOW_BUNDLE_INFO__) {
      state.appInfo = { ...DEFAULT_APP_INFO, ...global.__TASKFLOW_BUNDLE_INFO__ };
      return;
    }

    try {
      const res = await fetch('/version.json', { cache: 'default' });
      if (res.ok) {
        const info = await res.json();
        state.appInfo = { ...DEFAULT_APP_INFO, ...info };
      }
    } catch (err) {
      // Fallback to default metadata when offline without version.json cached
    }
  }

  // ---------- Event Binding ----------

  function bindEvents() {
    // Tabs
    ['created', 'in_progress', 'finished'].forEach((tab) => {
      document.getElementById(`tab-btn-${tab}`).addEventListener('click', () => switchTab(tab));
    });

    // Create task form
    document.getElementById('create-task-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const titleInput = document.getElementById('task-title-input');
      const priorityInput = document.getElementById('task-priority-input');
      const tagInput = document.getElementById('task-tag-input');
      const notesInput = document.getElementById('task-notes-input');

      await addTask({
        title: titleInput.value,
        priority: priorityInput.value,
        tag: tagInput.value,
        notes: notesInput.value,
        status: 'created'
      });

      titleInput.value = '';
      notesInput.value = '';
      titleInput.focus();
    });

    document.getElementById('quick-add-process-btn').addEventListener('click', () => {
      switchTab('created');
      document.getElementById('task-title-input').focus();
    });

    // Event delegation for task card action buttons
    ['list-created', 'list-in_progress', 'list-finished'].forEach((listId) => {
      document.getElementById(listId).addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-action]');
        if (!btn) return;
        const action = btn.dataset.action;
        const id = btn.dataset.id;

        if (action === 'move-process') moveTaskStage(id, 'in_progress');
        else if (action === 'move-finish') moveTaskStage(id, 'finished');
        else if (action === 'move-created') moveTaskStage(id, 'created');
        else if (action === 'delete') removeTask(id);
        else if (action === 'edit') openEditModal(id);
      });
    });

    // Date navigation
    document.getElementById('prev-date-btn').addEventListener('click', () => {
      state.selectedDate = shiftDate(state.selectedDate, -1);
      render();
    });
    document.getElementById('next-date-btn').addEventListener('click', () => {
      state.selectedDate = shiftDate(state.selectedDate, 1);
      render();
    });
    document.getElementById('today-btn').addEventListener('click', () => {
      state.selectedDate = getTodayLocalDate();
      render();
    });
    document.getElementById('date-picker').addEventListener('change', (e) => {
      if (e.target.value) {
        state.selectedDate = e.target.value;
        render();
      }
    });

    // Filters
    document.getElementById('search-input').addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      render();
    });
    document.getElementById('priority-filter').addEventListener('change', (e) => {
      state.priorityFilter = e.target.value;
      render();
    });

    // Finish panel helpers
    document.getElementById('clear-finished-btn').addEventListener('click', clearFinishedForDate);
    document.getElementById('export-day-csv-btn').addEventListener('click', () => {
      const dayTasks = state.tasks.filter((t) => t.date === state.selectedDate);
      exportTasksCsv(dayTasks, `tasks-${state.selectedDate}.csv`);
    });

    // Edit modal form
    document.getElementById('edit-task-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = document.getElementById('edit-id').value;
      const idx = state.tasks.findIndex((t) => t.id === id);
      if (idx === -1) return;

      const prev = state.tasks[idx];
      const nextStatus = document.getElementById('edit-status').value;
      const now = new Date().toISOString();

      const updated = {
        ...prev,
        title: document.getElementById('edit-title').value.trim() || prev.title,
        date: document.getElementById('edit-date').value || prev.date,
        status: nextStatus,
        priority: document.getElementById('edit-priority').value,
        tag: document.getElementById('edit-tag').value.trim(),
        notes: document.getElementById('edit-notes').value.trim(),
        updatedAt: now
      };

      if (nextStatus === 'in_progress' && !updated.startedAt) updated.startedAt = now;
      if (nextStatus === 'finished' && !updated.finishedAt) updated.finishedAt = now;
      if (nextStatus !== 'finished') updated.finishedAt = null;

      state.tasks[idx] = updated;
      await DB.saveTask(updated);
      closeModal('edit-modal');
      render();
      showToast('Task updated');
    });

    // History modal
    document.getElementById('history-btn').addEventListener('click', () => {
      document.getElementById('history-search-input').value = '';
      renderHistoryModal();
      openModal('history-modal');
    });
    document.getElementById('history-search-input').addEventListener('input', renderHistoryModal);

    // Offline modal
    document.getElementById('offline-modal-btn').addEventListener('click', () => {
      updateOfflineBadge();
      openModal('offline-modal');
    });
    document.getElementById('pwa-install-btn').addEventListener('click', handlePwaInstallClick);
    document.getElementById('download-offline-html-btn').addEventListener('click', handleDownloadOfflineHtml);
    document.getElementById('export-json-btn').addEventListener('click', exportAllJson);
    document.getElementById('export-csv-btn').addEventListener('click', () => {
      exportTasksCsv(state.tasks, `taskflow-all-dates-${getTodayLocalDate()}.csv`);
    });
    document.getElementById('import-json-input').addEventListener('change', async (e) => {
      await importBackupFile(e.target.files[0]);
      e.target.value = '';
    });
    document.getElementById('host-backup-save-btn').addEventListener('click', () => syncBackupToHost('save'));
    document.getElementById('host-backup-load-btn').addEventListener('click', () => syncBackupToHost('load'));

    // Update modal
    document.getElementById('update-modal-btn').addEventListener('click', () => {
      document.getElementById('update-host-url').value = state.updateUrl;
      openModal('update-modal');
      checkForUpdates({ silent: false });
    });
    document.getElementById('update-save-url-btn').addEventListener('click', async () => {
      state.updateUrl = normalizeHostUrl(document.getElementById('update-host-url').value);
      document.getElementById('update-host-url').value = state.updateUrl;
      await DB.setMeta('update_url', state.updateUrl);
      showToast('Saved Update Host URL');
      checkForUpdates({ silent: false });
    });
    document.getElementById('update-check-btn').addEventListener('click', () => checkForUpdates({ silent: false }));
    document.getElementById('update-apply-btn').addEventListener('click', applyRemoteUpdate);
    document.getElementById('update-download-pkg-btn').addEventListener('click', async () => {
      const baseUrl = normalizeHostUrl(state.updateUrl);
      try {
        const res = await fetch(`${baseUrl}/api/update-bundle`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const bundle = await res.json();
        downloadFile(
          `taskflow-update-v${bundle.version || state.appInfo.version}.json`,
          JSON.stringify(bundle, null, 2),
          'application/json'
        );
        showToast('Downloaded update package (.json)');
      } catch (err) {
        showToast(`Could not download update package from ${baseUrl}`);
      }
    });
    document.getElementById('update-file-input').addEventListener('change', async (e) => {
      await handleManualUpdateFile(e.target.files[0]);
      e.target.value = '';
    });

    // Carry forward banner & modal
    document.getElementById('carry-forward-open-btn').addEventListener('click', () => {
      renderCarryModal();
      openModal('carry-modal');
    });
    document.getElementById('carry-forward-dismiss-btn').addEventListener('click', () => {
      state.carryDismissedDate = state.selectedDate;
      render();
    });
    document.getElementById('carry-move-all-btn').addEventListener('click', () => {
      const ids = getUnfinishedPreviousTasks().map((t) => t.id);
      carryForwardIds(ids);
    });
    document.getElementById('carry-move-selected-btn').addEventListener('click', () => {
      const checks = Array.from(document.querySelectorAll('.carry-check:checked'));
      carryForwardIds(checks.map((c) => c.value));
    });

    // Theme toggle
    document.getElementById('theme-toggle-btn').addEventListener('click', toggleTheme);

    // Close modals via button or backdrop click or Escape
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) backdrop.classList.add('hidden');
      });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        document.querySelectorAll('.modal-backdrop:not(.hidden)').forEach((m) => m.classList.add('hidden'));
      } else if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        state.selectedDate = shiftDate(state.selectedDate, -1);
        render();
      } else if (e.altKey && e.key === 'ArrowRight') {
        e.preventDefault();
        state.selectedDate = shiftDate(state.selectedDate, 1);
        render();
      }
    });

    // Network & PWA Install Events
    global.addEventListener('online', updateOfflineBadge);
    global.addEventListener('offline', updateOfflineBadge);
    global.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      updateOfflineBadge();
    });
    global.addEventListener('appinstalled', () => {
      state.deferredInstallPrompt = null;
      updateOfflineBadge();
      showToast('TaskFlow Daily installed on your laptop!');
    });
  }

  function openEditModal(taskId) {
    const task = state.tasks.find((t) => t.id === taskId);
    if (!task) return;
    document.getElementById('edit-id').value = task.id;
    document.getElementById('edit-title').value = task.title;
    document.getElementById('edit-date').value = task.date;
    document.getElementById('edit-status').value = task.status;
    document.getElementById('edit-priority').value = task.priority;
    document.getElementById('edit-tag').value = task.tag || '';
    document.getElementById('edit-notes').value = task.notes || '';
    openModal('edit-modal');
  }

  // ---------- Bootstrap ----------

  async function initApp() {
    await DB.init();
    await loadAppMetadata();

    const savedTheme = await DB.getMeta('theme', null);
    if (savedTheme) {
      applyTheme(savedTheme);
    } else if (global.matchMedia && global.matchMedia('(prefers-color-scheme: dark)').matches) {
      applyTheme('dark');
    } else {
      applyTheme('light');
    }

    const savedUrl = await DB.getMeta('update_url', null);
    if (savedUrl) {
      state.updateUrl = normalizeHostUrl(savedUrl);
    }

    state.tasks = await DB.getAllTasks();
    bindEvents();
    render();
    registerServiceWorker();
    updateOfflineBadge();

    // Non-blocking background update check
    if (global.navigator.onLine) {
      setTimeout(() => checkForUpdates({ silent: true }), 900);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
  } else {
    initApp();
  }
})(window);
