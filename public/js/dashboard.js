(function () {
  'use strict';

  const state = {
    admin: null,
    activeView: 'overview',
    projects: [],
    keys: [],
    scripts: [],
    variables: [],
    sessions: [],
    traces: [],
    orders: [],
    team: [],
    blacklist: [],
    logs: [],
    settings: null,
    selectedKeyIds: new Set(),
    activeScriptId: null,
    revealedSecrets: new Set(),
    lastSimSessionToken: '',
    setupMode: false,
    totpStep: false,
    eventSource: null,
  };

  // ---- Utilities ----
  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function fmtDate(iso) {
    if (!iso) return 'Never';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }
  function fmtDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  function toast(message, kind = 'info') {
    const c = document.getElementById('toast-container');
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = message;
    c.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 220); }, 3200);
  }
  async function copyText(text, label = 'Copied to clipboard') {
    try { await navigator.clipboard.writeText(text); toast(label, 'ok'); }
    catch { toast('Clipboard unavailable — copy manually.', 'err'); }
  }
  function downloadFile(filename, content, mime = 'text/plain') {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  }

  async function api(url, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (opts.body !== undefined && typeof opts.body !== 'string') {
      headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(url, { credentials: 'same-origin', ...opts, headers });
    let data = {};
    try { data = await res.json(); } catch { data = {}; }
    if (res.status === 401 && !url.startsWith('/api/auth/')) {
      disconnectSSE();
      showAuthScreen(false);
      throw new Error(data.message || 'Session expired.');
    }
    if (!res.ok) {
      const err = new Error(data.message || `Request failed (HTTP ${res.status})`);
      err.data = data;
      throw err;
    }
    return data;
  }

  // ---- Modal ----
  const modalBackdrop = document.getElementById('modal-backdrop');
  const modalBox = document.getElementById('modal-box');
  function openModal({ title, bodyHtml, footHtml = '', large = false, onMount = null }) {
    document.getElementById('modal-title').textContent = title;
    document.getElementById('modal-body').innerHTML = bodyHtml;
    document.getElementById('modal-foot').innerHTML = footHtml;
    modalBox.classList.toggle('modal-lg', Boolean(large));
    modalBackdrop.classList.remove('hidden');
    if (onMount) onMount(document.getElementById('modal-body'), document.getElementById('modal-foot'));
  }
  function closeModal() {
    modalBackdrop.classList.add('hidden');
    document.getElementById('modal-body').innerHTML = '';
    document.getElementById('modal-foot').innerHTML = '';
  }
  document.getElementById('modal-close-btn').addEventListener('click', closeModal);
  modalBackdrop.addEventListener('click', (e) => { if (e.target === modalBackdrop) closeModal(); });

  // ---- SSE Live Stream ----
  function connectSSE() {
    disconnectSSE();
    const badge = document.getElementById('sse-badge');
    try {
      const es = new EventSource('/api/admin/events');
      state.eventSource = es;
      es.addEventListener('ready', () => {
        badge.className = 'badge badge-active';
        badge.textContent = 'Live';
      });
      es.addEventListener('log', (ev) => {
        try {
          const entry = JSON.parse(ev.data);
          state.logs.unshift(entry);
          if (state.activeView === 'logs') renderLogsTable();
          if (state.activeView === 'overview') loadOverview();
        } catch { /* ignore */ }
      });
      es.addEventListener('sessions', () => {
        if (state.activeView === 'sessions') loadSessions();
      });
      es.onerror = () => {
        badge.className = 'badge badge-neutral';
        badge.textContent = 'Reconnecting';
      };
    } catch {
      badge.className = 'badge badge-neutral';
      badge.textContent = 'Manual';
    }
  }
  function disconnectSSE() {
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }
  }

  // ---- Auth ----
  const authScreen = document.getElementById('auth-screen');
  const consoleShell = document.getElementById('console-shell');
  const authAlert = document.getElementById('auth-alert');

  function showAuthScreen(setupRequired) {
    state.setupMode = Boolean(setupRequired);
    state.totpStep = false;
    authScreen.classList.remove('hidden');
    consoleShell.classList.add('hidden');
    authAlert.classList.add('hidden');
    document.getElementById('auth-title').textContent = setupRequired ? 'Create Owner Account' : 'Sign in to console';
    document.getElementById('auth-lead').textContent = setupRequired
      ? 'First-time setup is unlocked until the Owner account is created.'
      : 'Authenticate to manage license keys, scripts, and Lua client telemetry.';
    document.getElementById('auth-name-field').classList.toggle('hidden', !setupRequired);
    document.getElementById('auth-seed-field').classList.toggle('hidden', !setupRequired);
    document.getElementById('auth-totp-field').classList.add('hidden');
    document.getElementById('auth-submit-btn').textContent = setupRequired ? 'Complete Setup' : 'Sign In';
  }

  function applyRoleVisibility(role) {
    const isOwner = role === 'owner';
    const isAdminOrOwner = role === 'owner' || role === 'admin';
    document.querySelectorAll('.admin-only').forEach((el) => el.classList.toggle('hidden', !isAdminOrOwner));
    document.querySelectorAll('.owner-only').forEach((el) => el.classList.toggle('hidden', !isOwner));
  }

  function showConsole(admin) {
    state.admin = admin;
    authScreen.classList.add('hidden');
    consoleShell.classList.remove('hidden');
    document.getElementById('admin-name').textContent = admin.name || 'Owner';
    document.getElementById('admin-email').textContent = admin.email || '';
    document.getElementById('admin-role-badge').textContent = admin.role || 'owner';
    const creditsChip = document.getElementById('reseller-credits-chip');
    if (admin.role === 'reseller') {
      creditsChip.classList.remove('hidden');
      creditsChip.textContent = `Credits: ${admin.credits ?? 0}`;
    } else {
      creditsChip.classList.add('hidden');
    }
    applyRoleVisibility(admin.role || 'owner');
    connectSSE();
    switchView(state.activeView || 'overview');
  }

  document.getElementById('auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('auth-submit-btn');
    const email = document.getElementById('auth-email').value.trim();
    const password = document.getElementById('auth-password').value;
    const totpCode = document.getElementById('auth-totp').value.trim();
    authAlert.classList.add('hidden');
    btn.disabled = true;

    try {
      const endpoint = state.setupMode ? '/api/auth/setup' : '/api/auth/login';
      const body = state.setupMode
        ? { name: document.getElementById('auth-name').value.trim() || 'Owner', email, password, seedSample: document.getElementById('auth-seed').checked }
        : { email, password, totpCode };
      const data = await api(endpoint, { method: 'POST', body });
      document.getElementById('auth-totp').value = '';
      showConsole(data.admin);
      toast(state.setupMode ? 'Volt X workspace initialized!' : 'Signed in.', 'ok');
    } catch (err) {
      if (err.data?.totpRequired) {
        state.totpStep = true;
        document.getElementById('auth-totp-field').classList.remove('hidden');
        document.getElementById('auth-totp').focus();
      }
      authAlert.textContent = err.message;
      authAlert.classList.remove('hidden');
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('logout-btn').addEventListener('click', async () => {
    disconnectSSE();
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    showAuthScreen(false);
    toast('Signed out.', 'info');
  });

  // ---- Navigation ----
  const VIEW_TITLES = {
    overview: 'Overview', projects: 'Projects', keys: 'License Keys', scripts: 'Lua Scripts Vault',
    variables: 'Remote Variables', sessions: 'Live Sessions', traces: 'Anti-Leak Tracer',
    simulator: 'API Simulator', orders: 'Storefront Orders', team: 'Team & Resellers',
    blacklist: 'Blacklist', logs: 'Audit Logs', settings: 'Settings',
  };

  function switchView(viewName) {
    state.activeView = viewName;
    document.getElementById('topbar-title').textContent = VIEW_TITLES[viewName] || 'Console';
    document.querySelectorAll('.nav-item').forEach((btn) => btn.classList.toggle('active', btn.dataset.view === viewName));
    document.querySelectorAll('.view-panel').forEach((panel) => panel.classList.toggle('active', panel.id === `view-${viewName}`));
    document.getElementById('sidebar').classList.remove('open');
    loadActiveView();
  }

  document.querySelectorAll('.nav-item').forEach((btn) => btn.addEventListener('click', () => switchView(btn.dataset.view)));
  document.querySelectorAll('[data-goto]').forEach((btn) => btn.addEventListener('click', () => switchView(btn.dataset.goto)));
  document.getElementById('open-sidebar-btn').addEventListener('click', () => document.getElementById('sidebar').classList.add('open'));
  document.getElementById('close-sidebar-btn').addEventListener('click', () => document.getElementById('sidebar').classList.remove('open'));
  document.getElementById('global-refresh-btn').addEventListener('click', () => loadActiveView(true));
  document.getElementById('quick-gen-key-btn').addEventListener('click', async () => { await ensureProjects(); openGenerateKeysModal(); });

  async function ensureProjects() {
    if (!state.projects.length) {
      const data = await api('/api/admin/projects');
      state.projects = data.projects || [];
    }
  }

  async function loadActiveView(notify = false) {
    try {
      switch (state.activeView) {
        case 'overview': await loadOverview(); break;
        case 'projects': await loadProjects(); break;
        case 'keys': await loadProjects(); await loadKeys(); break;
        case 'scripts': await loadProjects(); await loadScripts(); break;
        case 'variables': await loadProjects(); await loadVariables(); break;
        case 'sessions': await loadSessions(); break;
        case 'traces': await loadTraces(); break;
        case 'simulator': await loadProjects(); renderSimulatorSelect(); break;
        case 'orders': await loadOrders(); break;
        case 'team': await loadProjects(); await loadTeam(); break;
        case 'blacklist': await loadBlacklist(); break;
        case 'logs': await loadLogs(); break;
        case 'settings': await loadSettings(); break;
      }
      if (notify) toast('Refreshed.', 'info');
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  // ---- OVERVIEW ----
  function renderChart(timeline) {
    const wrap = document.getElementById('overview-chart-wrap');
    if (!timeline || !timeline.length) { wrap.innerHTML = '<div class="empty-state"><p>No authentication traffic yet.</p></div>'; return; }
    const width = 640, height = 210, padL = 32, padR = 12, padT = 14, padB = 28;
    const plotW = width - padL - padR, plotH = height - padT - padB;
    const maxVal = Math.max(4, ...timeline.map((d) => d.allowed + d.blocked));
    const slotW = plotW / timeline.length, barW = Math.max(10, slotW * 0.56);
    const gridLines = [0, 0.25, 0.5, 0.75, 1].map((frac) => {
      const y = padT + plotH * (1 - frac);
      return `<line x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" stroke="#232730" stroke-width="1"/>
              <text x="${padL - 8}" y="${y + 4}" text-anchor="end" fill="#687082" font-size="10" font-family="JetBrains Mono, monospace">${Math.round(maxVal * frac)}</text>`;
    }).join('');
    const bars = timeline.map((d, idx) => {
      const cx = padL + idx * slotW + (slotW - barW) / 2;
      const okH = (d.allowed / maxVal) * plotH, errH = (d.blocked / maxVal) * plotH;
      const okY = padT + plotH - okH, errY = okY - errH;
      const showLabel = idx % 2 === 0 || idx === timeline.length - 1;
      return `<g><title>${esc(d.label)}: ${d.allowed} verified, ${d.blocked} blocked</title>
        ${okH > 0 ? `<rect x="${cx}" y="${okY}" width="${barW}" height="${okH}" rx="2" fill="#22c55e" opacity="0.88"/>` : ''}
        ${errH > 0 ? `<rect x="${cx}" y="${errY}" width="${barW}" height="${errH}" rx="2" fill="#ef4444" opacity="0.9"/>` : ''}
        ${showLabel ? `<text x="${cx + barW / 2}" y="${height - 8}" text-anchor="middle" fill="#687082" font-size="10" font-family="JetBrains Mono, monospace">${esc(d.label)}</text>` : ''}</g>`;
    }).join('');
    wrap.innerHTML = `<svg viewBox="0 0 ${width} ${height}" class="chart-svg">${gridLines}${bars}</svg>`;
  }

  async function loadOverview() {
    const data = await api('/api/admin/overview');
    const m = data.metrics;
    document.getElementById('maintenance-badge').classList.toggle('hidden', !data.maintenanceMode);
    document.getElementById('overview-empty-banner').classList.toggle('hidden', m.totalProjects > 0 || state.admin?.role === 'reseller');
    document.getElementById('kpi-grid').innerHTML = `
      <div class="kpi-card"><div class="kpi-label">Active License Keys</div><div class="kpi-value">${m.activeKeys}</div><div class="kpi-sub">${m.totalKeys} total · ${m.pausedKeys} paused · ${m.bannedKeys} banned</div></div>
      <div class="kpi-card"><div class="kpi-label">Total Executions</div><div class="kpi-value">${m.totalExecutions.toLocaleString()}</div><div class="kpi-sub">${m.activeSessions} live session${m.activeSessions === 1 ? '' : 's'}</div></div>
      <div class="kpi-card"><div class="kpi-label">Blocked Attempts (24h)</div><div class="kpi-value" style="color:${m.blocked24h > 0 ? '#fca5a5' : 'inherit'};">${m.blocked24h}</div><div class="kpi-sub">${m.blacklistCount} active blacklist rule${m.blacklistCount === 1 ? '' : 's'}</div></div>
      <div class="kpi-card"><div class="kpi-label">Protected Projects</div><div class="kpi-value">${m.activeProjects}</div><div class="kpi-sub">${m.totalScripts} script${m.totalScripts === 1 ? '' : 's'} · ${m.totalVariables} var${m.totalVariables === 1 ? '' : 's'}</div></div>
    `;
    renderChart(data.timeline);
    const tierTotal = Math.max(1, m.totalKeys);
    document.getElementById('overview-tiers').innerHTML = `<div class="tier-bar-list">${['lifetime', 'premium', 'standard', 'trial'].map((key) => {
      const count = data.tiers[key] || 0, pct = Math.round((count / tierTotal) * 100);
      return `<div><div class="tier-bar-meta"><span style="text-transform:capitalize;">${key}</span><span class="mono" style="color:var(--text-secondary);">${count} (${pct}%)</span></div><div class="tier-bar-track"><div class="tier-bar-fill ${key}" style="width:${pct}%;"></div></div></div>`;
    }).join('')}</div>`;
    const logsBody = document.getElementById('overview-logs-body');
    logsBody.innerHTML = !data.recentLogs?.length
      ? '<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:26px;">No events logged yet.</td></tr>'
      : data.recentLogs.map((l) => `<tr><td class="mono" style="font-size:12px;color:var(--text-muted);white-space:nowrap;">${esc(fmtDateTime(l.createdAt))}</td><td><span class="badge badge-${esc(l.status)}">${esc(l.type.replace(/_/g, ' '))}</span></td><td>${esc(l.projectName)}</td><td class="mono" style="font-size:12px;">${esc(l.keyPreview || '—')}</td><td style="color:var(--text-secondary);">${esc(l.message)}</td></tr>`).join('');
  }

  document.getElementById('seed-sample-btn').addEventListener('click', async () => {
    try { const res = await api('/api/admin/seed-sample', { method: 'POST' }); toast(res.message, 'ok'); loadOverview(); }
    catch (err) { toast(err.message, 'err'); }
  });

  // ---- PROJECTS (with Checkpoints config) ----
  async function loadProjects() {
    const data = await api('/api/admin/projects');
    state.projects = data.projects || [];
    populateProjectFilters();
    renderProjectsGrid();
  }
  function populateProjectFilters() {
    const f = document.getElementById('keys-filter-project');
    const prev = f.value;
    f.innerHTML = '<option value="">All Projects</option>' + state.projects.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
    if (prev) f.value = prev;
  }
  function renderProjectsGrid() {
    const grid = document.getElementById('projects-grid');
    const isReseller = state.admin?.role === 'reseller';
    if (!state.projects.length) {
      grid.innerHTML = '<div class="panel" style="grid-column:1/-1;"><div class="empty-state"><h4>No projects yet</h4><p>Create your first project to receive an isolated App ID and HMAC-SHA256 secret.</p></div></div>';
      return;
    }
    grid.innerHTML = state.projects.map((p) => {
      const revealed = state.revealedSecrets.has(p.id);
      const maskedSecret = p.appSecret ? ('•'.repeat(24) + p.appSecret.slice(-6)) : 'Hidden for reseller';
      return `<article class="project-card">
        <div class="project-card-head"><div><h4>${esc(p.name)}</h4><div class="hint">${esc(p.description || 'Isolated Lua authentication project.')}</div></div><span class="badge ${p.status === 'active' ? 'badge-active' : 'badge-paused'}">${esc(p.status)}</span></div>
        <div style="display:flex;flex-direction:column;gap:8px;">
          <div class="hint">App ID</div>
          <div class="cred-box"><code>${esc(p.appId)}</code><button type="button" class="btn btn-ghost btn-sm" data-copy="${esc(p.appId)}">Copy</button></div>
          ${!isReseller && p.appSecret ? `<div class="hint">HMAC-SHA256 App Secret</div><div class="cred-box"><code>${esc(revealed ? p.appSecret : maskedSecret)}</code><div style="display:flex;gap:4px;"><button type="button" class="btn btn-ghost btn-sm" data-toggle-secret="${esc(p.id)}">${revealed ? 'Hide' : 'Show'}</button><button type="button" class="btn btn-ghost btn-sm" data-copy="${esc(p.appSecret)}">Copy</button><button type="button" class="btn btn-ghost btn-sm" data-rotate-secret="${esc(p.id)}">Rotate</button></div></div>` : ''}
        </div>
        <div class="project-flags">
          <span class="badge badge-neutral">v${esc(p.scriptVersion)}</span>
          <span class="badge ${p.requireHwid ? 'badge-info' : 'badge-neutral'}">${p.requireHwid ? 'HWID Locked' : 'HWID Optional'}</span>
          <span class="badge ${p.requireSignature ? 'badge-premium' : 'badge-neutral'}">${p.requireSignature ? 'HMAC Enforced' : 'HMAC Optional'}</span>
          ${p.checkpoints?.enabled ? `<span class="badge badge-active">GetKey: ${p.checkpoints.steps} steps</span>` : ''}
          <span class="badge badge-neutral">${p.keyCount || 0} key${p.keyCount === 1 ? '' : 's'} · ${p.scriptCount || 0} script${p.scriptCount === 1 ? '' : 's'}</span>
        </div>
        ${!isReseller ? `<div style="display:flex;gap:8px;justify-content:flex-end;border-top:1px solid var(--border);padding-top:12px;"><button type="button" class="btn btn-secondary btn-sm" data-edit-project="${esc(p.id)}">Edit &amp; Checkpoints</button>${state.admin?.role === 'owner' ? `<button type="button" class="btn btn-danger btn-sm" data-delete-project="${esc(p.id)}">Delete</button>` : ''}</div>` : ''}
      </article>`;
    }).join('');
    grid.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => copyText(b.dataset.copy)));
    grid.querySelectorAll('[data-toggle-secret]').forEach((b) => b.addEventListener('click', () => { const id = b.dataset.toggleSecret; state.revealedSecrets.has(id) ? state.revealedSecrets.delete(id) : state.revealedSecrets.add(id); renderProjectsGrid(); }));
    grid.querySelectorAll('[data-rotate-secret]').forEach((b) => b.addEventListener('click', async () => { if (!confirm('Rotate HMAC secret?')) return; await api(`/api/admin/projects/${b.dataset.rotateSecret}/rotate-secret`, { method: 'POST' }); toast('Secret rotated.', 'ok'); loadProjects(); }));
    grid.querySelectorAll('[data-edit-project]').forEach((b) => b.addEventListener('click', () => openProjectModal(state.projects.find((x) => x.id === b.dataset.editProject))));
    grid.querySelectorAll('[data-delete-project]').forEach((b) => b.addEventListener('click', async () => { const p = state.projects.find((x) => x.id === b.dataset.deleteProject); if (!p || !confirm(`Delete "${p.name}"?`)) return; await api(`/api/admin/projects/${p.id}`, { method: 'DELETE' }); toast('Project deleted.', 'info'); loadProjects(); }));
  }

  function openProjectModal(existing = null) {
    const isEdit = Boolean(existing);
    const cp = existing?.checkpoints || {};
    openModal({
      title: isEdit ? `Edit ${existing.name}` : 'Create Project',
      large: true,
      bodyHtml: `
        <div class="form-grid">
          <div class="field"><label for="pm-name">Project Name</label><input id="pm-name" class="input" value="${esc(existing?.name || '')}" required /></div>
          <div class="field"><label for="pm-version">Script Version</label><input id="pm-version" class="input mono" value="${esc(existing?.scriptVersion || '1.0.0')}" /></div>
        </div>
        <div class="field"><label for="pm-desc">Description</label><input id="pm-desc" class="input" value="${esc(existing?.description || '')}" /></div>
        <div class="form-grid">
          <div class="field"><label for="pm-cooldown">HWID Reset Cooldown (hrs)</label><input id="pm-cooldown" type="number" min="0" max="720" class="input" value="${esc(existing?.hwidResetCooldownHours ?? 24)}" /></div>
          <div class="field"><label for="pm-announce">Client Announcement</label><input id="pm-announce" class="input" value="${esc(existing?.announcement || '')}" /></div>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:14px;">
          <label class="checkbox-row"><input type="checkbox" id="pm-hwid" ${existing ? (existing.requireHwid ? 'checked' : '') : 'checked'} /><span>Require HWID</span></label>
          <label class="checkbox-row"><input type="checkbox" id="pm-sig" ${existing?.requireSignature ? 'checked' : ''} /><span>Enforce HMAC-SHA256</span></label>
          <label class="checkbox-row"><input type="checkbox" id="pm-keyless" ${existing?.allowKeyless ? 'checked' : ''} /><span>Allow Keyless</span></label>
          ${isEdit ? `<select id="pm-status" class="select select-sm" style="width:120px;"><option value="active" ${existing.status === 'active' ? 'selected' : ''}>Active</option><option value="disabled" ${existing.status === 'disabled' ? 'selected' : ''}>Disabled</option></select>` : ''}
        </div>
        <div style="border-top:1px solid var(--border);padding-top:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <strong style="font-size:13.5px;">Checkpoint Free-Key System (<code>/getkey</code>)</strong>
            <label class="switch"><input type="checkbox" id="pm-cp-enabled" ${cp.enabled ? 'checked' : ''} /><span class="switch-track"></span></label>
          </div>
          <div class="form-grid">
            <div class="field"><label for="pm-cp-steps">Steps (1–5)</label><input id="pm-cp-steps" type="number" min="1" max="5" class="input" value="${esc(cp.steps ?? 2)}" /></div>
            <div class="field"><label for="pm-cp-wait">Wait Seconds / Step</label><input id="pm-cp-wait" type="number" min="3" max="120" class="input" value="${esc(cp.minSecondsPerStep ?? 5)}" /></div>
            <div class="field"><label for="pm-cp-hours">Issued Key Duration (hrs)</label><input id="pm-cp-hours" type="number" min="1" max="720" class="input" value="${esc(cp.keyDurationHours ?? 24)}" /></div>
            <div class="field"><label for="pm-cp-tier">Issued Key Tier</label><select id="pm-cp-tier" class="select"><option value="trial" ${cp.keyTier === 'trial' ? 'selected' : ''}>Trial</option><option value="standard" ${cp.keyTier === 'standard' ? 'selected' : ''}>Standard</option><option value="premium" ${cp.keyTier === 'premium' ? 'selected' : ''}>Premium</option></select></div>
          </div>
          <div class="field" style="margin-top:10px;"><label for="pm-cp-urls">Optional Partner Link URLs (one per line)</label><textarea id="pm-cp-urls" class="textarea" style="min-height:60px;" placeholder="https://work.ink/...">${esc((cp.externalUrls || []).join('\n'))}</textarea></div>
        </div>
      `,
      footHtml: `<button type="button" class="btn btn-secondary" id="pm-cancel">Cancel</button><button type="button" class="btn btn-primary" id="pm-save">${isEdit ? 'Save Project' : 'Create Project'}</button>`,
      onMount: () => {
        document.getElementById('pm-cancel').addEventListener('click', closeModal);
        document.getElementById('pm-save').addEventListener('click', async () => {
          const payload = {
            name: document.getElementById('pm-name').value.trim(),
            description: document.getElementById('pm-desc').value.trim(),
            scriptVersion: document.getElementById('pm-version').value.trim() || '1.0.0',
            hwidResetCooldownHours: Number(document.getElementById('pm-cooldown').value || 24),
            announcement: document.getElementById('pm-announce').value.trim(),
            requireHwid: document.getElementById('pm-hwid').checked,
            requireSignature: document.getElementById('pm-sig').checked,
            allowKeyless: document.getElementById('pm-keyless').checked,
            checkpoints: {
              enabled: document.getElementById('pm-cp-enabled').checked,
              steps: Number(document.getElementById('pm-cp-steps').value || 2),
              minSecondsPerStep: Number(document.getElementById('pm-cp-wait').value || 5),
              keyDurationHours: Number(document.getElementById('pm-cp-hours').value || 24),
              keyTier: document.getElementById('pm-cp-tier').value,
              externalUrls: document.getElementById('pm-cp-urls').value.split('\n').map((s) => s.trim()).filter(Boolean),
            },
          };
          if (isEdit) payload.status = document.getElementById('pm-status').value;
          try {
            await api(isEdit ? `/api/admin/projects/${existing.id}` : '/api/admin/projects', { method: isEdit ? 'PATCH' : 'POST', body: payload });
            closeModal(); toast(isEdit ? 'Project updated.' : 'Project created.', 'ok'); loadProjects();
          } catch (err) { toast(err.message, 'err'); }
        });
      },
    });
  }
  document.getElementById('new-project-btn').addEventListener('click', () => openProjectModal());

  // ---- LICENSE KEYS ----
  let keysSearchTimer = null;
  document.getElementById('keys-search').addEventListener('input', () => { clearTimeout(keysSearchTimer); keysSearchTimer = setTimeout(loadKeys, 220); });
  ['keys-filter-project', 'keys-filter-status', 'keys-filter-tier'].forEach((id) => document.getElementById(id).addEventListener('change', loadKeys));

  async function loadKeys() {
    const params = new URLSearchParams();
    const s = document.getElementById('keys-search').value.trim();
    if (s) params.set('search', s);
    ['project', 'status', 'tier'].forEach((k) => { const v = document.getElementById(`keys-filter-${k}`).value; if (v) params.set(k === 'project' ? 'projectId' : k, v); });
    const data = await api(`/api/admin/keys?${params.toString()}`);
    state.keys = data.keys || [];
    state.selectedKeyIds.clear();
    updateBulkBar();
    renderKeysTable();
  }
  function updateBulkBar() {
    const count = state.selectedKeyIds.size;
    document.getElementById('keys-selected-count').textContent = String(count);
    document.getElementById('keys-bulk-bar').classList.toggle('hidden', count === 0 || state.admin?.role === 'reseller');
    document.getElementById('keys-select-all').checked = count > 0 && count === state.keys.length;
  }
  function renderKeysTable() {
    const tbody = document.getElementById('keys-table-body');
    if (!state.keys.length) { tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;color:var(--text-muted);padding:34px;">No license keys match your filters.</td></tr>'; return; }
    tbody.innerHTML = state.keys.map((k) => {
      const devicesCount = (k.boundDevices || []).length;
      const tierCls = k.tier === 'lifetime' ? 'badge-lifetime' : k.tier === 'premium' ? 'badge-premium' : 'badge-standard';
      return `<tr>
        <td><input type="checkbox" class="key-row-check" data-id="${esc(k.id)}" ${state.selectedKeyIds.has(k.id) ? 'checked' : ''} /></td>
        <td><span class="key-cell">${esc(k.key)}<button type="button" class="btn-icon" title="Copy key" data-copy-key="${esc(k.key)}" style="width:22px;height:22px;"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg></button></span></td>
        <td><div style="font-size:12.5px;font-weight:500;white-space:nowrap;">${esc(k.projectName)}</div><div style="font-size:11.5px;color:var(--text-muted);white-space:nowrap;">${esc(k.label || '—')}</div></td>
        <td><span class="badge ${tierCls}">${esc(k.tier)}</span></td>
        <td><span class="badge badge-${esc(k.effectiveStatus)}">${esc(k.effectiveStatus)}</span></td>
        <td class="mono" style="font-size:12px;color:var(--text-secondary);white-space:nowrap;" title="${esc(k.hwid || 'Unbound')}">${devicesCount}/${k.maxDevices || 1}</td>
        <td class="mono" style="font-size:12px;">${k.executionCount || 0}</td>
        <td style="font-size:12px;color:var(--text-secondary);white-space:nowrap;">${k.expiresAt ? esc(fmtDate(k.expiresAt)) : 'Lifetime'}</td>
        <td><div class="actions-cell">
          <button type="button" class="btn-icon" title="Reset HWID" data-act="reset" data-id="${esc(k.id)}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12a9 9 0 109-9 9.75 9.75 0 00-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg></button>
          <button type="button" class="btn-icon" title="${k.status === 'paused' ? 'Resume' : 'Pause'}" data-act="toggle-pause" data-id="${esc(k.id)}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">${k.status === 'paused' ? '<polygon points="6 4 20 12 6 20 6 4"/>' : '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>'}</svg></button>
          ${state.admin?.role !== 'reseller' ? `<button type="button" class="btn-icon" title="+30 days" data-act="extend" data-id="${esc(k.id)}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg></button>` : ''}
          <button type="button" class="btn-icon danger" title="${k.status === 'banned' ? 'Unban' : 'Ban'}" data-act="toggle-ban" data-id="${esc(k.id)}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/></svg></button>
          ${state.admin?.role !== 'reseller' ? `<button type="button" class="btn-icon danger" title="Delete" data-act="delete" data-id="${esc(k.id)}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg></button>` : ''}
        </div></td>
      </tr>`;
    }).join('');
    tbody.querySelectorAll('.key-row-check').forEach((cb) => cb.addEventListener('change', () => { cb.checked ? state.selectedKeyIds.add(cb.dataset.id) : state.selectedKeyIds.delete(cb.dataset.id); updateBulkBar(); }));
    tbody.querySelectorAll('[data-copy-key]').forEach((btn) => btn.addEventListener('click', () => copyText(btn.dataset.copyKey, 'License key copied.')));
    tbody.querySelectorAll('[data-act]').forEach((btn) => btn.addEventListener('click', async () => {
      const k = state.keys.find((x) => x.id === btn.dataset.id);
      if (!k) return;
      try {
        const act = btn.dataset.act;
        if (act === 'reset') { await api(`/api/admin/keys/${k.id}`, { method: 'PATCH', body: { resetHwid: true } }); toast('HWID cleared.', 'ok'); }
        else if (act === 'toggle-pause') { await api(`/api/admin/keys/${k.id}`, { method: 'PATCH', body: { status: k.status === 'paused' ? 'active' : 'paused' } }); toast('Status updated.', 'info'); }
        else if (act === 'toggle-ban') { await api(`/api/admin/keys/${k.id}`, { method: 'PATCH', body: { status: k.status === 'banned' ? 'active' : 'banned' } }); toast('Status updated.', 'info'); }
        else if (act === 'extend') { await api(`/api/admin/keys/${k.id}`, { method: 'PATCH', body: { extendDays: 30 } }); toast('Extended +30d.', 'ok'); }
        else if (act === 'delete') { if (!confirm(`Delete ${k.key}?`)) return; await api(`/api/admin/keys/${k.id}`, { method: 'DELETE' }); toast('Deleted.', 'info'); }
        loadKeys();
      } catch (err) { toast(err.message, 'err'); }
    }));
  }
  document.getElementById('keys-select-all').addEventListener('change', (e) => { state.selectedKeyIds.clear(); if (e.target.checked) state.keys.forEach((k) => state.selectedKeyIds.add(k.id)); renderKeysTable(); updateBulkBar(); });
  document.querySelectorAll('[data-bulk]').forEach((btn) => btn.addEventListener('click', async () => {
    const ids = Array.from(state.selectedKeyIds);
    if (!ids.length) return;
    if (btn.dataset.bulk === 'delete' && !confirm(`Delete ${ids.length} key(s)?`)) return;
    await api('/api/admin/keys/bulk', { method: 'POST', body: { ids, action: btn.dataset.bulk } });
    toast('Bulk action applied.', 'ok'); loadKeys();
  }));
  document.getElementById('bulk-export-txt-btn').addEventListener('click', () => downloadFile('voltx-keys.txt', state.keys.filter((k) => state.selectedKeyIds.has(k.id)).map((k) => k.key).join('\n')));
  document.getElementById('export-keys-csv-btn').addEventListener('click', () => {
    const rows = [['Key', 'Project', 'Label', 'Tier', 'Status', 'HWID', 'Uses', 'ExpiresAt'].join(','), ...state.keys.map((k) => [k.key, k.projectName, k.label || '', k.tier, k.effectiveStatus, k.hwid || '', k.executionCount || 0, k.expiresAt || 'Lifetime'].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','))];
    downloadFile('voltx-keys.csv', rows.join('\n'), 'text/csv');
  });

  function openGenerateKeysModal() {
    if (!state.projects.length) { toast('No projects available.', 'info'); return; }
    openModal({
      title: 'Generate License Keys',
      bodyHtml: `<div class="form-grid">
        <div class="field"><label for="gk-project">Project</label><select id="gk-project" class="select">${state.projects.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></div>
        <div class="field"><label for="gk-tier">Tier</label><select id="gk-tier" class="select"><option value="standard">Standard</option><option value="premium">Premium</option><option value="lifetime">Lifetime</option><option value="trial">Trial</option></select></div>
        <div class="field"><label for="gk-qty">Quantity</label><input id="gk-qty" type="number" min="1" max="100" value="5" class="input" /></div>
        <div class="field"><label for="gk-duration">Duration</label><select id="gk-duration" class="select"><option value="1">1 Day</option><option value="7">7 Days</option><option value="30" selected>30 Days</option><option value="90">90 Days</option><option value="365">1 Year</option><option value="">Lifetime</option></select></div>
        <div class="field"><label for="gk-prefix">Prefix</label><input id="gk-prefix" class="input mono" value="VOLTX" maxlength="10" /></div>
        <div class="field"><label for="gk-devices">Max Devices</label><input id="gk-devices" type="number" min="1" max="20" value="1" class="input" /></div>
      </div><div class="field"><label for="gk-label">Label / Note</label><input id="gk-label" class="input" placeholder="Batch note or @buyer" /></div>`,
      footHtml: '<button type="button" class="btn btn-secondary" id="gk-cancel">Cancel</button><button type="button" class="btn btn-primary" id="gk-submit">Generate Keys</button>',
      onMount: () => {
        const t = document.getElementById('gk-tier'), d = document.getElementById('gk-duration');
        t.addEventListener('change', () => { if (t.value === 'lifetime') d.value = ''; else if (t.value === 'trial') d.value = '1'; });
        document.getElementById('gk-cancel').addEventListener('click', closeModal);
        document.getElementById('gk-submit').addEventListener('click', async () => {
          try {
            const data = await api('/api/admin/keys', { method: 'POST', body: { projectId: document.getElementById('gk-project').value, tier: t.value, quantity: Number(document.getElementById('gk-qty').value || 1), durationDays: d.value ? Number(d.value) : null, prefix: document.getElementById('gk-prefix').value.trim(), maxDevices: Number(document.getElementById('gk-devices').value || 1), label: document.getElementById('gk-label').value.trim() } });
            if (data.remainingCredits !== null && state.admin?.role === 'reseller') {
              state.admin.credits = data.remainingCredits;
              document.getElementById('reseller-credits-chip').textContent = `Credits: ${data.remainingCredits}`;
            }
            openModal({
              title: `Generated ${data.rawKeys.length} Key(s)`,
              bodyHtml: `<textarea class="lua-editor" style="min-height:180px;" readonly>${esc(data.rawKeys.join('\n'))}</textarea>`,
              footHtml: '<button type="button" class="btn btn-secondary" id="gk-dl">Download TXT</button><button type="button" class="btn btn-secondary" id="gk-cp">Copy All</button><button type="button" class="btn btn-primary" id="gk-ok">Done</button>',
              onMount: () => {
                document.getElementById('gk-cp').addEventListener('click', () => copyText(data.rawKeys.join('\n')));
                document.getElementById('gk-dl').addEventListener('click', () => downloadFile('voltx-keys.txt', data.rawKeys.join('\n')));
                document.getElementById('gk-ok').addEventListener('click', () => { closeModal(); state.activeView === 'keys' ? loadKeys() : switchView('keys'); });
              },
            });
          } catch (err) { toast(err.message, 'err'); }
        });
      },
    });
  }
  document.getElementById('open-gen-keys-btn').addEventListener('click', openGenerateKeysModal);

  // ---- LUA SCRIPTS VAULT (with protection toggles) ----
  async function loadScripts() {
    const data = await api('/api/admin/scripts');
    state.scripts = data.scripts || [];
    if (!state.activeScriptId && state.scripts.length) state.activeScriptId = state.scripts[0].id;
    renderScriptsList();
    renderScriptEditor();
  }
  function renderScriptsList() {
    const el = document.getElementById('scripts-list');
    el.innerHTML = !state.scripts.length ? '<div class="empty-state"><p>No scripts yet.</p></div>' : state.scripts.map((s) => `<div class="script-item ${s.id === state.activeScriptId ? 'active' : ''}" data-script-id="${esc(s.id)}"><div class="script-item-title"><span>${esc(s.name)}</span><span class="badge ${s.isLoaderEnabled ? 'badge-active' : 'badge-paused'}">${s.isLoaderEnabled ? 'live' : 'off'}</span></div><div class="script-item-meta">${esc(s.projectName)} · v${esc(s.version)} · ${s.executionCount} loads</div></div>`).join('');
    el.querySelectorAll('.script-item').forEach((item) => item.addEventListener('click', () => { state.activeScriptId = item.dataset.scriptId; renderScriptsList(); renderScriptEditor(); }));
  }
  function renderScriptEditor() {
    const s = state.scripts.find((x) => x.id === state.activeScriptId);
    const body = document.getElementById('editor-body');
    const actions = document.getElementById('editor-actions');
    if (!s) { actions.classList.add('hidden'); body.innerHTML = '<div class="empty-state"><h4>No script selected</h4><p>Create an encrypted Lua payload.</p></div>'; return; }
    actions.classList.remove('hidden');
    const prot = s.protection || {};
    document.getElementById('editor-heading').textContent = `${s.name} (v${s.version})`;
    document.getElementById('editor-sha').textContent = `SHA-256: ${s.sha256Hash.slice(0, 20)}… · ${s.sizeBytes} bytes`;
    body.innerHTML = `
      <div class="form-grid" style="margin-bottom:12px;">
        <div class="field"><label for="ed-name">Script Name</label><input id="ed-name" class="input input-sm" value="${esc(s.name)}" /></div>
        <div class="field"><label for="ed-version">Version</label><input id="ed-version" class="input input-sm mono" value="${esc(s.version)}" /></div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:14px;padding:10px 12px;margin-bottom:12px;background:var(--bg-code);border:1px solid var(--border);border-radius:var(--radius-sm);">
        <label class="checkbox-row"><input type="checkbox" id="ed-enabled" ${s.isLoaderEnabled ? 'checked' : ''} /><span>Loader Live</span></label>
        <label class="checkbox-row"><input type="checkbox" id="ed-watermark" ${prot.watermark !== false ? 'checked' : ''} /><span>Leak Watermark</span></label>
        <label class="checkbox-row"><input type="checkbox" id="ed-minify" ${prot.minify ? 'checked' : ''} /><span>Minify</span></label>
        <label class="checkbox-row"><input type="checkbox" id="ed-encode" ${prot.encodeStrings ? 'checked' : ''} /><span>Encode Strings</span></label>
        <label class="checkbox-row"><input type="checkbox" id="ed-antitamper" ${prot.antiTamper ? 'checked' : ''} /><span>Anti-HTTP-Spy Guard</span></label>
      </div>
      <textarea id="ed-code" class="lua-editor" spellcheck="false">${esc(s.code)}</textarea>
    `;
  }
  document.getElementById('save-script-btn').addEventListener('click', async () => {
    const s = state.scripts.find((x) => x.id === state.activeScriptId); if (!s) return;
    await api(`/api/admin/scripts/${s.id}`, {
      method: 'PATCH',
      body: {
        name: document.getElementById('ed-name').value.trim(),
        version: document.getElementById('ed-version').value.trim(),
        isLoaderEnabled: document.getElementById('ed-enabled').checked,
        protection: {
          watermark: document.getElementById('ed-watermark').checked,
          minify: document.getElementById('ed-minify').checked,
          encodeStrings: document.getElementById('ed-encode').checked,
          antiTamper: document.getElementById('ed-antitamper').checked,
        },
        code: document.getElementById('ed-code').value,
      },
    });
    toast('Script encrypted & saved.', 'ok'); loadScripts();
  });
  document.getElementById('rotate-loader-btn').addEventListener('click', async () => {
    const s = state.scripts.find((x) => x.id === state.activeScriptId);
    if (!s || !confirm('Rotate loader token?')) return;
    await api(`/api/admin/scripts/${s.id}`, { method: 'PATCH', body: { rotateToken: true } });
    toast('Token rotated.', 'ok'); loadScripts();
  });
  document.getElementById('delete-script-btn').addEventListener('click', async () => {
    const s = state.scripts.find((x) => x.id === state.activeScriptId);
    if (!s || !confirm(`Delete "${s.name}"?`)) return;
    await api(`/api/admin/scripts/${s.id}`, { method: 'DELETE' });
    state.activeScriptId = null; toast('Deleted.', 'info'); loadScripts();
  });
  document.getElementById('get-loader-btn').addEventListener('click', () => {
    const s = state.scripts.find((x) => x.id === state.activeScriptId); if (!s) return;
    const tabs = { oneliner: s.oneLiner, luau: s.luauLoader, sdk: s.standaloneSnippet };
    let current = 'oneliner';
    openModal({
      title: `Loader Snippet — ${s.name}`, large: true,
      bodyHtml: '<div class="code-tabs"><button type="button" class="code-tab active" data-ltab="oneliner">One-Liner</button><button type="button" class="code-tab" data-ltab="luau">Full Luau Loader</button><button type="button" class="code-tab" data-ltab="sdk">Standalone SDK</button></div><textarea id="loader-code-out" class="lua-editor" style="min-height:280px;" readonly></textarea>',
      footHtml: '<button type="button" class="btn btn-secondary" id="l-close">Close</button><button type="button" class="btn btn-primary" id="l-copy">Copy Snippet</button>',
      onMount: (b) => {
        const out = document.getElementById('loader-code-out'); out.value = tabs.oneliner;
        b.querySelectorAll('[data-ltab]').forEach((btn) => btn.addEventListener('click', () => { current = btn.dataset.ltab; b.querySelectorAll('[data-ltab]').forEach((x) => x.classList.toggle('active', x === btn)); out.value = tabs[current]; }));
        document.getElementById('l-copy').addEventListener('click', () => copyText(tabs[current]));
        document.getElementById('l-close').addEventListener('click', closeModal);
      },
    });
  });
  document.getElementById('new-script-btn').addEventListener('click', () => {
    openModal({
      title: 'Create Encrypted Lua Script',
      bodyHtml: `<div class="form-grid"><div class="field"><label for="ns-project">Project</label><select id="ns-project" class="select">${state.projects.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></div><div class="field"><label for="ns-version">Version</label><input id="ns-version" class="input mono" value="1.0.0" /></div></div><div class="field"><label for="ns-name">Name</label><input id="ns-name" class="input" required /></div><div class="field"><label for="ns-code">Lua Code</label><textarea id="ns-code" class="lua-editor" style="min-height:150px;">print("[Volt X] Protected payload loaded.")</textarea></div>`,
      footHtml: '<button type="button" class="btn btn-secondary" id="ns-c">Cancel</button><button type="button" class="btn btn-primary" id="ns-ok">Create</button>',
      onMount: () => {
        document.getElementById('ns-c').addEventListener('click', closeModal);
        document.getElementById('ns-ok').addEventListener('click', async () => {
          const r = await api('/api/admin/scripts', { method: 'POST', body: { projectId: document.getElementById('ns-project').value, version: document.getElementById('ns-version').value.trim(), name: document.getElementById('ns-name').value.trim(), code: document.getElementById('ns-code').value } });
          state.activeScriptId = r.script.id; closeModal(); toast('Script created.', 'ok'); loadScripts();
        });
      },
    });
  });

  // ---- REMOTE VARIABLES ----
  async function loadVariables() {
    document.getElementById('var-project').innerHTML = state.projects.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
    const data = await api('/api/admin/variables');
    state.variables = data.variables || [];
    const tbody = document.getElementById('vars-table-body');
    tbody.innerHTML = !state.variables.length
      ? '<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:32px;">No remote variables configured yet.</td></tr>'
      : state.variables.map((v) => `<tr><td>${esc(v.projectName)}</td><td class="mono">${esc(v.name)}</td><td class="mono" style="font-size:12px;color:var(--text-secondary);max-width:340px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(v.value)}</td><td><span class="badge ${v.isSecret ? 'badge-info' : 'badge-neutral'}">${v.isSecret ? 'Encrypted' : 'Plain'}</span></td><td style="text-align:right;"><button type="button" class="btn btn-danger btn-sm" data-del-var="${esc(v.id)}">Delete</button></td></tr>`).join('');
    tbody.querySelectorAll('[data-del-var]').forEach((b) => b.addEventListener('click', async () => { await api(`/api/admin/variables/${b.dataset.delVar}`, { method: 'DELETE' }); toast('Variable deleted.', 'info'); loadVariables(); }));
  }
  document.getElementById('var-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/admin/variables', { method: 'POST', body: { projectId: document.getElementById('var-project').value, name: document.getElementById('var-name').value.trim(), value: document.getElementById('var-value').value, isSecret: document.getElementById('var-secret').checked } });
      document.getElementById('var-name').value = ''; document.getElementById('var-value').value = '';
      toast('Remote variable saved.', 'ok'); loadVariables();
    } catch (err) { toast(err.message, 'err'); }
  });

  // ---- LIVE ACTIVE SESSIONS ----
  async function loadSessions() {
    const data = await api('/api/admin/sessions');
    state.sessions = data.sessions || [];
    document.getElementById('sessions-count-badge').textContent = `${state.sessions.length} active`;
    const tbody = document.getElementById('sessions-table-body');
    tbody.innerHTML = !state.sessions.length
      ? '<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:32px;">No live Lua sessions connected right now.</td></tr>'
      : state.sessions.map((s) => `<tr><td class="mono" style="font-size:12px;">${esc(s.id)}</td><td>${esc(s.projectName)}</td><td class="mono" style="font-size:12px;">${esc(s.keyPreview)}</td><td class="mono" style="font-size:12px;">${esc(s.hwid)}</td><td class="mono" style="font-size:12px;">${esc(s.ip)}</td><td style="font-size:12px;color:var(--text-muted);">${esc(fmtDateTime(s.lastHeartbeatAt))}</td><td style="text-align:right;"><button type="button" class="btn btn-danger btn-sm" data-kill="${esc(s.id)}">Kill</button></td></tr>`).join('');
    tbody.querySelectorAll('[data-kill]').forEach((b) => b.addEventListener('click', async () => { await api(`/api/admin/sessions/${b.dataset.kill}`, { method: 'DELETE' }); toast('Session killed.', 'warn'); loadSessions(); }));
  }

  // ---- ANTI-LEAK TRACER ----
  async function loadTraces() {
    const q = document.getElementById('traces-search').value.trim();
    const data = await api(`/api/admin/traces${q ? `?q=${encodeURIComponent(q)}` : ''}`);
    state.traces = data.traces || [];
    const tbody = document.getElementById('traces-table-body');
    tbody.innerHTML = !state.traces.length
      ? '<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:32px;">No watermark traces recorded yet. Execute a watermarked script to generate one.</td></tr>'
      : state.traces.map((t) => `<tr><td class="mono" style="color:var(--volt);font-size:12px;">${esc(t.traceId)}</td><td>${esc(t.projectName)}</td><td class="mono" style="font-size:12px;">${esc(t.keyPreview)}</td><td class="mono" style="font-size:12px;">${esc(t.hwid || '—')}</td><td class="mono" style="font-size:12px;">${esc(t.ip || '—')}</td><td style="font-size:12px;color:var(--text-muted);">${esc(fmtDateTime(t.createdAt))}</td></tr>`).join('');
  }
  document.getElementById('traces-search-btn').addEventListener('click', loadTraces);
  document.getElementById('traces-search').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadTraces(); });

  // ---- STOREFRONT ORDERS ----
  async function loadOrders() {
    const data = await api('/api/admin/orders');
    state.orders = data.orders || [];
    const url = `${window.location.origin}/api/v1/webhooks/store/${data.webhookSecret}`;
    document.getElementById('store-webhook-url').textContent = url;
    const tbody = document.getElementById('orders-table-body');
    tbody.innerHTML = !state.orders.length
      ? '<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:32px;">No storefront webhook orders yet.</td></tr>'
      : state.orders.map((o) => `<tr><td style="font-size:12px;color:var(--text-muted);">${esc(fmtDateTime(o.createdAt))}</td><td><span class="badge badge-neutral">${esc(o.provider)}</span></td><td>${esc(o.buyer)}</td><td>${esc(o.projectName)}</td><td><span class="badge badge-premium">${esc(o.tier)}</span></td><td class="mono">${o.quantity}</td><td class="mono" style="font-size:11.5px;">${esc((o.keys || []).join(', '))}</td></tr>`).join('');
  }
  document.getElementById('copy-store-webhook-btn').addEventListener('click', () => copyText(document.getElementById('store-webhook-url').textContent));
  document.getElementById('rotate-store-webhook-btn').addEventListener('click', async () => {
    if (!confirm('Rotate storefront webhook secret?')) return;
    await api('/api/admin/orders/rotate-secret', { method: 'POST' });
    toast('Webhook secret rotated.', 'ok'); loadOrders();
  });

  // ---- TEAM & RESELLERS ----
  async function loadTeam() {
    const data = await api('/api/admin/team');
    state.team = data.team || [];
    const tbody = document.getElementById('team-table-body');
    tbody.innerHTML = state.team.map((m) => `<tr>
      <td><strong>${esc(m.name)}</strong></td>
      <td class="mono" style="font-size:12px;">${esc(m.email)}</td>
      <td><span class="badge ${m.role === 'owner' ? 'badge-premium' : m.role === 'admin' ? 'badge-info' : 'badge-neutral'}">${esc(m.role)}</span></td>
      <td class="mono">${m.role === 'reseller' ? m.credits : '∞'}</td>
      <td><span class="badge ${m.totpEnabled ? 'badge-active' : 'badge-neutral'}">${m.totpEnabled ? 'On' : 'Off'}</span></td>
      <td style="font-size:12px;color:var(--text-muted);">${esc(fmtDateTime(m.lastLoginAt))}</td>
      <td style="text-align:right;">${m.role !== 'owner' ? `${m.role === 'reseller' ? `<button type="button" class="btn btn-secondary btn-sm" data-add-credits="${esc(m.id)}">+50 Credits</button> ` : ''}<button type="button" class="btn btn-danger btn-sm" data-del-member="${esc(m.id)}">Remove</button>` : '<span class="hint">Owner</span>'}</td>
    </tr>`).join('');
    tbody.querySelectorAll('[data-add-credits]').forEach((b) => b.addEventListener('click', async () => { await api(`/api/admin/team/${b.dataset.addCredits}`, { method: 'PATCH', body: { addCredits: 50 } }); toast('Added 50 credits.', 'ok'); loadTeam(); }));
    tbody.querySelectorAll('[data-del-member]').forEach((b) => b.addEventListener('click', async () => { if (!confirm('Remove team member?')) return; await api(`/api/admin/team/${b.dataset.delMember}`, { method: 'DELETE' }); toast('Member removed.', 'info'); loadTeam(); }));
  }
  document.getElementById('new-member-btn').addEventListener('click', () => {
    openModal({
      title: 'Add Sub-Admin or Reseller',
      bodyHtml: `<div class="form-grid"><div class="field"><label for="tm-name">Name</label><input id="tm-name" class="input" required /></div><div class="field"><label for="tm-role">Role</label><select id="tm-role" class="select"><option value="reseller">Reseller (credit-limited)</option><option value="admin">Admin (full ops)</option></select></div></div>
        <div class="field"><label for="tm-email">Email</label><input id="tm-email" type="email" class="input" required /></div>
        <div class="form-grid"><div class="field"><label for="tm-pw">Password (min 8)</label><input id="tm-pw" type="password" class="input" minlength="8" required /></div><div class="field"><label for="tm-credits">Initial Credits (reseller)</label><input id="tm-credits" type="number" min="0" value="50" class="input" /></div></div>
        <div class="field"><label>Allowed Projects (for reseller)</label><div style="display:flex;flex-wrap:wrap;gap:10px;">${state.projects.map((p) => `<label class="checkbox-row"><input type="checkbox" class="tm-proj" value="${esc(p.id)}" checked /><span>${esc(p.name)}</span></label>`).join('')}</div></div>`,
      footHtml: '<button type="button" class="btn btn-secondary" id="tm-c">Cancel</button><button type="button" class="btn btn-primary" id="tm-ok">Create Account</button>',
      onMount: () => {
        document.getElementById('tm-c').addEventListener('click', closeModal);
        document.getElementById('tm-ok').addEventListener('click', async () => {
          try {
            const allowedProjectIds = Array.from(document.querySelectorAll('.tm-proj:checked')).map((el) => el.value);
            await api('/api/admin/team', { method: 'POST', body: { name: document.getElementById('tm-name').value.trim(), email: document.getElementById('tm-email').value.trim(), password: document.getElementById('tm-pw').value, role: document.getElementById('tm-role').value, credits: Number(document.getElementById('tm-credits').value || 0), allowedProjectIds } });
            closeModal(); toast('Team member added.', 'ok'); loadTeam();
          } catch (err) { toast(err.message, 'err'); }
        });
      },
    });
  });

  // ---- SIMULATOR ----
  function renderSimulatorSelect() {
    document.getElementById('sim-project').innerHTML = state.projects.length ? state.projects.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} (${esc(p.appId)})</option>`).join('') : '<option value="">No projects</option>';
  }
  async function runSimVerify({ badSig = false } = {}) {
    const projectId = document.getElementById('sim-project').value;
    const project = state.projects.find((p) => p.id === projectId);
    if (!project) return toast('Create a project first.', 'err');
    const key = document.getElementById('sim-key').value.trim();
    const hwid = document.getElementById('sim-hwid').value.trim();
    const useHmac = document.getElementById('sim-use-hmac').checked || badSig;
    const started = performance.now();
    try {
      const payload = { appId: project.appId, key, hwid };
      if (useHmac) {
        const ch = await fetch('/api/v1/challenge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ appId: project.appId }) }).then((r) => r.json());
        payload.nonce = ch.nonce; payload.timestamp = ch.serverTime;
        const signed = await api('/api/admin/simulator/sign', { method: 'POST', body: { projectId, key, hwid, nonce: ch.nonce, timestamp: ch.serverTime } });
        payload.signature = badSig ? 'deadbeef' + signed.signature.slice(8) : signed.signature;
      }
      const res = await fetch('/api/v1/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const data = await res.json();
      if (data.sessionToken) state.lastSimSessionToken = data.sessionToken;
      document.getElementById('sim-status-meta').textContent = `HTTP ${res.status} · ${Math.round(performance.now() - started)}ms`;
      document.getElementById('sim-output').textContent = JSON.stringify({ request: payload, response: data }, null, 2);
    } catch (err) { document.getElementById('sim-output').textContent = err.message; }
  }
  document.getElementById('sim-verify-btn').addEventListener('click', () => runSimVerify());
  document.getElementById('sim-tamper-btn').addEventListener('click', () => runSimVerify({ badSig: true }));
  document.getElementById('sim-heartbeat-btn').addEventListener('click', async () => {
    const res = await fetch('/api/v1/heartbeat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionToken: state.lastSimSessionToken, hwid: document.getElementById('sim-hwid').value.trim() }) });
    document.getElementById('sim-status-meta').textContent = `HTTP ${res.status}`;
    document.getElementById('sim-output').textContent = JSON.stringify(await res.json(), null, 2);
  });

  // ---- BLACKLIST ----
  async function loadBlacklist() {
    const data = await api('/api/admin/blacklist');
    state.blacklist = data.blacklist || [];
    const tbody = document.getElementById('blacklist-table-body');
    tbody.innerHTML = !state.blacklist.length ? '<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:32px;">No active blacklist rules.</td></tr>' : state.blacklist.map((b) => `<tr><td><span class="badge badge-error">${esc(b.type)}</span></td><td class="mono">${esc(b.value)}</td><td style="color:var(--text-secondary);">${esc(b.reason || '—')}</td><td>${esc(b.createdBy || 'Admin')}</td><td style="font-size:12px;color:var(--text-muted);">${esc(fmtDateTime(b.createdAt))}</td><td style="text-align:right;"><button type="button" class="btn btn-secondary btn-sm" data-unblock="${esc(b.id)}">Remove</button></td></tr>`).join('');
    tbody.querySelectorAll('[data-unblock]').forEach((b) => b.addEventListener('click', async () => { await api(`/api/admin/blacklist/${b.dataset.unblock}`, { method: 'DELETE' }); toast('Removed.', 'info'); loadBlacklist(); }));
  }
  document.getElementById('blacklist-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await api('/api/admin/blacklist', { method: 'POST', body: { type: document.getElementById('blk-type').value, value: document.getElementById('blk-value').value.trim(), reason: document.getElementById('blk-reason').value.trim() } });
    document.getElementById('blk-value').value = ''; document.getElementById('blk-reason').value = ''; toast('Blocked.', 'ok'); loadBlacklist();
  });

  // ---- AUDIT LOGS ----
  let logsTimer = null;
  document.getElementById('logs-search').addEventListener('input', () => { clearTimeout(logsTimer); logsTimer = setTimeout(loadLogs, 220); });
  document.getElementById('logs-filter-type').addEventListener('change', loadLogs);
  async function loadLogs() {
    const params = new URLSearchParams({ limit: '200' });
    const s = document.getElementById('logs-search').value.trim(), t = document.getElementById('logs-filter-type').value;
    if (s) params.set('search', s); if (t) params.set('type', t);
    const data = await api(`/api/admin/logs?${params.toString()}`);
    state.logs = data.logs || [];
    renderLogsTable();
  }
  function renderLogsTable() {
    const tbody = document.getElementById('logs-table-body');
    tbody.innerHTML = !state.logs.length ? '<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:32px;">No logs found.</td></tr>' : state.logs.slice(0, 200).map((l) => `<tr><td class="mono" style="font-size:12px;color:var(--text-muted);white-space:nowrap;">${esc(fmtDateTime(l.createdAt))}</td><td class="mono" style="font-size:12px;">${esc(l.type)}</td><td><span class="badge badge-${esc(l.status)}">${esc(l.status)}</span></td><td>${esc(l.projectName || 'System')}</td><td class="mono" style="font-size:12px;">${esc(l.keyPreview || '—')}</td><td class="mono" style="font-size:11.5px;color:var(--text-secondary);">${esc(l.hwid || '—')}<br/>${esc(l.ip || '')}</td><td style="color:var(--text-secondary);">${esc(l.message)}</td></tr>`).join('');
  }
  document.getElementById('export-logs-btn').addEventListener('click', () => downloadFile('voltx-logs.json', JSON.stringify(state.logs, null, 2), 'application/json'));
  document.getElementById('clear-logs-btn').addEventListener('click', async () => { if (!confirm('Clear all logs?')) return; await api('/api/admin/logs', { method: 'DELETE' }); toast('Logs cleared.', 'info'); loadLogs(); });

  // ---- SETTINGS, 2FA & BACKUP ----
  function render2FAPanel() {
    const enabled = Boolean(state.admin?.totpEnabled);
    document.getElementById('twofa-badge').className = `badge ${enabled ? 'badge-active' : 'badge-neutral'}`;
    document.getElementById('twofa-badge').textContent = enabled ? 'Enabled' : 'Off';
    const body = document.getElementById('twofa-panel-body');
    if (enabled) {
      body.innerHTML = `<p class="hint" style="margin:0 0 12px;">Your console account is protected with TOTP 2FA.</p><div class="field" style="margin-bottom:10px;"><label for="disable-2fa-pw">Confirm Password to Disable</label><input id="disable-2fa-pw" type="password" class="input input-sm" /></div><button type="button" class="btn btn-danger btn-sm" id="disable-2fa-btn">Disable 2FA</button>`;
      document.getElementById('disable-2fa-btn').addEventListener('click', async () => {
        try {
          const r = await api('/api/auth/2fa/disable', { method: 'POST', body: { password: document.getElementById('disable-2fa-pw').value } });
          state.admin = r.admin; render2FAPanel(); toast('2FA disabled.', 'warn');
        } catch (err) { toast(err.message, 'err'); }
      });
    } else {
      body.innerHTML = '<p class="hint" style="margin:0 0 12px;">Protect sign-ins with Google Authenticator, Authy, or 1Password plus 8 recovery codes.</p><button type="button" class="btn btn-primary btn-sm" id="start-2fa-btn">Enable TOTP 2FA</button>';
      document.getElementById('start-2fa-btn').addEventListener('click', async () => {
        const s = await api('/api/auth/2fa/setup', { method: 'POST' });
        openModal({
          title: 'Set Up Two-Factor Auth (TOTP)',
          bodyHtml: `<p class="hint" style="margin:0;">Add this secret key manually in your authenticator app (SHA1, 6 digits, 30s):</p><div class="cred-box"><code>${esc(s.secret)}</code><button type="button" class="btn btn-ghost btn-sm" id="copy-totp-sec">Copy</button></div><div class="field"><label for="verify-totp-code">Enter 6-Digit Code</label><input id="verify-totp-code" class="input mono" placeholder="123456" maxlength="6" /></div>`,
          footHtml: '<button type="button" class="btn btn-secondary" id="c-2fa">Cancel</button><button type="button" class="btn btn-primary" id="ok-2fa">Verify &amp; Enable</button>',
          onMount: () => {
            document.getElementById('copy-totp-sec').addEventListener('click', () => copyText(s.secret, 'Secret copied!'));
            document.getElementById('c-2fa').addEventListener('click', closeModal);
            document.getElementById('ok-2fa').addEventListener('click', async () => {
              try {
                const res = await api('/api/auth/2fa/enable', { method: 'POST', body: { code: document.getElementById('verify-totp-code').value.trim() } });
                state.admin = res.admin; render2FAPanel();
                openModal({
                  title: 'Save Your Recovery Codes',
                  bodyHtml: `<div class="alert alert-warn" style="margin:0;">Store these one-time recovery codes safely. Each can bypass 2FA once if you lose your authenticator.</div><textarea class="lua-editor" style="min-height:140px;" readonly>${esc(res.recoveryCodes.join('\n'))}</textarea>`,
                  footHtml: '<button type="button" class="btn btn-secondary" id="rc-cp">Copy</button><button type="button" class="btn btn-primary" id="rc-done">Done</button>',
                  onMount: () => {
                    document.getElementById('rc-cp').addEventListener('click', () => copyText(res.recoveryCodes.join('\n')));
                    document.getElementById('rc-done').addEventListener('click', closeModal);
                  },
                });
              } catch (err) { toast(err.message, 'err'); }
            });
          },
        });
      });
    }
  }

  async function loadSettings() {
    const data = await api('/api/admin/settings');
    const s = data.settings; state.settings = s;
    document.getElementById('storage-mode-badge').textContent = `storage: ${data.storageMode || 'json'}`;
    document.getElementById('set-site-name').value = s.siteName || 'Volt X';
    document.getElementById('set-prefix').value = s.defaultKeyPrefix || 'VOLTX';
    document.getElementById('set-announcement').value = s.globalAnnouncement || '';
    document.getElementById('set-maintenance').checked = Boolean(s.maintenanceMode);
    document.getElementById('set-auto-ban').checked = Boolean(s.autoBlacklistOnTamper);
    document.getElementById('set-maintenance-msg').value = s.maintenanceMessage || '';
    document.getElementById('set-webhook').value = s.webhookUrl || '';
    ['authFail', 'hwidMismatch', 'tamperAlert', 'blacklistHit', 'keyCreated', 'storeOrder'].forEach((k) => {
      document.getElementById(`wh-${k}`).checked = Boolean(s.webhookEvents?.[k]);
    });
    render2FAPanel();
  }

  document.getElementById('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/admin/settings', {
        method: 'PATCH',
        body: {
          siteName: document.getElementById('set-site-name').value.trim(),
          defaultKeyPrefix: document.getElementById('set-prefix').value.trim(),
          globalAnnouncement: document.getElementById('set-announcement').value.trim(),
          maintenanceMode: document.getElementById('set-maintenance').checked,
          autoBlacklistOnTamper: document.getElementById('set-auto-ban').checked,
          maintenanceMessage: document.getElementById('set-maintenance-msg').value.trim(),
          webhookUrl: document.getElementById('set-webhook').value.trim(),
          webhookEvents: {
            authFail: document.getElementById('wh-authFail').checked,
            hwidMismatch: document.getElementById('wh-hwidMismatch').checked,
            tamperAlert: document.getElementById('wh-tamperAlert').checked,
            blacklistHit: document.getElementById('wh-blacklistHit').checked,
            keyCreated: document.getElementById('wh-keyCreated').checked,
            storeOrder: document.getElementById('wh-storeOrder').checked,
          },
        },
      });
      toast('Settings saved.', 'ok');
    } catch (err) { toast(err.message, 'err'); }
  });
  document.getElementById('test-webhook-btn').addEventListener('click', async () => { try { const r = await api('/api/admin/settings/test-webhook', { method: 'POST' }); toast(r.message, 'ok'); } catch (err) { toast(err.message, 'err'); } });
  document.getElementById('export-backup-btn').addEventListener('click', async () => {
    try {
      const passphrase = document.getElementById('backup-passphrase').value;
      const r = await api('/api/admin/backup/export', { method: 'POST', body: { passphrase } });
      downloadFile(`voltx-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(r.backup, null, 2), 'application/json');
      toast(r.encrypted ? 'Encrypted backup downloaded.' : 'Backup downloaded.', 'ok');
    } catch (err) { toast(err.message, 'err'); }
  });
  document.getElementById('restore-backup-file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0]; if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const passphrase = document.getElementById('backup-passphrase').value;
      await api('/api/admin/backup/restore', { method: 'POST', body: { backup: parsed, passphrase } });
      toast('Backup restored! Reloading overview...', 'ok'); loadActiveView();
    } catch (err) { toast(err.message || 'Restore failed.', 'err'); }
    e.target.value = '';
  });
  document.getElementById('password-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/auth/change-password', { method: 'POST', body: { currentPassword: document.getElementById('pw-current').value, newPassword: document.getElementById('pw-new').value } });
      document.getElementById('pw-current').value = ''; document.getElementById('pw-new').value = ''; toast('Password updated.', 'ok');
    } catch (err) { toast(err.message, 'err'); }
  });

  // ---- Boot ----
  (async function init() {
    try {
      const status = await fetch('/api/auth/status', { credentials: 'same-origin' }).then((r) => r.json());
      if (status.authenticated && status.admin) showConsole(status.admin);
      else showAuthScreen(Boolean(status.setupRequired));
    } catch { showAuthScreen(false); }
  })();
})();
