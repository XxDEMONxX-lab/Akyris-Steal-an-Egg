--[[
    Volt X Auth System — Official Lua / Luau Client SDK v2.5.0
    Features:
      - Pure-Lua SHA-256 & HMAC-SHA256 fallback (works even without crypt.hmac)
      - Challenge-nonce anti-replay handshake
      - Hardware ID (HWID) collection & binding
      - Encrypted script payload delivery via sessionToken
      - Server-side remote variables: client:getVars() / client:getVar(name)
      - Tamper reporting: client:reportTamper(reason)
      - Runtime session heartbeat & instant revocation detection
      - Compatible with Roblox/Luau executors & standalone Lua 5.1-5.4
]]

local VoltX = {}
VoltX.__index = VoltX

-- ---------------------------------------------------------------------------
-- Pure-Lua 32-bit Bitwise & SHA-256 / HMAC-SHA256 Engine
-- ---------------------------------------------------------------------------
local band, bor, bxor, bnot, rshift, lshift

if bit32 then
    band, bor, bxor, bnot, rshift, lshift =
        bit32.band, bit32.bor, bit32.bxor, bit32.bnot, bit32.rshift, bit32.lshift
elseif bit then
    band = function(a, b) return bit.band(a, b) % 4294967296 end
    bor = function(a, b) return bit.bor(a, b) % 4294967296 end
    bxor = function(a, b) return bit.bxor(a, b) % 4294967296 end
    bnot = function(a) return bit.bnot(a) % 4294967296 end
    rshift = function(a, n) return bit.rshift(a, n) % 4294967296 end
    lshift = function(a, n) return bit.lshift(a, n) % 4294967296 end
else
    -- Pure-arithmetic fallback for stock Lua 5.1 / 5.3 / 5.4
    local MOD = 2 ^ 32
    band = function(a, b)
        a, b = a % MOD, b % MOD
        local r, p = 0, 1
        while a > 0 and b > 0 do
            local ra, rb = a % 2, b % 2
            if ra == 1 and rb == 1 then r = r + p end
            a, b, p = (a - ra) / 2, (b - rb) / 2, p * 2
        end
        return r
    end
    bxor = function(a, b)
        a, b = a % MOD, b % MOD
        local r, p = 0, 1
        while a > 0 or b > 0 do
            local ra, rb = a % 2, b % 2
            if ra ~= rb then r = r + p end
            a, b, p = (a - ra) / 2, (b - rb) / 2, p * 2
        end
        return r
    end
    bor = function(a, b)
        a, b = a % MOD, b % MOD
        local r, p = 0, 1
        while a > 0 or b > 0 do
            local ra, rb = a % 2, b % 2
            if ra == 1 or rb == 1 then r = r + p end
            a, b, p = (a - ra) / 2, (b - rb) / 2, p * 2
        end
        return r
    end
    bnot = function(a) return (MOD - 1) - (a % MOD) end
    rshift = function(a, n) return math.floor((a % MOD) / (2 ^ n)) end
    lshift = function(a, n) return (a * (2 ^ n)) % MOD end
end

local function rrot(x, n)
    return bor(rshift(x, n), lshift(x, 32 - n))
end

local SHA256_K = {
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
}

local function sha256_bytes(msg)
    local h0, h1, h2, h3 = 0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a
    local h4, h5, h6, h7 = 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
    local MOD = 2 ^ 32
    local len = #msg
    local bitlen = len * 8
    local padlen = (56 - ((len + 1) % 64)) % 64
    msg = msg .. string.char(0x80) .. string.rep("\0", padlen)
    -- 64-bit big-endian length (high 32 bits 0 for messages < 512MB)
    local lenBytes = "\0\0\0\0" ..
        string.char(
            math.floor(bitlen / 16777216) % 256,
            math.floor(bitlen / 65536) % 256,
            math.floor(bitlen / 256) % 256,
            bitlen % 256
        )
    msg = msg .. lenBytes

    local w = {}
    for i = 1, #msg, 64 do
        for j = 0, 15 do
            local idx = i + j * 4
            local b1, b2, b3, b4 = string.byte(msg, idx, idx + 3)
            w[j + 1] = b1 * 16777216 + b2 * 65536 + b3 * 256 + b4
        end
        for j = 17, 64 do
            local s0 = bxor(bxor(rrot(w[j - 15], 7), rrot(w[j - 15], 18)), rshift(w[j - 15], 3))
            local s1 = bxor(bxor(rrot(w[j - 2], 17), rrot(w[j - 2], 19)), rshift(w[j - 2], 10))
            w[j] = (w[j - 16] + s0 + w[j - 7] + s1) % MOD
        end

        local a, b, c, d, e, f, g, h = h0, h1, h2, h3, h4, h5, h6, h7
        for j = 1, 64 do
            local S1 = bxor(bxor(rrot(e, 6), rrot(e, 11)), rrot(e, 25))
            local ch = bxor(band(e, f), band(bnot(e), g))
            local temp1 = (h + S1 + ch + SHA256_K[j] + w[j]) % MOD
            local S0 = bxor(bxor(rrot(a, 2), rrot(a, 13)), rrot(a, 22))
            local maj = bxor(bxor(band(a, b), band(a, c)), band(b, c))
            local temp2 = (S0 + maj) % MOD
            h = g; g = f; f = e; e = (d + temp1) % MOD
            d = c; c = b; b = a; a = (temp1 + temp2) % MOD
        end

        h0 = (h0 + a) % MOD; h1 = (h1 + b) % MOD
        h2 = (h2 + c) % MOD; h3 = (h3 + d) % MOD
        h4 = (h4 + e) % MOD; h5 = (h5 + f) % MOD
        h6 = (h6 + g) % MOD; h7 = (h7 + h) % MOD
    end

    local function toBytes(n)
        return string.char(
            math.floor(n / 16777216) % 256,
            math.floor(n / 65536) % 256,
            math.floor(n / 256) % 256,
            n % 256
        )
    end
    return toBytes(h0) .. toBytes(h1) .. toBytes(h2) .. toBytes(h3) ..
           toBytes(h4) .. toBytes(h5) .. toBytes(h6) .. toBytes(h7)
