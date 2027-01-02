(function () {
  'use strict';

  const origin = window.location.origin;

  const SNIPPETS = {
    luau: {
      left: 'Anti-replay nonce + HWID binding',
      right: 'GET /api/v1/loader/:token',
      code: `-- Volt X Dynamic Bootstrap (Roblox / Luau)
script_key = "VOLTX-XXXX-XXXX-XXXX-XXXX"
local url = "${origin}/api/v1/loader/ldr_demo"
loadstring(game:HttpGet(url))()

-- Automatically executes:
-- 1. POST /api/v1/challenge   -> single-use nonce
-- 2. POST /api/v1/verify      -> HWID bind + token
-- 3. POST /api/v1/execute/:id -> decrypted Lua
-- 4. POST /api/v1/heartbeat   -> revocation guard`,
    },
    sdk: {
      left: 'Reusable Lua / Luau client SDK',
      right: '/sdk/voltx.lua',
      code: `local VoltX = require("voltx")

local client = VoltX.new({
    baseUrl = "${origin}",
    appId   = "vx_app_your_project_id",
})

local ok, session = client:authenticate("VOLTX-XXXX-XXXX-XXXX-XXXX")
if not ok then
    error("[Volt X] " .. tostring(session))
end

print("Authenticated tier:", session.tier)
local loaded, chunk = client:loadScript("ldr_your_token")
if loaded then return chunk() end`,
    },
    curl: {
      left: 'Two-step REST verification',
      right: 'POST /api/v1/verify',
      code: `# 1. Request single-use anti-replay challenge nonce
curl -s -X POST ${origin}/api/v1/challenge \\
  -H "Content-Type: application/json" \\
  -d '{"appId":"vx_app_your_project_id"}'

# 2. Verify license key & bind HWID
curl -s -X POST ${origin}/api/v1/verify \\
  -H "Content-Type: application/json" \\
  -d '{
    "appId": "vx_app_your_project_id",
    "key": "VOLTX-XXXX-XXXX-XXXX-XXXX",
    "hwid": "HWID-9F3A-88C1-B02D",
    "nonce": "<NONCE_FROM_CHALLENGE>",
    "timestamp": 1735824000
  }'`,
    },
  };

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatRemaining(seconds) {
    if (seconds === null || seconds === undefined) return 'Lifetime';
    if (seconds <= 0) return 'Expired';
    const d = Math.floor(seconds / 86400);
    const h = Math.floor((seconds % 86400) / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
  }

  // ---- Code Preview Tabs ----
  const previewCode = document.getElementById('preview-code');
  const footLeft = document.getElementById('preview-foot-left');
  const footRight = document.getElementById('preview-foot-right');
  const tabs = document.querySelectorAll('.code-tab');
  let activeTab = 'luau';

  function renderPreview(tabKey) {
    activeTab = tabKey;
    const item = SNIPPETS[tabKey] || SNIPPETS.luau;
    previewCode.textContent = item.code;
    footLeft.textContent = item.left;
    footRight.textContent = item.right;
    tabs.forEach((btn) => {
      const isMatch = btn.dataset.tab === tabKey;
      btn.classList.toggle('active', isMatch);
      btn.setAttribute('aria-selected', String(isMatch));
    });
  }

  tabs.forEach((btn) => {
    btn.addEventListener('click', () => renderPreview(btn.dataset.tab));
  });
  renderPreview('luau');

  const copyBtn = document.getElementById('copy-preview-btn');
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(SNIPPETS[activeTab].code);
      copyBtn.textContent = 'Copied';
      setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1600);
    } catch {
      copyBtn.textContent = 'Select manually';
      setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1600);
    }
  });

  // ---- Live Health Check ----
  const heroStatus = document.getElementById('hero-status');
  const footerStatus = document.getElementById('footer-status');

  fetch('/api/v1/health')
    .then((r) => r.json())
    .then((data) => {
      if (data && data.ok) {
        if (data.maintenanceMode) {
          heroStatus.innerHTML = '<span class="status-dot warn"></span>Maintenance';
        } else {
          heroStatus.innerHTML = '<span class="status-dot"></span>Operational';
        }
        footerStatus.textContent = `v${data.version} · ${data.activeProjects} project${data.activeProjects === 1 ? '' : 's'}`;
      } else {
        heroStatus.innerHTML = '<span class="status-dot err"></span>Degraded';
      }
    })
    .catch(() => {
      heroStatus.innerHTML = '<span class="status-dot err"></span>Offline';
    });

  // ---- Public Key Checker & Self-Service HWID Reset ----
  const form = document.getElementById('key-checker-form');
  const keyInput = document.getElementById('checker-key-input');
  const submitBtn = document.getElementById('checker-submit-btn');
  const resetBtn = document.getElementById('checker-reset-btn');
  const feedback = document.getElementById('checker-feedback');
  const resultBox = document.getElementById('checker-result');

  function setFeedback(type, message) {
    if (!message) {
      feedback.innerHTML = '';
      return;
    }
    const cls = type === 'ok' ? 'alert-ok' : type === 'warn' ? 'alert-warn' : 'alert-err';
    feedback.innerHTML = `<div class="alert ${cls}" style="margin:0;">${escapeHtml(message)}</div>`;
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const key = keyInput.value.trim();
    if (!key) return;
    setFeedback('', '');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Checking...';

    try {
      const res = await fetch('/api/v1/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        resultBox.innerHTML = `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
            <strong style="font-family:var(--font-display);">Key Not Found</strong>
            <span class="badge badge-banned">invalid</span>
          </div>
          <p class="hint" style="margin:8px 0 0;">${escapeHtml(data.message || 'No matching license key exists.')}</p>
        `;
        return;
      }

      const badgeCls = data.status === 'active'
        ? 'badge-active'
        : data.status === 'paused'
          ? 'badge-paused'
          : 'badge-banned';
      const tierBadge = data.tier === 'lifetime'
        ? 'badge-lifetime'
        : data.tier === 'premium'
          ? 'badge-premium'
          : 'badge-standard';

      resultBox.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
          <div>
            <div style="font-size:12px;color:var(--text-muted);">${escapeHtml(data.projectName)}</div>
            <div class="mono" style="font-size:14px;font-weight:600;margin-top:2px;">${escapeHtml(data.keyPreview)}</div>
          </div>
          <div style="display:flex;gap:6px;">
            <span class="badge ${tierBadge}">${escapeHtml(data.tier)}</span>
            <span class="badge ${badgeCls}">${escapeHtml(data.status)}</span>
          </div>
        </div>
        <div class="kv-list">
          <div>
            <span class="kv-label">Remaining Time</span>
            <span class="kv-val">${escapeHtml(formatRemaining(data.remainingSeconds))}</span>
          </div>
          <div>
            <span class="kv-label">Devices Bound</span>
            <span class="kv-val">${escapeHtml(data.devicesBound)} / ${escapeHtml(data.maxDevices)}</span>
          </div>
          <div>
            <span class="kv-label">Expires At</span>
            <span class="kv-val">${data.expiresAt ? escapeHtml(new Date(data.expiresAt).toLocaleDateString()) : 'Never'}</span>
          </div>
          <div>
            <span class="kv-label">HWID Reset</span>
            <span class="kv-val">${data.hwidResetAvailableAt ? escapeHtml(new Date(data.hwidResetAvailableAt).toLocaleString()) : 'Available'}</span>
          </div>
        </div>
      `;
    } catch {
      setFeedback('err', 'Could not reach the Volt X server. Please try again.');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Check Status';
    }
  });

  resetBtn.addEventListener('click', async () => {
    const key = keyInput.value.trim();
    if (!key) {
      setFeedback('warn', 'Enter your license key before requesting an HWID reset.');
      keyInput.focus();
      return;
    }
    resetBtn.disabled = true;
    resetBtn.textContent = 'Resetting...';
    setFeedback('', '');
    try {
      const res = await fetch('/api/v1/hwid-reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setFeedback('ok', data.message || 'HWID binding cleared.');
        form.dispatchEvent(new Event('submit'));
      } else {
        setFeedback('err', data.message || 'HWID reset failed.');
      }
    } catch {
      setFeedback('err', 'Network error while requesting HWID reset.');
    } finally {
      resetBtn.disabled = false;
      resetBtn.textContent = 'Reset HWID';
    }
  });
})();
