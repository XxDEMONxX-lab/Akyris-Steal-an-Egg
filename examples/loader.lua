-- =========================================================
-- Volt X Auth System — Example Luau Loader Usage
-- Replace BASE_URL, APP_ID, LOADER_TOKEN, and script_key
-- with values from your Volt X Admin Console.
-- =========================================================

local BASE_URL = "http://localhost:8080"
local APP_ID = "vx_app_replace_me"
local LOADER_TOKEN = "ldr_replace_me"
local LICENSE_KEY = script_key or "VOLTX-XXXX-XXXX-XXXX-XXXX"

local VoltX = loadstring(game:HttpGet(BASE_URL .. "/sdk/voltx.lua"))()

local client = VoltX.new({
    baseUrl = BASE_URL,
    appId = APP_ID,
})

local ok, sessionOrErr = client:authenticate(LICENSE_KEY)
if not ok then
    warn("[Volt X] Authentication failed: " .. tostring(sessionOrErr))
    return
end

print("[Volt X] Welcome! Tier:", sessionOrErr.tier)

local loaded, chunkOrErr, meta = client:loadScript(LOADER_TOKEN)
if not loaded then
    warn("[Volt X] Failed to load script: " .. tostring(chunkOrErr))
    return
end

print(string.format("[Volt X] Running %s v%s", meta.name, meta.version))
_G.__VOLTX_SESSION = sessionOrErr

-- Keep session alive and enforce remote pause/ban revocation
task.spawn(function()
    while true do
        task.wait(120)
        local alive, reason = client:heartbeat()
        if not alive then
            warn("[Volt X] Session terminated: " .. tostring(reason))
            break
        end
    end
end)

return chunkOrErr()
