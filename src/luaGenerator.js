'use strict';

function escapeLuaString(str) {
  return String(str || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function generateOneLiner({ baseUrl, loaderToken }) {
  return `script_key = "YOUR-KEY-HERE"\nloadstring(game:HttpGet("${baseUrl}/api/v1/loader/${loaderToken}"))()`;
}

function generateLuauLoader({ baseUrl, project, script }) {
  const appId = escapeLuaString(project.appId);
  const loaderToken = script ? escapeLuaString(script.loaderToken) : '';
  const projectName = escapeLuaString(project.name);
  const version = escapeLuaString(script ? script.version : project.scriptVersion || '1.0.0');

  const lines = [
    `-- =========================================================`,
    `-- Volt X Auth System — Dynamic Luau Loader`,
    `-- Project: ${projectName} (v${version})`,
    `-- =========================================================`,
    `local HttpService = game:GetService("HttpService")`,
    `local AnalyticsService = game:GetService("RbxAnalyticsService")`,
    ``,
    `local BASE_URL = "${escapeLuaString(baseUrl)}"`,
    `local APP_ID = "${appId}"`,
    `local LOADER_TOKEN = "${loaderToken}"`,
    `local LICENSE_KEY = script_key or getgenv().VOLTX_KEY or ""`,
    ``,
    `local http_request = (syn and syn.request) or (http and http.request) or http_request or request`,
    `assert(http_request, "[Volt X] Your Lua environment does not support HTTP requests.")`,
    ``,
    `if LICENSE_KEY == "" then`,
    `    warn("[Volt X] Missing license key. Set script_key before executing loader.")`,
    `    return`,
    `end`,
    ``,
    `local function getHWID()`,
    `    local ok, id = pcall(function()`,
    `        return (gethwid and gethwid()) or AnalyticsService:GetClientId()`,
    `    end)`,
    `    return ok and tostring(id) or "UNKNOWN-HWID"`,
    `end`,
    ``,
    `local function postJSON(endpoint, payload)`,
    `    local res = http_request({`,
    `        Url = BASE_URL .. endpoint,`,
    `        Method = "POST",`,
    `        Headers = {`,
    `            ["Content-Type"] = "application/json",`,
    `            ["X-VoltX-App"] = APP_ID,`,
    `        },`,
    `        Body = HttpService:JSONEncode(payload),`,
    `    })`,
    `    local ok, decoded = pcall(function()`,
    `        return HttpService:JSONDecode(res.Body or "{}")`,
    `    end)`,
    `    return res.StatusCode or 0, ok and decoded or {}`,
    `end`,
    ``,
    `-- Step 1: Request single-use anti-replay challenge nonce`,
    `local cStatus, challenge = postJSON("/api/v1/challenge", { appId = APP_ID })`,
    `if cStatus ~= 200 or not challenge.nonce then`,
    `    warn("[Volt X] Challenge failed: " .. tostring(challenge.message or cStatus))`,
    `    return`,
    `end`,
    ``,
    `-- Step 2: Verify license key and bind HWID`,
    `local hwid = getHWID()`,
    `local vStatus, auth = postJSON("/api/v1/verify", {`,
    `    appId = APP_ID,`,
    `    key = LICENSE_KEY,`,
    `    hwid = hwid,`,
    `    nonce = challenge.nonce,`,
    `    timestamp = challenge.serverTime,`,
    `})`,
    ``,
    `if vStatus ~= 200 or not auth.valid then`,
    `    warn("[Volt X] Access denied (" .. tostring(auth.status or vStatus) .. "): " .. tostring(auth.message or "Invalid license"))`,
    `    return`,
    `end`,
    ``,
    `if auth.announcement and auth.announcement ~= "" then`,
    `    print("[Volt X Notice] " .. auth.announcement)`,
    `end`,
    ``,
    `_G.__VOLTX_SESSION = {`,
    `    project = "${projectName}",`,
    `    tier = auth.tier,`,
    `    expiresAt = auth.expiresAt,`,
    `    token = auth.sessionToken,`,
    `    hwid = hwid,`,
    `}`,
  ];

  if (loaderToken) {
    lines.push(
      ``,
      `-- Step 3: Fetch encrypted Lua payload with active sessionToken`,
      `local pStatus, payload = postJSON("/api/v1/execute/" .. LOADER_TOKEN, {`,
      `    sessionToken = auth.sessionToken,`,
      `    hwid = hwid,`,
      `})`,
      ``,
      `if pStatus ~= 200 or not payload.code then`,
      `    warn("[Volt X] Payload delivery failed: " .. tostring(payload.message or pStatus))`,
      `    return`,
      `end`,
      ``,
      `local chunk, compileErr = loadstring(payload.code)`,
      `if not chunk then`,
      `    warn("[Volt X] Compile error: " .. tostring(compileErr))`,
      `    return`,
      `end`,
      ``,
      `task.spawn(function()`,
      `    while _G.__VOLTX_SESSION and _G.__VOLTX_SESSION.token do`,
      `        task.wait(120)`,
      `        local hs, hb = postJSON("/api/v1/heartbeat", {`,
      `            sessionToken = _G.__VOLTX_SESSION.token,`,
      `            hwid = hwid,`,
      `        })`,
      `        if hs ~= 200 or not hb.valid then`,
      `            warn("[Volt X] Session revoked: " .. tostring(hb.message or hs))`,
      `            _G.__VOLTX_SESSION = nil`,
      `            break`,
      `        end`,
      `    end`,
      `end)`,
      ``,
      `return chunk()`,
    );
  } else {
    lines.push(
      ``,
      `print("[Volt X] Verified! Tier: " .. tostring(auth.tier))`,
      `return _G.__VOLTX_SESSION`,
    );
  }

  return lines.join('\n');
}

function generateStandaloneSnippet({ baseUrl, project }) {
  return [
    `-- Volt X Standalone Lua Verification Example`,
    `-- Requires sdk/voltx.lua in your module path`,
    `local VoltX = require("voltx")`,
    ``,
    `local client = VoltX.new({`,
    `    baseUrl = "${escapeLuaString(baseUrl)}",`,
    `    appId = "${escapeLuaString(project.appId)}",`,
    `    appSecret = "${project.requireSignature ? '<YOUR_APP_SECRET>' : ''}", -- Required if HMAC signing is enforced`,
    `})`,
    ``,
    `local ok, sessionOrErr = client:authenticate(os.getenv("VOLTX_KEY") or "VOLTX-XXXX-XXXX-XXXX-XXXX")`,
    `if not ok then`,
    `    error("[Volt X] Authentication failed: " .. tostring(sessionOrErr))`,
    `end`,
    ``,
    `print("Authenticated! Tier:", sessionOrErr.tier, "Expires:", sessionOrErr.expiresAt or "Lifetime")`,
  ].join('\n');
}

module.exports = {
  generateOneLiner,
  generateLuauLoader,
  generateStandaloneSnippet,
};
