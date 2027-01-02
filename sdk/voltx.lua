--[[
    Volt X Auth System — Official Lua / Luau Client SDK v2.0.0
    Features:
      - Challenge-nonce anti-replay handshake
      - Optional HMAC-SHA256 request & response verification
      - Hardware ID (HWID) collection & binding
      - Encrypted script payload delivery via sessionToken
      - Runtime session heartbeat & revocation detection
      - Compatible with Roblox/Luau executors & standalone Lua (with LuaSocket/cJSON or injected http/json adapters)
]]

local VoltX = {}
VoltX.__index = VoltX

-- ---------------------------------------------------------------------------
-- Pure Lua fallback helpers (bitwise ops compatible with Lua 5.3+/5.4/Luau)
-- ---------------------------------------------------------------------------
local function defaultJsonEncode(tbl)
    local t = type(tbl)
    if t == "string" then
        return '"' .. tbl:gsub('\\', '\\\\'):gsub('"', '\\"'):gsub('\n', '\\n'):gsub('\r', '\\r') .. '"'
    elseif t == "number" or t == "boolean" then
        return tostring(tbl)
    elseif t == "table" then
        local parts = {}
        for k, v in pairs(tbl) do
            parts[#parts + 1] = defaultJsonEncode(tostring(k)) .. ":" .. defaultJsonEncode(v)
        end
        return "{" .. table.concat(parts, ",") .. "}"
    end
    return "null"
end

local function detectHttpAdapter()
    local req = (syn and syn.request) or (http and http.request) or http_request or request
    if req then
        return function(url, method, headers, body)
            local res = req({
                Url = url,
                Method = method,
                Headers = headers,
                Body = body,
            })
            return res.StatusCode or 0, res.Body or "{}"
        end
    end
    return nil
end

local function detectJsonAdapter()
    if game and game.GetService then
        local ok, hs = pcall(function() return game:GetService("HttpService") end)
        if ok and hs then
            return {
                encode = function(v) return hs:JSONEncode(v) end,
                decode = function(s) return hs:JSONDecode(s) end,
            }
        end
    end
    return {
        encode = defaultJsonEncode,
        decode = function()
            error("[Volt X] Provide options.jsonDecode when running outside Luau HttpService.")
        end,
    }
end

local function detectHwid()
    if gethwid then
        local ok, id = pcall(gethwid)
        if ok and id and tostring(id) ~= "" then return tostring(id) end
    end
    if game and game.GetService then
        local ok, id = pcall(function()
            return game:GetService("RbxAnalyticsService"):GetClientId()
        end)
        if ok and id and tostring(id) ~= "" then return tostring(id) end
    end
    return "UNKNOWN-HWID"
end

-- ---------------------------------------------------------------------------
-- Constructor
-- ---------------------------------------------------------------------------
function VoltX.new(options)
    assert(type(options) == "table", "[Volt X] options table is required.")
    assert(options.baseUrl and options.baseUrl ~= "", "[Volt X] options.baseUrl is required.")
    assert(options.appId and options.appId ~= "", "[Volt X] options.appId is required.")

    local json = detectJsonAdapter()
    local self = setmetatable({
        baseUrl = options.baseUrl:gsub("/+$", ""),
        appId = options.appId,
        appSecret = options.appSecret or "",
        http = options.http or detectHttpAdapter(),
        jsonEncode = options.jsonEncode or json.encode,
        jsonDecode = options.jsonDecode or json.decode,
        hwidFn = options.getHwid or detectHwid,
        hmacFn = options.hmacSha256 or (crypt and crypt.hmac and function(key, msg)
            return crypt.hmac(msg, key, "sha256")
        end) or nil,
        session = nil,
    }, VoltX)

    assert(self.http, "[Volt X] No HTTP adapter detected. Pass options.http(url, method, headers, body).")
    return self
end

function VoltX:_post(endpoint, payload)
    local headers = {
        ["Content-Type"] = "application/json",
        ["X-VoltX-App"] = self.appId,
    }
    local body = self.jsonEncode(payload or {})
    local status, raw = self.http(self.baseUrl .. endpoint, "POST", headers, body)
    local ok, decoded = pcall(self.jsonDecode, raw or "{}")
    if not ok then
        return status, { ok = false, message = "Invalid JSON response from Volt X server." }
    end
    return status, decoded
end

-- ---------------------------------------------------------------------------
-- Public API
-- ---------------------------------------------------------------------------
function VoltX:challenge()
    local status, res = self:_post("/api/v1/challenge", { appId = self.appId })
    if status ~= 200 or not res.nonce then
        return false, res.message or ("Challenge failed (HTTP " .. tostring(status) .. ")")
    end
    return true, res
end

function VoltX:authenticate(licenseKey)
    local key = tostring(licenseKey or "")
    local okC, challenge = self:challenge()
    if not okC then
        return false, challenge
    end

    local hwid = tostring(self.hwidFn() or "UNKNOWN-HWID")
    local payload = {
        appId = self.appId,
        key = key,
        hwid = hwid,
        nonce = challenge.nonce,
        timestamp = challenge.serverTime,
    }

    if self.appSecret ~= "" and self.hmacFn then
        local canonical = table.concat({
            self.appId,
            key,
            hwid,
            challenge.nonce,
            tostring(challenge.serverTime),
        }, "|")
        payload.signature = self.hmacFn(self.appSecret, canonical)
    elseif challenge.requireSignature and not self.hmacFn then
        return false, "This project requires HMAC-SHA256 signing. Provide options.hmacSha256."
    end

    local status, res = self:_post("/api/v1/verify", payload)
    if status ~= 200 or not res.valid then
        return false, res.message or res.status or ("Access denied (HTTP " .. tostring(status) .. ")")
    end

    self.session = {
        sessionToken = res.sessionToken,
        hwid = hwid,
        tier = res.tier,
        label = res.label,
        expiresAt = res.expiresAt,
        remainingSeconds = res.remainingSeconds,
        scriptVersion = res.scriptVersion,
        announcement = res.announcement,
        signature = res.signature,
    }
    return true, self.session
end

function VoltX:heartbeat()
    if not self.session or not self.session.sessionToken then
        return false, "No active session."
    end
    local status, res = self:_post("/api/v1/heartbeat", {
        sessionToken = self.session.sessionToken,
        hwid = self.session.hwid,
    })
    if status ~= 200 or not res.valid then
        self.session = nil
        return false, res.message or "Session revoked."
    end
    return true, res
end

function VoltX:loadScript(loaderToken)
    if not self.session or not self.session.sessionToken then
        return false, "Authenticate before calling loadScript()."
    end
    local status, res = self:_post("/api/v1/execute/" .. tostring(loaderToken), {
        sessionToken = self.session.sessionToken,
        hwid = self.session.hwid,
    })
    if status ~= 200 or not res.code then
        return false, res.message or ("Script delivery failed (HTTP " .. tostring(status) .. ")")
    end
    local loader = loadstring or load
    local chunk, compileErr = loader(res.code)
    if not chunk then
        return false, "Script compile error: " .. tostring(compileErr)
    end
    return true, chunk, res
end

function VoltX:resetHwid(licenseKey)
    local status, res = self:_post("/api/v1/hwid-reset", { key = tostring(licenseKey or "") })
    if status ~= 200 or not res.ok then
        return false, res.message or ("HWID reset failed (HTTP " .. tostring(status) .. ")")
    end
    return true, res.message
end

return VoltX
