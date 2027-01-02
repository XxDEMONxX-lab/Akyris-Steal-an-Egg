(function () {
  'use strict';

  const bodyEl = document.getElementById('gk-body');
  const headingEl = document.getElementById('gk-heading');
  const badgeEl = document.getElementById('gk-step-badge');

  let countdownTimer = null;

  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function clearTimer() {
    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
  }

  function renderProjectList(projects) {
    clearTimer();
    headingEl.textContent = 'Select a Project';
    badgeEl.className = 'badge badge-info';
    badgeEl.textContent = `${projects.length} available`;

    if (!projects.length) {
      bodyEl.innerHTML = `
        <div class="empty-state">
          <h4>No checkpoint key systems active</h4>
          <p>Enable checkpoints on a project inside the Volt X Admin Console to let users claim temporary keys here.</p>
          <a href="/dashboard" class="btn btn-primary btn-sm">Open Admin Console</a>
        </div>
      `;
      return;
    }

    bodyEl.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:12px;">
        ${projects.map((p) => `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;padding:16px;background:var(--bg-code);border:1px solid var(--border);border-radius:var(--radius-sm);">
            <div>
              <div style="font-family:var(--font-display);font-weight:600;font-size:15.5px;">${esc(p.name)}</div>
              <div class="hint" style="margin-top:3px;">${esc(p.description || 'Free temporary Lua license key.')}</div>
              <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;">
                <span class="badge badge-neutral">${p.steps} checkpoint${p.steps === 1 ? '' : 's'}</span>
                <span class="badge badge-premium">${p.keyDurationHours}h ${esc(p.keyTier)}</span>
              </div>
            </div>
            <button type="button" class="btn btn-primary btn-sm" data-start="${esc(p.id)}">Start Checkpoint</button>
          </div>
        `).join('')}
      </div>
    `;

    bodyEl.querySelectorAll('[data-start]').forEach((btn) => {
      btn.addEventListener('click', () => startSession(btn.dataset.start));
    });
  }

  async function startSession(projectId) {
    bodyEl.innerHTML = '<div class="hint">Initializing anti-bypass checkpoint session...</div>';
    try {
      const res = await fetch('/api/v1/checkpoints/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.message || 'Could not start checkpoint.');
      renderStep(data);
    } catch (err) {
      bodyEl.innerHTML = `<div class="alert alert-err">${esc(err.message)}</div><button type="button" class="btn btn-secondary btn-sm" id="gk-back">Back</button>`;
      document.getElementById('gk-back')?.addEventListener('click', loadProjects);
    }
  }

  function renderStep(session) {
    clearTimer();
    headingEl.textContent = session.projectName || 'Checkpoint Verification';
    badgeEl.className = 'badge badge-warn';
    badgeEl.textContent = `Step ${session.currentStep} / ${session.totalSteps}`;

    const pct = Math.round(((session.currentStep - 1) / session.totalSteps) * 100);
    let remaining = Math.max(0, Math.ceil((new Date(session.readyAt).getTime() - Date.now()) / 1000));

    bodyEl.innerHTML = `
      <div style="margin-bottom:16px;">
        <div class="tier-bar-meta">
          <span>Checkpoint Progress</span>
          <span class="mono">${session.currentStep} of ${session.totalSteps}</span>
        </div>
        <div class="tier-bar-track" style="height:8px;">
          <div class="tier-bar-fill" style="width:${Math.max(10, pct)}%;background:var(--volt);"></div>
        </div>
      </div>
      ${session.externalUrl ? `
        <div style="margin-bottom:16px;padding:12px 14px;background:var(--bg-code);border:1px solid var(--border);border-radius:var(--radius-sm);">
          <div class="hint" style="margin-bottom:8px;">Optional partner link configured for this step:</div>
          <a href="${esc(session.externalUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm">Open Step Link ↗</a>
        </div>
      ` : ''}
      <p style="margin:0 0 18px;color:var(--text-secondary);font-size:13.5px;" id="gk-timer-copy">
        Anti-bypass verification in progress. Please wait <strong class="mono" style="color:var(--volt);">${remaining}s</strong> to unlock the next step.
      </p>
      <div style="display:flex;gap:10px;align-items:center;">
        <button type="button" class="btn btn-primary" id="gk-continue-btn" disabled>Wait ${remaining}s...</button>
        <button type="button" class="btn btn-ghost btn-sm" id="gk-cancel-btn">Cancel</button>
      </div>
      <div id="gk-step-err" style="margin-top:12px;"></div>
    `;

    const contBtn = document.getElementById('gk-continue-btn');
    const timerCopy = document.getElementById('gk-timer-copy');
    const errEl = document.getElementById('gk-step-err');

    document.getElementById('gk-cancel-btn').addEventListener('click', loadProjects);

    function updateBtn() {
      if (remaining <= 0) {
        clearTimer();
        contBtn.disabled = false;
        contBtn.textContent = session.currentStep >= session.totalSteps ? 'Claim License Key' : 'Continue to Next Step';
        timerCopy.innerHTML = 'Verification timer complete. Click below to proceed.';
      } else {
        contBtn.textContent = `Wait ${remaining}s...`;
        timerCopy.innerHTML = `Anti-bypass verification in progress. Please wait <strong class="mono" style="color:var(--volt);">${remaining}s</strong> to unlock the next step.`;
      }
    }

    updateBtn();
    if (remaining > 0) {
      countdownTimer = setInterval(() => {
        remaining -= 1;
        updateBtn();
      }, 1000);
    }

    contBtn.addEventListener('click', async () => {
      contBtn.disabled = true;
      errEl.innerHTML = '';
      try {
        const res = await fetch('/api/v1/checkpoints/advance', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: session.token }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          throw new Error(data.message || 'Checkpoint step failed.');
        }
        if (data.completed) {
          renderIssuedKey(data);
        } else {
          renderStep({ ...data, token: session.token, projectName: session.projectName });
        }
      } catch (err) {
        errEl.innerHTML = `<div class="alert alert-err" style="margin:0;">${esc(err.message)}</div>`;
        contBtn.disabled = false;
      }
    });
  }

  function renderIssuedKey(data) {
    clearTimer();
    headingEl.textContent = 'License Key Ready';
    badgeEl.className = 'badge badge-active';
    badgeEl.textContent = 'Issued';

    bodyEl.innerHTML = `
      <div class="alert alert-ok" style="margin-bottom:16px;">
        All checkpoints verified! Your <strong>${esc(data.durationHours)}h ${esc(data.tier)}</strong> key for <strong>${esc(data.projectName)}</strong> is active.
      </div>
      <div class="cred-box" style="padding:14px 16px;margin-bottom:16px;">
        <code style="font-size:16px;font-weight:600;color:var(--volt);">${esc(data.key)}</code>
        <button type="button" class="btn btn-primary btn-sm" id="gk-copy-key">Copy Key</button>
      </div>
      <div class="hint" style="margin-bottom:18px;">
        Expires: ${esc(new Date(data.expiresAt).toLocaleString())}. Paste this key into your Lua loader as <code>script_key</code>.
      </div>
      <div style="display:flex;gap:10px;">
        <a href="/#checker" class="btn btn-secondary btn-sm">Check Key Status</a>
        <button type="button" class="btn btn-ghost btn-sm" id="gk-again">Back to Projects</button>
      </div>
    `;

    document.getElementById('gk-copy-key').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(data.key);
        document.getElementById('gk-copy-key').textContent = 'Copied!';
      } catch {
        document.getElementById('gk-copy-key').textContent = 'Copy manually';
      }
    });
    document.getElementById('gk-again').addEventListener('click', loadProjects);
  }

  async function loadProjects() {
    try {
      const res = await fetch('/api/v1/checkpoints/projects');
      const data = await res.json();
      renderProjectList(data.projects || []);
    } catch {
      bodyEl.innerHTML = '<div class="alert alert-err">Unable to reach Volt X server.</div>';
    }
  }

  loadProjects();
})();
