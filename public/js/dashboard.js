(function () {
  'use strict';

  const state = {
    admin: null,
    activeView: 'overview',
    projects: [],
    keys: [],
    scripts: [],
    blacklist: [],
    logs: [],
    settings: null,
    selectedKeyIds: new Set(),
    activeScriptId: null,
    revealedSecrets: new Set(),
    lastSimSessionToken: '',
    setupMode: false,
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
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function fmtDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function toast(message, kind = 'info') {
    const container = document.getElementById('toast-container');
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      setTimeout(() => el.remove(), 220);
    }, 3000);
  }

  async function copyText(text, label = 'Copied to clipboard') {
    try {
      await navigator.clipboard.writeText(text);
      toast(label, 'ok');
    } catch {
      toast('Clipboard unavailable — please copy manually.', 'err');
    }
  }

  function downloadFile(filename, content, mime = 'text/plain') {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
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
    try {
      data = await res.json();
    } catch {
      data = {};
    }
    if (res.status === 401 && !url.startsWith('/api/auth/')) {
      showAuthScreen(false);
      throw new Error(data.message || 'Session expired.');
    }
    if (!res.ok) {
      throw new Error(data.message || `Request failed (HTTP ${res.status})`);
    }
    return data;
  }

  // ---- Modal Helper ----
  const modalBackdrop = document.getElementById('modal-backdrop');
  const modalBox = document.getElementById('modal-box');
  const modalTitle = document.getElementById('modal-title');
  const modalBody = document.getElementById('modal-body');
  const modalFoot = document.getElementById('modal-foot');

  function openModal({ title, bodyHtml, footHtml = '', large = false, onMount = null }) {
    modalTitle.textContent = title;
    modalBody.innerHTML = bodyHtml;
    modalFoot.innerHTML = footHtml;
    modalBox.classList.toggle('modal-lg', Boolean(large));
    modalBackdrop.classList.remove('hidden');
    if (onMount) onMount(modalBody, modalFoot);
  }

  function closeModal() {
    modalBackdrop.classList.add('hidden');
    modalBody.innerHTML = '';
    modalFoot.innerHTML = '';
  }

  document.getElementById('modal-close-btn').addEventListener('click', closeModal);
  modalBackdrop.addEventListener('click', (e) => {
    if (e.target === modalBackdrop) closeModal();
  });

  // ---- Auth Screen ----
  const authScreen = document.getElementById('auth-screen');
  const consoleShell = document.getElementById('console-shell');
  const authAlert = document.getElementById('auth-alert');

  function showAuthScreen(setupRequired) {
    state.setupMode = Boolean(setupRequired);
    authScreen.classList.remove('hidden');
    consoleShell.classList.add('hidden');
    authAlert.classList.add('hidden');

    document.getElementById('auth-title').textContent = setupRequired
      ? 'Create Owner Account'
      : 'Sign in to console';
    document.getElementById('auth-lead').textContent = setupRequired
      ? 'First-time setup is unlocked until the Owner account is created.'
      : 'Authenticate to manage license keys, scripts, and Lua client telemetry.';
    document.getElementById('auth-name-field').classList.toggle('hidden', !setupRequired);
    document.getElementById('auth-seed-field').classList.toggle('hidden', !setupRequired);
    document.getElementById('auth-submit-btn').textContent = setupRequired ? 'Complete Setup' : 'Sign In';
    document.getElementById('auth-password').setAttribute('autocomplete', setupRequired ? 'new-password' : 'current-password');
  }

  function showConsole(admin) {
    state.admin = admin;
    authScreen.classList.add('hidden');
    consoleShell.classList.remove('hidden');
    document.getElementById('admin-name').textContent = admin.name || 'Owner';
    document.getElementById('admin-email').textContent = admin.email || '';
    switchView(state.activeView || 'overview');
  }

  document.getElementById('auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('auth-submit-btn');
    const email = document.getElementById('auth-email').value.trim();
    const password = document.getElementById('auth-password').value;
    authAlert.classList.add('hidden');
    btn.disabled = true;

    try {
      const endpoint = state.setupMode ? '/api/auth/setup' : '/api/auth/login';
      const body = state.setupMode
        ? {
            name: document.getElementById('auth-name').value.trim() || 'Owner',
            email,
            password,
            seedSample: document.getElementById('auth-seed').checked,
          }
        : { email, password };
      const data = await api(endpoint, { method: 'POST', body });
      showConsole(data.admin);
      toast(state.setupMode ? 'Volt X workspace initialized!' : 'Signed in.', 'ok');
    } catch (err) {
      authAlert.textContent = err.message;
      authAlert.classList.remove('hidden');
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('logout-btn').addEventListener('click', async () => {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    showAuthScreen(false);
    toast('Signed out.', 'info');
  });

  // ---- Navigation ----
  const VIEW_TITLES = {
    overview: 'Overview',
    projects: 'Projects',
    keys: 'License Keys',
    scripts: 'Lua Scripts Vault',
    simulator: 'API Simulator',
    blacklist: 'Blacklist',
    logs: 'Audit Logs',
    settings: 'Settings',
  };

  function switchView(viewName) {
    state.activeView = viewName;
    document.getElementById('topbar-title').textContent = VIEW_TITLES[viewName] || 'Console';
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });
    document.querySelectorAll('.view-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `view-${viewName}`);
    });
    document.getElementById('sidebar').classList.remove('open');
    loadActiveView();
  }

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  document.querySelectorAll('[data-goto]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.goto));
  });
  document.getElementById('open-sidebar-btn').addEventListener('click', () => {
    document.getElementById('sidebar').classList.add('open');
  });
  document.getElementById('close-sidebar-btn').addEventListener('click', () => {
    document.getElementById('sidebar').classList.remove('open');
  });
  document.getElementById('global-refresh-btn').addEventListener('click', () => loadActiveView(true));
  document.getElementById('quick-gen-key-btn').addEventListener('click', async () => {
    await ensureProjects();
    openGenerateKeysModal();
  });

  async function ensureProjects() {
    if (state.projects.length === 0) {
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
        case 'simulator': await loadProjects(); renderSimulatorSelect(); break;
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
    if (!timeline || timeline.length === 0) {
      wrap.innerHTML = '<div class="empty-state"><p>No authentication traffic recorded yet.</p></div>';
      return;
    }
    const width = 640;
    const height = 210;
    const padL = 32;
    const padR = 12;
    const padT = 14;
    const padB = 28;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;
    const maxVal = Math.max(4, ...timeline.map((d) => d.allowed + d.blocked));
    const slotW = plotW / timeline.length;
    const barW = Math.max(10, slotW * 0.56);

    const gridLines = [0, 0.25, 0.5, 0.75, 1].map((frac) => {
      const y = padT + plotH * (1 - frac);
      const val = Math.round(maxVal * frac);
      return `<line x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" stroke="#232730" stroke-width="1"/>
              <text x="${padL - 8}" y="${y + 4}" text-anchor="end" fill="#687082" font-size="10" font-family="JetBrains Mono, monospace">${val}</text>`;
    }).join('');

    const bars = timeline.map((d, idx) => {
      const cx = padL + idx * slotW + (slotW - barW) / 2;
      const okH = (d.allowed / maxVal) * plotH;
      const errH = (d.blocked / maxVal) * plotH;
      const okY = padT + plotH - okH;
      const errY = okY - errH;
      const showLabel = idx % 2 === 0 || idx === timeline.length - 1;
      return `
        <g>
          <title>${esc(d.label)}: ${d.allowed} verified, ${d.blocked} blocked</title>
          ${okH > 0 ? `<rect x="${cx}" y="${okY}" width="${barW}" height="${okH}" rx="2" fill="#22c55e" opacity="0.88"/>` : ''}
          ${errH > 0 ? `<rect x="${cx}" y="${errY}" width="${barW}" height="${errH}" rx="2" fill="#ef4444" opacity="0.9"/>` : ''}
          ${showLabel ? `<text x="${cx + barW / 2}" y="${height - 8}" text-anchor="middle" fill="#687082" font-size="10" font-family="JetBrains Mono, monospace">${esc(d.label.replace(/\s+/g, ' '))}</text>` : ''}
        </g>
      `;
    }).join('');

    wrap.innerHTML = `<svg viewBox="0 0 ${width} ${height}" class="chart-svg" role="img" aria-label="14-day authentication bar chart">${gridLines}${bars}</svg>`;
  }

  async function loadOverview() {
    const data = await api('/api/admin/overview');
    const m = data.metrics;
    document.getElementById('maintenance-badge').classList.toggle('hidden', !data.maintenanceMode);
    document.getElementById('overview-empty-banner').classList.toggle('hidden', m.totalProjects > 0);

    document.getElementById('kpi-grid').innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label">Active License Keys</div>
        <div class="kpi-value">${m.activeKeys}</div>
        <div class="kpi-sub">${m.totalKeys} total · ${m.pausedKeys} paused · ${m.bannedKeys} banned</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Total Executions</div>
        <div class="kpi-value">${m.totalExecutions.toLocaleString()}</div>
        <div class="kpi-sub">${m.auths24h} verified in last 24h</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Blocked Attempts (24h)</div>
        <div class="kpi-value" style="color:${m.blocked24h > 0 ? '#fca5a5' : 'inherit'};">${m.blocked24h}</div>
        <div class="kpi-sub">${m.blacklistCount} active blacklist rule${m.blacklistCount === 1 ? '' : 's'}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Protected Projects</div>
        <div class="kpi-value">${m.activeProjects}</div>
        <div class="kpi-sub">${m.totalScripts} encrypted script${m.totalScripts === 1 ? '' : 's'}</div>
      </div>
    `;

    renderChart(data.timeline);

    const tierTotal = Math.max(1, m.totalKeys);
    const tierEntries = [
      { key: 'lifetime', label: 'Lifetime' },
      { key: 'premium', label: 'Premium' },
      { key: 'standard', label: 'Standard' },
      { key: 'trial', label: 'Trial' },
    ];
    document.getElementById('overview-tiers').innerHTML = `
      <div class="tier-bar-list">
        ${tierEntries.map((t) => {
          const count = data.tiers[t.key] || 0;
          const pct = Math.round((count / tierTotal) * 100);
          return `
            <div>
              <div class="tier-bar-meta">
                <span>${t.label}</span>
                <span class="mono" style="color:var(--text-secondary);">${count} (${pct}%)</span>
              </div>
              <div class="tier-bar-track">
                <div class="tier-bar-fill ${t.key}" style="width:${pct}%;"></div>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;

    const logsBody = document.getElementById('overview-logs-body');
    if (!data.recentLogs || data.recentLogs.length === 0) {
      logsBody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:26px;">No events logged yet.</td></tr>';
    } else {
      logsBody.innerHTML = data.recentLogs.map((l) => `
        <tr>
          <td class="mono" style="font-size:12px;color:var(--text-muted);white-space:nowrap;">${esc(fmtDateTime(l.createdAt))}</td>
          <td><span class="badge badge-${esc(l.status)}">${esc(l.type.replace(/_/g, ' '))}</span></td>
          <td>${esc(l.projectName)}</td>
          <td class="mono" style="font-size:12px;">${esc(l.keyPreview || '—')}</td>
          <td style="color:var(--text-secondary);">${esc(l.message)}</td>
        </tr>
      `).join('');
    }
  }

  document.getElementById('seed-sample-btn').addEventListener('click', async () => {
    try {
      const res = await api('/api/admin/seed-sample', { method: 'POST' });
      toast(res.message || 'Sample data loaded.', 'ok');
      loadOverview();
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  // ---- PROJECTS ----
  async function loadProjects() {
    const data = await api('/api/admin/projects');
    state.projects = data.projects || [];
    populateProjectFilters();
    renderProjectsGrid();
  }

  function populateProjectFilters() {
    const filter = document.getElementById('keys-filter-project');
    const prev = filter.value;
    filter.innerHTML = '<option value="">All Projects</option>' +
      state.projects.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
    if (prev) filter.value = prev;
  }

  function renderProjectsGrid() {
    const grid = document.getElementById('projects-grid');
    if (state.projects.length === 0) {
      grid.innerHTML = `
        <div class="panel" style="grid-column:1/-1;">
          <div class="empty-state">
            <h4>No projects yet</h4>
            <p>Create your first Volt X project to receive an isolated App ID and HMAC-SHA256 secret.</p>
            <button type="button" class="btn btn-primary btn-sm" id="empty-new-proj-btn">+ Create Project</button>
          </div>
        </div>
      `;
      document.getElementById('empty-new-proj-btn')?.addEventListener('click', () => openProjectModal());
      return;
    }

    grid.innerHTML = state.projects.map((p) => {
      const revealed = state.revealedSecrets.has(p.id);
      const maskedSecret = '•'.repeat(28) + p.appSecret.slice(-6);
      return `
        <article class="project-card">
          <div class="project-card-head">
            <div>
              <h4>${esc(p.name)}</h4>
              <div class="hint">${esc(p.description || 'Isolated Lua authentication project.')}</div>
            </div>
            <span class="badge ${p.status === 'active' ? 'badge-active' : 'badge-paused'}">${esc(p.status)}</span>
          </div>

          <div style="display:flex;flex-direction:column;gap:8px;">
            <div class="hint">App ID</div>
            <div class="cred-box">
              <code>${esc(p.appId)}</code>
              <button type="button" class="btn btn-ghost btn-sm" data-copy="${esc(p.appId)}">Copy</button>
            </div>
            <div class="hint">HMAC-SHA256 App Secret</div>
            <div class="cred-box">
              <code>${esc(revealed ? p.appSecret : maskedSecret)}</code>
              <div style="display:flex;gap:4px;">
                <button type="button" class="btn btn-ghost btn-sm" data-toggle-secret="${esc(p.id)}">${revealed ? 'Hide' : 'Show'}</button>
                <button type="button" class="btn btn-ghost btn-sm" data-copy="${esc(p.appSecret)}">Copy</button>
                <button type="button" class="btn btn-ghost btn-sm" data-rotate-secret="${esc(p.id)}">Rotate</button>
              </div>
            </div>
          </div>

          <div class="project-flags">
            <span class="badge badge-neutral">v${esc(p.scriptVersion)}</span>
            <span class="badge ${p.requireHwid ? 'badge-info' : 'badge-neutral'}">${p.requireHwid ? 'HWID Locked' : 'HWID Optional'}</span>
            <span class="badge ${p.requireSignature ? 'badge-premium' : 'badge-neutral'}">${p.requireSignature ? 'HMAC Enforced' : 'HMAC Optional'}</span>
            ${p.allowKeyless ? '<span class="badge badge-active">Keyless On</span>' : ''}
            <span class="badge badge-neutral">${p.keyCount || 0} key${p.keyCount === 1 ? '' : 's'} · ${p.scriptCount || 0} script${p.scriptCount === 1 ? '' : 's'}</span>
          </div>

          <div style="display:flex;gap:8px;justify-content:flex-end;border-top:1px solid var(--border);padding-top:12px;">
            <button type="button" class="btn btn-secondary btn-sm" data-edit-project="${esc(p.id)}">Edit</button>
            <button type="button" class="btn btn-danger btn-sm" data-delete-project="${esc(p.id)}">Delete</button>
          </div>
        </article>
      `;
    }).join('');

    grid.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => copyText(b.dataset.copy)));
    grid.querySelectorAll('[data-toggle-secret]').forEach((b) => b.addEventListener('click', () => {
      const id = b.dataset.toggleSecret;
      if (state.revealedSecrets.has(id)) state.revealedSecrets.delete(id);
      else state.revealedSecrets.add(id);
      renderProjectsGrid();
    }));
    grid.querySelectorAll('[data-rotate-secret]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Rotate HMAC appSecret? Existing signed clients will need the new secret.')) return;
      try {
        await api(`/api/admin/projects/${b.dataset.rotateSecret}/rotate-secret`, { method: 'POST' });
        toast('App secret rotated.', 'ok');
        loadProjects();
      } catch (err) { toast(err.message, 'err'); }
    }));
    grid.querySelectorAll('[data-edit-project]').forEach((b) => b.addEventListener('click', () => {
      const proj = state.projects.find((x) => x.id === b.dataset.editProject);
      if (proj) openProjectModal(proj);
    }));
    grid.querySelectorAll('[data-delete-project]').forEach((b) => b.addEventListener('click', async () => {
      const proj = state.projects.find((x) => x.id === b.dataset.deleteProject);
      if (!proj || !confirm(`Delete "${proj.name}" along with all of its license keys and scripts?`)) return;
      try {
        await api(`/api/admin/projects/${proj.id}`, { method: 'DELETE' });
        toast('Project deleted.', 'info');
        loadProjects();
      } catch (err) { toast(err.message, 'err'); }
    }));
  }

  function openProjectModal(existing = null) {
    const isEdit = Boolean(existing);
    openModal({
      title: isEdit ? `Edit ${existing.name}` : 'Create Project',
      bodyHtml: `
        <div class="field">
          <label for="pm-name">Project Name</label>
          <input id="pm-name" class="input" value="${esc(existing?.name || '')}" placeholder="Volt Hub" required />
        </div>
        <div class="field">
          <label for="pm-desc">Description</label>
          <input id="pm-desc" class="input" value="${esc(existing?.description || '')}" placeholder="Short summary of this script hub" />
        </div>
        <div class="form-grid">
          <div class="field">
            <label for="pm-version">Script Version</label>
            <input id="pm-version" class="input mono" value="${esc(existing?.scriptVersion || '1.0.0')}" />
          </div>
          <div class="field">
            <label for="pm-cooldown">HWID Reset Cooldown (hrs)</label>
            <input id="pm-cooldown" type="number" min="0" max="720" class="input" value="${esc(existing?.hwidResetCooldownHours ?? 24)}" />
          </div>
        </div>
        <div class="field">
          <label for="pm-announce">Client Announcement Banner</label>
          <input id="pm-announce" class="input" value="${esc(existing?.announcement || '')}" placeholder="Displayed inside Lua client console on verify" />
        </div>
        ${isEdit ? `
        <div class="field">
          <label for="pm-status">Status</label>
          <select id="pm-status" class="select">
            <option value="active" ${existing.status === 'active' ? 'selected' : ''}>Active</option>
            <option value="disabled" ${existing.status === 'disabled' ? 'selected' : ''}>Disabled</option>
          </select>
        </div>` : ''}
        <div style="display:flex;flex-direction:column;gap:10px;padding-top:4px;">
          <label class="checkbox-row"><input type="checkbox" id="pm-hwid" ${existing ? (existing.requireHwid ? 'checked' : '') : 'checked'} /><span>Require HWID binding on verification</span></label>
          <label class="checkbox-row"><input type="checkbox" id="pm-sig" ${existing?.requireSignature ? 'checked' : ''} /><span>Enforce HMAC-SHA256 signed requests + single-use nonce</span></label>
          <label class="checkbox-row"><input type="checkbox" id="pm-keyless" ${existing?.allowKeyless ? 'checked' : ''} /><span>Allow keyless authentication</span></label>
        </div>
      `,
      footHtml: `
        <button type="button" class="btn btn-secondary" id="pm-cancel">Cancel</button>
        <button type="button" class="btn btn-primary" id="pm-save">${isEdit ? 'Save Project' : 'Create Project'}</button>
      `,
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
          };
          if (isEdit) payload.status = document.getElementById('pm-status').value;
          try {
            if (isEdit) {
              await api(`/api/admin/projects/${existing.id}`, { method: 'PATCH', body: payload });
              toast('Project updated.', 'ok');
            } else {
              await api('/api/admin/projects', { method: 'POST', body: payload });
              toast('Project created.', 'ok');
            }
            closeModal();
            loadProjects();
          } catch (err) { toast(err.message, 'err'); }
        });
      },
    });
  }

  document.getElementById('new-project-btn').addEventListener('click', () => openProjectModal());

  // ---- LICENSE KEYS ----
  let keysSearchTimer = null;
  document.getElementById('keys-search').addEventListener('input', () => {
    clearTimeout(keysSearchTimer);
    keysSearchTimer = setTimeout(loadKeys, 220);
  });
  ['keys-filter-project', 'keys-filter-status', 'keys-filter-tier'].forEach((id) => {
    document.getElementById(id).addEventListener('change', loadKeys);
  });

  async function loadKeys() {
    const params = new URLSearchParams();
    const search = document.getElementById('keys-search').value.trim();
    const projectId = document.getElementById('keys-filter-project').value;
    const status = document.getElementById('keys-filter-status').value;
    const tier = document.getElementById('keys-filter-tier').value;
    if (search) params.set('search', search);
    if (projectId) params.set('projectId', projectId);
    if (status) params.set('status', status);
    if (tier) params.set('tier', tier);

    const data = await api(`/api/admin/keys?${params.toString()}`);
    state.keys = data.keys || [];
    state.selectedKeyIds.clear();
    updateBulkBar();
    renderKeysTable();
  }

  function updateBulkBar() {
    const count = state.selectedKeyIds.size;
    document.getElementById('keys-selected-count').textContent = String(count);
    document.getElementById('keys-bulk-bar').classList.toggle('hidden', count === 0);
    document.getElementById('keys-select-all').checked = count > 0 && count === state.keys.length;
  }

  function renderKeysTable() {
    const tbody = document.getElementById('keys-table-body');
    if (state.keys.length === 0) {
      tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;color:var(--text-muted);padding:34px;">No license keys match your filters.</td></tr>';
      return;
    }

    tbody.innerHTML = state.keys.map((k) => {
      const devicesCount = (k.boundDevices || []).length;
      const tierCls = k.tier === 'lifetime' ? 'badge-lifetime' : k.tier === 'premium' ? 'badge-premium' : 'badge-standard';
      return `
        <tr>
          <td><input type="checkbox" class="key-row-check" data-id="${esc(k.id)}" ${state.selectedKeyIds.has(k.id) ? 'checked' : ''} /></td>
          <td>
            <span class="key-cell">
              ${esc(k.key)}
              <button type="button" class="btn-icon" title="Copy key" data-copy-key="${esc(k.key)}" style="width:22px;height:22px;">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>
              </button>
            </span>
          </td>
          <td>
            <div style="font-size:12.5px;font-weight:500;white-space:nowrap;">${esc(k.projectName)}</div>
            <div style="font-size:11.5px;color:var(--text-muted);white-space:nowrap;">${esc(k.label || '—')}</div>
          </td>
          <td><span class="badge ${tierCls}">${esc(k.tier)}</span></td>
          <td><span class="badge badge-${esc(k.effectiveStatus)}">${esc(k.effectiveStatus)}</span></td>
          <td class="mono" style="font-size:12px;color:var(--text-secondary);white-space:nowrap;" title="${esc(k.hwid || 'Unbound')}">
            ${devicesCount}/${k.maxDevices || 1}
          </td>
          <td class="mono" style="font-size:12px;">${k.executionCount || 0}</td>
          <td style="font-size:12px;color:var(--text-secondary);white-space:nowrap;">${k.expiresAt ? esc(fmtDate(k.expiresAt)) : 'Lifetime'}</td>
          <td>
            <div class="actions-cell">
              <button type="button" class="btn-icon" title="Reset HWID" data-act="reset" data-id="${esc(k.id)}">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12a9 9 0 109-9 9.75 9.75 0 00-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>
              </button>
              <button type="button" class="btn-icon" title="${k.status === 'paused' ? 'Resume' : 'Pause'}" data-act="toggle-pause" data-id="${esc(k.id)}">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">${k.status === 'paused' ? '<polygon points="6 4 20 12 6 20 6 4"/>' : '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>'}</svg>
              </button>
              <button type="button" class="btn-icon" title="+30 days" data-act="extend" data-id="${esc(k.id)}">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg>
              </button>
              <button type="button" class="btn-icon danger" title="${k.status === 'banned' ? 'Unban' : 'Ban'}" data-act="toggle-ban" data-id="${esc(k.id)}">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/></svg>
              </button>
              <button type="button" class="btn-icon danger" title="Delete" data-act="delete" data-id="${esc(k.id)}">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join('');

    tbody.querySelectorAll('.key-row-check').forEach((cb) => {
      cb.addEventListener('change', () => {
        if (cb.checked) state.selectedKeyIds.add(cb.dataset.id);
        else state.selectedKeyIds.delete(cb.dataset.id);
        updateBulkBar();
      });
    });
    tbody.querySelectorAll('[data-copy-key]').forEach((btn) => {
      btn.addEventListener('click', () => copyText(btn.dataset.copyKey, 'License key copied.'));
    });
    tbody.querySelectorAll('[data-act]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.id;
        const act = btn.dataset.act;
        const k = state.keys.find((x) => x.id === id);
        if (!k) return;
        try {
          if (act === 'reset') {
            await api(`/api/admin/keys/${id}`, { method: 'PATCH', body: { resetHwid: true } });
            toast('HWID binding cleared.', 'ok');
          } else if (act === 'toggle-pause') {
            const next = k.status === 'paused' ? 'active' : 'paused';
            await api(`/api/admin/keys/${id}`, { method: 'PATCH', body: { status: next } });
            toast(`Key ${next === 'paused' ? 'paused' : 'resumed'}.`, 'info');
          } else if (act === 'toggle-ban') {
            const next = k.status === 'banned' ? 'active' : 'banned';
            await api(`/api/admin/keys/${id}`, { method: 'PATCH', body: { status: next } });
            toast(`Key ${next === 'banned' ? 'banned' : 'unbanned'}.`, next === 'banned' ? 'err' : 'ok');
          } else if (act === 'extend') {
            await api(`/api/admin/keys/${id}`, { method: 'PATCH', body: { extendDays: 30 } });
            toast('Extended key expiry by 30 days.', 'ok');
          } else if (act === 'delete') {
            if (!confirm(`Delete key ${k.key}?`)) return;
            await api(`/api/admin/keys/${id}`, { method: 'DELETE' });
            toast('Key deleted.', 'info');
          }
          loadKeys();
        } catch (err) { toast(err.message, 'err'); }
      });
    });
  }

  document.getElementById('keys-select-all').addEventListener('change', (e) => {
    state.selectedKeyIds.clear();
    if (e.target.checked) state.keys.forEach((k) => state.selectedKeyIds.add(k.id));
    renderKeysTable();
    updateBulkBar();
  });

  document.querySelectorAll('[data-bulk]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const action = btn.dataset.bulk;
      const ids = Array.from(state.selectedKeyIds);
      if (!ids.length) return;
      if (action === 'delete' && !confirm(`Delete ${ids.length} selected key(s)?`)) return;
      try {
        await api('/api/admin/keys/bulk', { method: 'POST', body: { ids, action } });
        toast(`Applied "${action}" to ${ids.length} key(s).`, 'ok');
        loadKeys();
      } catch (err) { toast(err.message, 'err'); }
    });
  });

  document.getElementById('bulk-export-txt-btn').addEventListener('click', () => {
    const selected = state.keys.filter((k) => state.selectedKeyIds.has(k.id));
    if (!selected.length) return;
    downloadFile('voltx-keys.txt', selected.map((k) => k.key).join('\n'));
  });

  document.getElementById('export-keys-csv-btn').addEventListener('click', () => {
    const rows = [
      ['Key', 'Project', 'Label', 'Tier', 'Status', 'HWID', 'Uses', 'ExpiresAt'].join(','),
      ...state.keys.map((k) =>
        [k.key, k.projectName, k.label || '', k.tier, k.effectiveStatus, k.hwid || '', k.executionCount || 0, k.expiresAt || 'Lifetime']
          .map((v) => `"${String(v).replace(/"/g, '""')}"`)
          .join(','),
      ),
    ];
    downloadFile('voltx-keys.csv', rows.join('\n'), 'text/csv');
  });

  function openGenerateKeysModal() {
    if (state.projects.length === 0) {
      toast('Create a project first before generating keys.', 'info');
      switchView('projects');
      openProjectModal();
      return;
    }

    openModal({
      title: 'Generate License Keys',
      bodyHtml: `
        <div class="form-grid">
          <div class="field">
            <label for="gk-project">Project</label>
            <select id="gk-project" class="select">
              ${state.projects.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="gk-tier">Tier</label>
            <select id="gk-tier" class="select">
              <option value="standard">Standard</option>
              <option value="premium">Premium</option>
              <option value="lifetime">Lifetime</option>
              <option value="trial">Trial</option>
            </select>
          </div>
          <div class="field">
            <label for="gk-qty">Quantity (1–100)</label>
            <input id="gk-qty" type="number" min="1" max="100" value="5" class="input" />
          </div>
          <div class="field">
            <label for="gk-duration">Duration</label>
            <select id="gk-duration" class="select">
              <option value="1">1 Day</option>
              <option value="7">7 Days</option>
              <option value="30" selected>30 Days</option>
              <option value="90">90 Days</option>
              <option value="365">1 Year</option>
              <option value="">Never (Lifetime)</option>
            </select>
          </div>
          <div class="field">
            <label for="gk-prefix">Prefix</label>
            <input id="gk-prefix" class="input mono" value="VOLTX" maxlength="10" />
          </div>
          <div class="field">
            <label for="gk-devices">Max Bound Devices</label>
            <input id="gk-devices" type="number" min="1" max="20" value="1" class="input" />
          </div>
        </div>
        <div class="field">
          <label for="gk-label">Label / Buyer / Discord Note (optional)</label>
          <input id="gk-label" class="input" placeholder="Batch #15 or @username" />
        </div>
      `,
      footHtml: `
        <button type="button" class="btn btn-secondary" id="gk-cancel">Cancel</button>
        <button type="button" class="btn btn-primary" id="gk-submit">Generate Keys</button>
      `,
      onMount: () => {
        const tierSel = document.getElementById('gk-tier');
        const durSel = document.getElementById('gk-duration');
        tierSel.addEventListener('change', () => {
          if (tierSel.value === 'lifetime') durSel.value = '';
          else if (tierSel.value === 'trial') durSel.value = '1';
        });
        document.getElementById('gk-cancel').addEventListener('click', closeModal);
        document.getElementById('gk-submit').addEventListener('click', async () => {
          try {
            const data = await api('/api/admin/keys', {
              method: 'POST',
              body: {
                projectId: document.getElementById('gk-project').value,
                tier: tierSel.value,
                quantity: Number(document.getElementById('gk-qty').value || 1),
                durationDays: durSel.value ? Number(durSel.value) : null,
                prefix: document.getElementById('gk-prefix').value.trim(),
                maxDevices: Number(document.getElementById('gk-devices').value || 1),
                label: document.getElementById('gk-label').value.trim(),
              },
            });
            openModal({
              title: `Generated ${data.rawKeys.length} License Key(s)`,
              bodyHtml: `
                <p class="hint" style="margin:0;">Copy or download these keys now. They are also visible in the License Keys table.</p>
                <textarea class="lua-editor" style="min-height:200px;" readonly id="gen-keys-out">${esc(data.rawKeys.join('\n'))}</textarea>
              `,
              footHtml: `
                <button type="button" class="btn btn-secondary" id="gk-dl-btn">Download TXT</button>
                <button type="button" class="btn btn-secondary" id="gk-copy-btn">Copy All</button>
                <button type="button" class="btn btn-primary" id="gk-done-btn">Done</button>
              `,
              onMount: () => {
                document.getElementById('gk-copy-btn').addEventListener('click', () => copyText(data.rawKeys.join('\n'), 'Keys copied!'));
                document.getElementById('gk-dl-btn').addEventListener('click', () => downloadFile('voltx-generated-keys.txt', data.rawKeys.join('\n')));
                document.getElementById('gk-done-btn').addEventListener('click', () => {
                  closeModal();
                  if (state.activeView === 'keys') loadKeys();
                  else switchView('keys');
                });
              },
            });
          } catch (err) { toast(err.message, 'err'); }
        });
      },
    });
  }

  document.getElementById('open-gen-keys-btn').addEventListener('click', openGenerateKeysModal);

  // ---- LUA SCRIPTS VAULT ----
  async function loadScripts() {
    const data = await api('/api/admin/scripts');
    state.scripts = data.scripts || [];
    if (!state.activeScriptId && state.scripts.length > 0) {
      state.activeScriptId = state.scripts[0].id;
    }
    if (state.activeScriptId && !state.scripts.some((s) => s.id === state.activeScriptId)) {
      state.activeScriptId = state.scripts[0]?.id || null;
    }
    renderScriptsList();
    renderScriptEditor();
  }

  function renderScriptsList() {
    const list = document.getElementById('scripts-list');
    if (state.scripts.length === 0) {
      list.innerHTML = '<div class="empty-state" style="padding:28px 16px;"><p style="margin:0;">No encrypted scripts yet.</p></div>';
      return;
    }
    list.innerHTML = state.scripts.map((s) => `
      <div class="script-item ${s.id === state.activeScriptId ? 'active' : ''}" data-script-id="${esc(s.id)}">
        <div class="script-item-title">
          <span>${esc(s.name)}</span>
          <span class="badge ${s.isLoaderEnabled ? 'badge-active' : 'badge-paused'}">${s.isLoaderEnabled ? 'live' : 'off'}</span>
        </div>
        <div class="script-item-meta">${esc(s.projectName)} · v${esc(s.version)} · ${s.executionCount} loads</div>
      </div>
    `).join('');

    list.querySelectorAll('.script-item').forEach((el) => {
      el.addEventListener('click', () => {
        state.activeScriptId = el.dataset.scriptId;
        renderScriptsList();
        renderScriptEditor();
      });
    });
  }

  function renderScriptEditor() {
    const s = state.scripts.find((x) => x.id === state.activeScriptId);
    const body = document.getElementById('editor-body');
    const actions = document.getElementById('editor-actions');
    if (!s) {
      document.getElementById('editor-heading').textContent = 'Select a script';
      document.getElementById('editor-sha').textContent = '';
      actions.classList.add('hidden');
      body.innerHTML = `
        <div class="empty-state">
          <h4>No script selected</h4>
          <p>Create an encrypted Lua script payload to serve securely via Volt X.</p>
          <button type="button" class="btn btn-primary btn-sm" id="empty-new-script-btn">+ New Script</button>
        </div>
      `;
      document.getElementById('empty-new-script-btn')?.addEventListener('click', openNewScriptModal);
      return;
    }

    actions.classList.remove('hidden');
    document.getElementById('editor-heading').textContent = `${s.name} (v${s.version})`;
    document.getElementById('editor-sha').textContent = `SHA-256: ${s.sha256Hash.slice(0, 20)}… · ${s.sizeBytes} bytes`;
    body.innerHTML = `
      <div class="form-grid" style="margin-bottom:14px;">
        <div class="field">
          <label for="ed-name">Script Name</label>
          <input id="ed-name" class="input input-sm" value="${esc(s.name)}" />
        </div>
        <div class="field">
          <label for="ed-version">Version</label>
          <input id="ed-version" class="input input-sm mono" value="${esc(s.version)}" />
        </div>
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px;flex-wrap:wrap;">
        <label class="checkbox-row">
          <input type="checkbox" id="ed-enabled" ${s.isLoaderEnabled ? 'checked' : ''} />
          <span>Loader endpoint enabled (<code class="mono">/api/v1/loader/${esc(s.loaderToken.slice(0, 14))}…</code>)</span>
        </label>
        <span class="badge badge-info">AES-256-GCM Encrypted</span>
      </div>
      <textarea id="ed-code" class="lua-editor" spellcheck="false">${esc(s.code)}</textarea>
    `;
  }

  document.getElementById('save-script-btn').addEventListener('click', async () => {
    const s = state.scripts.find((x) => x.id === state.activeScriptId);
    if (!s) return;
    try {
      await api(`/api/admin/scripts/${s.id}`, {
        method: 'PATCH',
        body: {
          name: document.getElementById('ed-name').value.trim(),
          version: document.getElementById('ed-version').value.trim(),
          isLoaderEnabled: document.getElementById('ed-enabled').checked,
          code: document.getElementById('ed-code').value,
        },
      });
      toast('Script encrypted and saved.', 'ok');
      loadScripts();
    } catch (err) { toast(err.message, 'err'); }
  });

  document.getElementById('rotate-loader-btn').addEventListener('click', async () => {
    const s = state.scripts.find((x) => x.id === state.activeScriptId);
    if (!s || !confirm('Rotate loader token? Previous loadstring URLs will stop working.')) return;
    try {
      await api(`/api/admin/scripts/${s.id}`, { method: 'PATCH', body: { rotateToken: true } });
      toast('Loader token rotated.', 'ok');
      loadScripts();
    } catch (err) { toast(err.message, 'err'); }
  });

  document.getElementById('delete-script-btn').addEventListener('click', async () => {
    const s = state.scripts.find((x) => x.id === state.activeScriptId);
    if (!s || !confirm(`Delete encrypted script "${s.name}"?`)) return;
    try {
      await api(`/api/admin/scripts/${s.id}`, { method: 'DELETE' });
      toast('Script deleted.', 'info');
      state.activeScriptId = null;
      loadScripts();
    } catch (err) { toast(err.message, 'err'); }
  });

  document.getElementById('get-loader-btn').addEventListener('click', () => {
    const s = state.scripts.find((x) => x.id === state.activeScriptId);
    if (!s) return;
    const tabs = {
      oneliner: s.oneLiner,
      luau: s.luauLoader,
      sdk: s.standaloneSnippet,
    };
    let current = 'oneliner';
    openModal({
      title: `Loader Snippet — ${s.name}`,
      large: true,
      bodyHtml: `
        <div class="code-tabs" style="margin-bottom:4px;">
          <button type="button" class="code-tab active" data-ltab="oneliner">One-Liner</button>
          <button type="button" class="code-tab" data-ltab="luau">Full Luau Loader</button>
          <button type="button" class="code-tab" data-ltab="sdk">Standalone SDK</button>
        </div>
        <textarea id="loader-code-out" class="lua-editor" style="min-height:300px;" readonly></textarea>
      `,
      footHtml: `
        <button type="button" class="btn btn-secondary" id="loader-close">Close</button>
        <button type="button" class="btn btn-primary" id="loader-copy">Copy Snippet</button>
      `,
      onMount: (body) => {
        const out = document.getElementById('loader-code-out');
        out.value = tabs.oneliner;
        body.querySelectorAll('[data-ltab]').forEach((btn) => {
          btn.addEventListener('click', () => {
            current = btn.dataset.ltab;
            body.querySelectorAll('[data-ltab]').forEach((b) => b.classList.toggle('active', b === btn));
            out.value = tabs[current];
          });
        });
        document.getElementById('loader-copy').addEventListener('click', () => copyText(tabs[current], 'Loader snippet copied!'));
        document.getElementById('loader-close').addEventListener('click', closeModal);
      },
    });
  });

  function openNewScriptModal() {
    if (state.projects.length === 0) {
      toast('Create a project first.', 'info');
      switchView('projects');
      openProjectModal();
      return;
    }
    openModal({
      title: 'Create Encrypted Lua Script',
      bodyHtml: `
        <div class="form-grid">
          <div class="field">
            <label for="ns-project">Project</label>
            <select id="ns-project" class="select">
              ${state.projects.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="ns-version">Version</label>
            <input id="ns-version" class="input mono" value="1.0.0" />
          </div>
        </div>
        <div class="field">
          <label for="ns-name">Script Name</label>
          <input id="ns-name" class="input" placeholder="Main Loader" required />
        </div>
        <div class="field">
          <label for="ns-code">Initial Lua Code</label>
          <textarea id="ns-code" class="lua-editor" style="min-height:160px;">-- Protected Volt X Lua payload
local session = _G.__VOLTX_SESSION or {}
print("[Volt X] Verified tier:", session.tier)</textarea>
        </div>
      `,
      footHtml: `
        <button type="button" class="btn btn-secondary" id="ns-cancel">Cancel</button>
        <button type="button" class="btn btn-primary" id="ns-create">Create &amp; Encrypt</button>
      `,
      onMount: () => {
        document.getElementById('ns-cancel').addEventListener('click', closeModal);
        document.getElementById('ns-create').addEventListener('click', async () => {
          try {
            const res = await api('/api/admin/scripts', {
              method: 'POST',
              body: {
                projectId: document.getElementById('ns-project').value,
                version: document.getElementById('ns-version').value.trim() || '1.0.0',
                name: document.getElementById('ns-name').value.trim(),
                code: document.getElementById('ns-code').value,
              },
            });
            state.activeScriptId = res.script.id;
            closeModal();
            toast('Script encrypted and created.', 'ok');
            loadScripts();
          } catch (err) { toast(err.message, 'err'); }
        });
      },
    });
  }

  document.getElementById('new-script-btn').addEventListener('click', openNewScriptModal);

  // ---- API SIMULATOR ----
  function renderSimulatorSelect() {
    const sel = document.getElementById('sim-project');
    sel.innerHTML = state.projects.length
      ? state.projects.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} (${esc(p.appId)})</option>`).join('')
      : '<option value="">No projects available</option>';
  }

  async function runSimVerify({ badSig = false } = {}) {
    const projectId = document.getElementById('sim-project').value;
    const project = state.projects.find((p) => p.id === projectId);
    if (!project) return toast('Create a project first.', 'err');
    const key = document.getElementById('sim-key').value.trim();
    const hwid = document.getElementById('sim-hwid').value.trim();
    const useHmac = document.getElementById('sim-use-hmac').checked || badSig;
    const out = document.getElementById('sim-output');
    const meta = document.getElementById('sim-status-meta');
    const started = performance.now();

    try {
      const payload = { appId: project.appId, key, hwid };
      if (useHmac) {
        const ch = await fetch('/api/v1/challenge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ appId: project.appId }),
        }).then((r) => r.json());
        payload.nonce = ch.nonce;
        payload.timestamp = ch.serverTime;
        const signed = await api('/api/admin/simulator/sign', {
          method: 'POST',
          body: { projectId, key, hwid, nonce: ch.nonce, timestamp: ch.serverTime },
        });
        payload.signature = badSig ? 'deadbeef' + signed.signature.slice(8) : signed.signature;
      }

      const res = await fetch('/api/v1/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      const ms = Math.round(performance.now() - started);
      if (data.sessionToken) state.lastSimSessionToken = data.sessionToken;
      meta.textContent = `HTTP ${res.status} · ${ms}ms`;
      out.textContent = JSON.stringify({ request: payload, response: data }, null, 2);
    } catch (err) {
      meta.textContent = 'Error';
      out.textContent = String(err.message || err);
    }
  }

  document.getElementById('sim-verify-btn').addEventListener('click', () => runSimVerify());
  document.getElementById('sim-tamper-btn').addEventListener('click', () => runSimVerify({ badSig: true }));
  document.getElementById('sim-heartbeat-btn').addEventListener('click', async () => {
    const out = document.getElementById('sim-output');
    const meta = document.getElementById('sim-status-meta');
    const hwid = document.getElementById('sim-hwid').value.trim();
    const started = performance.now();
    const res = await fetch('/api/v1/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionToken: state.lastSimSessionToken, hwid }),
    });
    const data = await res.json();
    meta.textContent = `HTTP ${res.status} · ${Math.round(performance.now() - started)}ms`;
    out.textContent = JSON.stringify(data, null, 2);
  });

  // ---- BLACKLIST ----
  async function loadBlacklist() {
    const data = await api('/api/admin/blacklist');
    state.blacklist = data.blacklist || [];
    const tbody = document.getElementById('blacklist-table-body');
    if (state.blacklist.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:32px;">No active blacklist rules.</td></tr>';
      return;
    }
    tbody.innerHTML = state.blacklist.map((b) => `
      <tr>
        <td><span class="badge badge-error">${esc(b.type)}</span></td>
        <td class="mono">${esc(b.value)}</td>
        <td style="color:var(--text-secondary);">${esc(b.reason || '—')}</td>
        <td>${esc(b.createdBy || 'Admin')}</td>
        <td style="font-size:12px;color:var(--text-muted);">${esc(fmtDateTime(b.createdAt))}</td>
        <td style="text-align:right;">
          <button type="button" class="btn btn-secondary btn-sm" data-unblock="${esc(b.id)}">Remove</button>
        </td>
      </tr>
    `).join('');
    tbody.querySelectorAll('[data-unblock]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api(`/api/admin/blacklist/${btn.dataset.unblock}`, { method: 'DELETE' });
          toast('Blacklist entry removed.', 'info');
          loadBlacklist();
        } catch (err) { toast(err.message, 'err'); }
      });
    });
  }

  document.getElementById('blacklist-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/admin/blacklist', {
        method: 'POST',
        body: {
          type: document.getElementById('blk-type').value,
          value: document.getElementById('blk-value').value.trim(),
          reason: document.getElementById('blk-reason').value.trim(),
        },
      });
      document.getElementById('blk-value').value = '';
      document.getElementById('blk-reason').value = '';
      toast('Added to blacklist.', 'ok');
      loadBlacklist();
    } catch (err) { toast(err.message, 'err'); }
  });

  // ---- AUDIT LOGS ----
  let logsTimer = null;
  document.getElementById('logs-search').addEventListener('input', () => {
    clearTimeout(logsTimer);
    logsTimer = setTimeout(loadLogs, 220);
  });
  document.getElementById('logs-filter-type').addEventListener('change', loadLogs);

  async function loadLogs() {
    const params = new URLSearchParams({ limit: '200' });
    const search = document.getElementById('logs-search').value.trim();
    const type = document.getElementById('logs-filter-type').value;
    if (search) params.set('search', search);
    if (type) params.set('type', type);
    const data = await api(`/api/admin/logs?${params.toString()}`);
    state.logs = data.logs || [];
    const tbody = document.getElementById('logs-table-body');
    if (state.logs.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:32px;">No matching audit logs.</td></tr>';
      return;
    }
    tbody.innerHTML = state.logs.map((l) => `
      <tr>
        <td class="mono" style="font-size:12px;color:var(--text-muted);white-space:nowrap;">${esc(fmtDateTime(l.createdAt))}</td>
        <td class="mono" style="font-size:12px;">${esc(l.type)}</td>
        <td><span class="badge badge-${esc(l.status)}">${esc(l.status)}</span></td>
        <td>${esc(l.projectName)}</td>
        <td class="mono" style="font-size:12px;">${esc(l.keyPreview || '—')}</td>
        <td class="mono" style="font-size:11.5px;color:var(--text-secondary);">${esc(l.hwid || '—')}<br/>${esc(l.ip || '')}</td>
        <td style="color:var(--text-secondary);">${esc(l.message)}</td>
      </tr>
    `).join('');
  }

  document.getElementById('export-logs-btn').addEventListener('click', () => {
    downloadFile('voltx-audit-logs.json', JSON.stringify(state.logs, null, 2), 'application/json');
  });

  document.getElementById('clear-logs-btn').addEventListener('click', async () => {
    if (!confirm('Clear all audit log entries?')) return;
    try {
      await api('/api/admin/logs', { method: 'DELETE' });
      toast('Audit logs cleared.', 'info');
      loadLogs();
    } catch (err) { toast(err.message, 'err'); }
  });

  // ---- SETTINGS ----
  async function loadSettings() {
    const data = await api('/api/admin/settings');
    const s = data.settings;
    state.settings = s;
    document.getElementById('set-site-name').value = s.siteName || 'Volt X';
    document.getElementById('set-prefix').value = s.defaultKeyPrefix || 'VOLTX';
    document.getElementById('set-announcement').value = s.globalAnnouncement || '';
    document.getElementById('set-maintenance').checked = Boolean(s.maintenanceMode);
    document.getElementById('set-maintenance-msg').value = s.maintenanceMessage || '';
    document.getElementById('set-webhook').value = s.webhookUrl || '';
    for (const k of ['authFail', 'hwidMismatch', 'tamperAlert', 'blacklistHit', 'keyCreated']) {
      document.getElementById(`wh-${k}`).checked = Boolean(s.webhookEvents?.[k]);
    }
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
          maintenanceMessage: document.getElementById('set-maintenance-msg').value.trim(),
          webhookUrl: document.getElementById('set-webhook').value.trim(),
          webhookEvents: {
            authFail: document.getElementById('wh-authFail').checked,
            hwidMismatch: document.getElementById('wh-hwidMismatch').checked,
            tamperAlert: document.getElementById('wh-tamperAlert').checked,
            blacklistHit: document.getElementById('wh-blacklistHit').checked,
            keyCreated: document.getElementById('wh-keyCreated').checked,
          },
        },
      });
      toast('Settings saved.', 'ok');
    } catch (err) { toast(err.message, 'err'); }
  });

  document.getElementById('test-webhook-btn').addEventListener('click', async () => {
    try {
      const res = await api('/api/admin/settings/test-webhook', { method: 'POST' });
      toast(res.message || 'Test webhook sent.', 'ok');
    } catch (err) { toast(err.message, 'err'); }
  });

  document.getElementById('password-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/auth/change-password', {
        method: 'POST',
        body: {
          currentPassword: document.getElementById('pw-current').value,
          newPassword: document.getElementById('pw-new').value,
        },
      });
      document.getElementById('pw-current').value = '';
      document.getElementById('pw-new').value = '';
      toast('Password updated successfully.', 'ok');
    } catch (err) { toast(err.message, 'err'); }
  });

  // ---- Boot ----
  (async function init() {
    try {
      const status = await fetch('/api/auth/status', { credentials: 'same-origin' }).then((r) => r.json());
      if (status.authenticated && status.admin) {
        showConsole(status.admin);
      } else {
        showAuthScreen(Boolean(status.setupRequired));
      }
    } catch {
      showAuthScreen(false);
    }
  })();
})();
