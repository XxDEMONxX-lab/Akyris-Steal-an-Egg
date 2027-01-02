'use strict';

const { hmacSha256 } = require('./crypto');

/**
 * Strips Lua comments (-- and --[[ ... ]]) while preserving string literals,
 * and collapses excessive blank lines / indentation safely.
 */
function minifyLua(source) {
  const src = String(source || '');
  let out = '';
  let i = 0;
  const len = src.length;

  while (i < len) {
    const ch = src[i];
    const next = src[i + 1];

    // String literal ('...' or "...")
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += ch;
      i++;
      while (i < len) {
        const c = src[i];
        out += c;
        if (c === '\\' && i + 1 < len) {
          out += src[i + 1];
          i += 2;
          continue;
        }
        i++;
        if (c === quote) break;
      }
      continue;
    }

    // Long string literal [[...]] or [=[...]=]
    if (ch === '[' && (next === '[' || next === '=')) {
      let eqCount = 0;
      let j = i + 1;
      while (j < len && src[j] === '=') {
        eqCount++;
        j++;
      }
      if (src[j] === '[') {
        const closer = ']' + '='.repeat(eqCount) + ']';
        const endIdx = src.indexOf(closer, j + 1);
        if (endIdx !== -1) {
          out += src.slice(i, endIdx + closer.length);
          i = endIdx + closer.length;
          continue;
        }
      }
    }

    // Comments
    if (ch === '-' && next === '-') {
      i += 2;
      // Block comment --[[...]] or --[=[...]=]
      if (src[i] === '[' && (src[i + 1] === '[' || src[i + 1] === '=')) {
        let eqCount = 0;
        let j = i + 1;
        while (j < len && src[j] === '=') {
          eqCount++;
          j++;
        }
        if (src[j] === '[') {
          const closer = ']' + '='.repeat(eqCount) + ']';
          const endIdx = src.indexOf(closer, j + 1);
          if (endIdx !== -1) {
            i = endIdx + closer.length;
            continue;
          }
        }
      }
      // Single-line comment
      while (i < len && src[i] !== '\n') i++;
      continue;
    }

    out += ch;
    i++;
  }

  return out
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('\n');
}

/**
 * Encodes a Lua string into decimal byte escapes (\104\101...)
 * to lightly obfuscate string constants in double/single quotes.
 */
function encodeStringBytes(str) {
  let res = '';
  for (let i = 0; i < str.length; i++) {
    res += '\\' + str.charCodeAt(i);
  }
  return res;
}

/**
 * Encodes simple non-escaped string literals in Lua source.
 * Leaves strings with escape sequences or long strings untouched for safety.
 */
function obfuscateLuaStrings(source) {
  const src = String(source || '');
  return src.replace(/(["'])([^"'\\\n]{3,64})\1/g, (full, _q, inner) => {
    return `"${encodeStringBytes(inner)}"`;
  });
}

/**
 * Creates a deterministic anti-leak trace ID tied to a specific execution.
 */
function createTraceId(masterKey, { keyId, projectId, hwid, issuedAt }) {
  const raw = `${projectId || ''}|${keyId || 'keyless'}|${hwid || 'none'}|${issuedAt}`;
  const digest = hmacSha256(masterKey, raw).slice(0, 12).toUpperCase();
  return `VX_TRACE_${digest}`;
}

/**
 * Wraps Lua source with optional anti-tamper guard, anti-leak watermark,
 * minification, and constant string encoding.
 */
function protectLuaPayload(source, options = {}) {
  const {
    minify = false,
    encodeStrings = false,
    watermark = true,
    antiTamper = false,
    traceId = null,
    baseUrl = '',
    appId = '',
    sessionToken = '',
    hwid = '',
  } = options;

  let code = String(source || '');

  if (minify) {
    code = minifyLua(code);
  }

  if (encodeStrings) {
    code = obfuscateLuaStrings(code);
  }

  const headerParts = [];

  if (watermark && traceId) {
    headerParts.push(`-- ${traceId}`);
    headerParts.push(`local __vx_trace = "${traceId}"`);
  }

  if (antiTamper) {
    const safeUrl = String(baseUrl || '').replace(/"/g, '\\"');
    const safeApp = String(appId || '').replace(/"/g, '\\"');
    const safeSess = String(sessionToken || '').replace(/"/g, '\\"');
    const safeHwid = String(hwid || '').replace(/"/g, '\\"');
    headerParts.push(
      `do`,
      `  local function __vx_report(reason)`,
      `    local req = (syn and syn.request) or (http and http.request) or http_request or request`,
      `    if req and "${safeUrl}" ~= "" then`,
      `      pcall(req, {`,
      `        Url = "${safeUrl}/api/v1/tamper",`,
      `        Method = "POST",`,
      `        Headers = { ["Content-Type"] = "application/json", ["X-VoltX-App"] = "${safeApp}" },`,
      `        Body = '{"appId":"${safeApp}","sessionToken":"${safeSess}","hwid":"${safeHwid}","reason":"' .. tostring(reason) .. '"}',`,
      `      })`,
      `    end`,
      `  end`,
      `  if (islclosure and (loadstring and islclosure(loadstring))) then __vx_report("loadstring_hooked"); return end`,
      `  if (isfunctionhooked and ((request and isfunctionhooked(request)) or (http_request and isfunctionhooked(http_request)))) then __vx_report("http_spy_detected"); return end`,
      `  if debug and debug.getinfo and loadstring then`,
      `    local ok, info = pcall(debug.getinfo, loadstring)`,
      `    if ok and info and info.what == "Lua" then __vx_report("loadstring_lua_hook"); return end`,
      `  end`,
      `end`,
    );
  }

  if (headerParts.length === 0) return code;
  return `${headerParts.join('\n')}\n${code}`;
}

module.exports = {
  minifyLua,
  obfuscateLuaStrings,
  createTraceId,
  protectLuaPayload,
};