end

local function bytesToHex(b)
    return (b:gsub(".", function(c) return string.format("%02x", string.byte(c)) end))
end

local function sha256(msg)
    return bytesToHex(sha256_bytes(tostring(msg or "")))
end

local function hmacSha256(key, msg)
    key = tostring(key or "")
    msg = tostring(msg or "")
    if #key > 64 then key = sha256_bytes(key) end
    if #key < 64 then key = key .. string.rep("\0", 64 - #key) end
    local oPad, iPad = {}, {}
    for i = 1, 64 do
        local byte = string.byte(key, i)
        oPad[i] = string.char(bxor(byte, 0x5c))
        iPad[i] = string.char(bxor(byte, 0x36))
    end
    return bytesToHex(sha256_bytes(table.concat(oPad) .. sha256_bytes(table.concat(iPad) .. msg)))
end

VoltX.sha256 = sha256
VoltX.hmacSha256 = hmacSha256

-- ---------------------------------------------------------------------------
-- Environment Adapters
-- ---------------------------------------------------------------------------
local function defaultJsonEncode(tbl)
    local t = type(tbl)
    if t == "string" then
        return '"' .. tbl:gsub('\\', '\\\\'):gsub('"', '\\"'):gsub('\n', '\\n'):gsub('\r', '\\r') .. '"'
    elseif t == "number" or t == "boolean" then
        return tostring(tbl)
    elseif t == "table" then
        local isArray = (#tbl > 0)
        local parts = {}
        if isArray then
            for i = 1, #tbl do parts[i] = defaultJsonEncode(tbl[i]) end
            return "[" .. table.concat(parts, ",") .. "]"
        end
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
            local res = req({ Url = url, Method = method, Headers = headers, Body = body })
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
    local nativeHmac = (crypt and crypt.hmac and function(key, msg)
        return crypt.hmac(msg, key, "sha256")
    end) or nil

    local self = setmetatable({
        baseUrl = options.baseUrl:gsub("/+$", ""),
        appId = options.appId,
        appSecret = options.appSecret or "",
        http = options.http or detectHttpAdapter(),
        jsonEncode = options.jsonEncode or json.encode,
        jsonDecode = options.jsonDecode or json.decode,
        hwidFn = options.getHwid or detectHwid,
        hmacFn = options.hmacSha256 or nativeHmac or hmacSha256,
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
    if not okC then return false, challenge end

    local hwid = tostring(self.hwidFn() or "UNKNOWN-HWID")
    local payload = {
        appId = self.appId,
        key = key,
        hwid = hwid,
        nonce = challenge.nonce,
        timestamp = challenge.serverTime,
    }

    if self.appSecret ~= "" then
        local canonical = table.concat({
            self.appId,
            key,
            hwid,
            challenge.nonce,
            tostring(challenge.serverTime),
        }, "|")
        payload.signature = self.hmacFn(self.appSecret, canonical)
    elseif challenge.requireSignature then
        return false, "This project enforces HMAC-SHA256 signing. Provide options.appSecret."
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

function VoltX:getVars(names)
    if not self.session or not self.session.sessionToken then
        return false, "Authenticate before calling getVars()."
    end
    local status, res = self:_post("/api/v1/vars", {
        sessionToken = self.session.sessionToken,
        names = names,
    })
    if status ~= 200 or not res.ok then
        return false, res.message or "Failed to load remote variables."
    end
    return true, res.variables or {}
end

function VoltX:getVar(name)
    local ok, vars = self:getVars({ tostring(name) })
    if not ok then return false, vars end
    return true, vars[tostring(name)]
end

function VoltX:reportTamper(reason)
    return self:_post("/api/v1/tamper", {
        appId = self.appId,
        sessionToken = self.session and self.session.sessionToken or "",
        hwid = self.session and self.session.hwid or tostring(self.hwidFn() or ""),
        reason = tostring(reason or "client_integrity_check"),
    })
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
