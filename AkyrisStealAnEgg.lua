--[[
    Akyris Steal an Egg — v1.0
    Roblox executor script for "Steal an Egg" style games, built on the
    Akyris Hub UI framework (https://github.com/XxDEMONxX-lab/Akyris-UI).

    Features
      • Auto Steal loop (walk or teleport, grab, carry, deposit)
      • Auto Hatch / Auto Sell / Auto Claim side tasks
      • Egg radar, egg ESP (billboard + highlight), target list
      • Player ESP, WalkSpeed, JumpPower, Infinite Jump, Noclip
      • Anti-AFK, Fullbright / No Fog, Rejoin, Server Hop
      • Akyris Settings tab (64 themes, JSON configs, keybinds) + Changelog

    Everything that touches the game world is name/prompt driven, so the
    detection filters in the Eggs tab can be tuned for the exact game build.
]]

--[[
    Akyris UI is loaded from its official repository:
        https://github.com/XxDEMONxX-lab/Akyris-UI

    Raw, jsDelivr and readable-build mirrors are derived from this descriptor, so
    the library always tracks the repository's main branch.
]]
local UI_LIBRARY = {
    Owner = "XxDEMONxX-lab",
    Repo = "Akyris-UI",
    Branch = "main",
    Bundle = "AkyrisUI.min.lua",
    Readable = "AkyrisUI.lua",
}
UI_LIBRARY.Url = string.format("https://github.com/%s/%s", UI_LIBRARY.Owner, UI_LIBRARY.Repo)

local function uiSources()
    local owner, repo, branch = UI_LIBRARY.Owner, UI_LIBRARY.Repo, UI_LIBRARY.Branch
    local sources = {}
    for _, file in ipairs({ UI_LIBRARY.Bundle, UI_LIBRARY.Readable }) do
        table.insert(sources, string.format("https://raw.githubusercontent.com/%s/%s/%s/%s", owner, repo, branch, file))
        table.insert(sources, string.format("https://cdn.jsdelivr.net/gh/%s/%s@%s/%s", owner, repo, branch, file))
    end
    return sources
end

local function httpGet(url)
    local ok, body = pcall(function()
        return game:HttpGet(url, true)
    end)
    if ok and type(body) == "string" and #body > 0 then
        return body
    end
    local req = request or http_request or (type(syn) == "table" and syn.request) or (type(fluxus) == "table" and fluxus.request)
    if type(req) == "function" then
        local rOk, res = pcall(req, { Url = url, Method = "GET" })
        if rOk and type(res) == "table" and type(res.Body) == "string" and #res.Body > 0 then
            return res.Body
        end
    end
    return nil
end

local function loadAkyris()
    local errors = {}
    for _, url in ipairs(uiSources()) do
        local source = httpGet(url)
        if source then
            local chunk, compileErr = loadstring(source)
            if type(chunk) == "function" then
                local ok, lib = pcall(chunk)
                if ok and type(lib) == "table" and type(lib.CreateWindow) == "function" then
                    return lib, url
                end
                table.insert(errors, "not an Akyris UI build: " .. url)
            else
                table.insert(errors, "compile error: " .. url .. " -> " .. tostring(compileErr))
            end
        else
            table.insert(errors, "download failed: " .. url)
        end
    end
    error(string.format(
        "[Akyris Steal an Egg] Could not load Akyris UI from %s\n%s",
        UI_LIBRARY.Url,
        table.concat(errors, "\n")
    ), 0)
end

local Akyris, AkyrisSource = loadAkyris()
local AkyrisVersion = tostring(Akyris.Version or "1.0")

local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local UserInputService = game:GetService("UserInputService")
local Lighting = game:GetService("Lighting")
local TeleportService = game:GetService("TeleportService")
local HttpService = game:GetService("HttpService")
local VirtualUser = game:GetService("VirtualUser")

local LocalPlayer = Players.LocalPlayer
assert(LocalPlayer, "[Akyris Steal an Egg] Run this from the client.")

--------------------------------------------------------------------------------
-- SESSION / STATE
--------------------------------------------------------------------------------

local genv = (getgenv and getgenv()) or _G
if type(genv.__AKYRIS_STEAL_AN_EGG) == "table" and type(genv.__AKYRIS_STEAL_AN_EGG.Stop) == "function" then
    pcall(genv.__AKYRIS_STEAL_AN_EGG.Stop)
end

local Session = { Alive = true }

local State = {
    Running = false,
    Status = "Idle",
    Carried = false,
    Grabs = 0,
    Steals = 0,
    StartedAt = os.clock(),
    LastScan = 0,
    Eggs = {},
    EggLabels = {},
    Cooldowns = {},
    NextHatch = 0,
    NextSell = 0,
    NextClaim = 0,
}

local Defaults = {
    Egg = "egg",
    Deposit = "base,deposit,drop,place,store,nest",
    Hatch = "hatch,open,crack",
    Sell = "sell",
    Claim = "claim,reward,collect,daily",
}

local Flags = {}
local UiRefs = {}

local function getFlag(name, default)
    local value = Akyris.Flags and Akyris.Flags[name]
    if value == nil then
        value = Flags[name]
    end
    if value == nil then
        return default
    end
    return value
end

local function getNumber(name, default)
    local value = tonumber(getFlag(name, default))
    if value == nil then
        return default
    end
    return value
end

local function getBool(name, default)
    local value = getFlag(name, default)
    if value == nil then
        return default
    end
    return value == true
end

local function getColor(name, default)
    local value = getFlag(name, nil)
    if typeof(value) == "Color3" then
        return value
    end
    if type(value) == "table" and typeof(value.color) == "Color3" then
        return value.color
    end
    return default
end

local function getAlpha(name, default)
    local value = getFlag(name, nil)
    if type(value) == "table" and tonumber(value.alpha) then
        return tonumber(value.alpha)
    end
    return default
end

--------------------------------------------------------------------------------
-- GENERIC HELPERS
--------------------------------------------------------------------------------

local function getCharacter()
    return LocalPlayer.Character
end

local function getHumanoid()
    local char = LocalPlayer.Character
    return char and char:FindFirstChildOfClass("Humanoid")
end

local function getRoot()
    local char = LocalPlayer.Character
    if not char then
        return nil
    end
    return char:FindFirstChild("HumanoidRootPart") or char.PrimaryPart
end

local function notify(title, content, kind, duration)
    if UiRefs.Window then
        pcall(function()
            UiRefs.Window:Notify({
                Title = title,
                Content = content,
                Type = kind or "info",
                Duration = duration or 3.5,
            })
        end)
    end
end

local function setStatus(text, tag)
    State.Status = text
    if UiRefs.StatusCard then
        UiRefs.StatusCard:Set(text, tag or "LIVE")
    end
end

local function parseList(text)
    local list = {}
    for token in string.gmatch(tostring(text or ""), "[^,]+") do
        token = string.lower((string.gsub(token, "^%s*(.-)%s*$", "%1")))
        if token ~= "" then
            table.insert(list, token)
        end
    end
    return list
end

local function matchesAny(name, tokens)
    if #tokens == 0 then
        return true
    end
    local lower = string.lower(tostring(name or ""))
    for _, token in ipairs(tokens) do
        if string.find(lower, token, 1, true) then
            return true
        end
    end
    return false
end

local function formatDuration(seconds)
    seconds = math.max(0, math.floor(seconds))
    local hours = math.floor(seconds / 3600)
    local minutes = math.floor((seconds % 3600) / 60)
    local secs = seconds % 60
    if hours > 0 then
        return string.format("%dh %02dm", hours, minutes)
    end
    return string.format("%02d:%02d", minutes, secs)
end

local function objectPosition(object)
    if not object then
        return nil
    end
    if object:IsA("BasePart") then
        return object.Position
    end
    if object:IsA("Model") then
        local ok, box = pcall(function()
            return object:GetBoundingBox()
        end)
        if ok and box then
            return box.Position
        end
        local okPivot, pivot = pcall(function()
            return object:GetPivot()
        end)
        if okPivot and pivot then
            return pivot.Position
        end
    end
    return nil
end

local function anchorPart(object)
    if not object then
        return nil
    end
    if object:IsA("BasePart") then
        return object
    end
    if object:IsA("Model") then
        local primary = object.PrimaryPart
        if primary then
            return primary
        end
        return object:FindFirstChildWhichIsA("BasePart", true)
    end
    return nil
end

--------------------------------------------------------------------------------
-- WORLD SCANNING
--------------------------------------------------------------------------------

local function eggTokens()
    return parseList(getFlag("EggFilter", Defaults.Egg))
end

local snapshotCache, snapshotTime = nil, 0

-- One workspace walk is shared by the egg scan and the prompt scan.
local function workspaceSnapshot()
    if snapshotCache and os.clock() - snapshotTime < 2 then
        return snapshotCache
    end
    snapshotCache = workspace:GetDescendants()
    snapshotTime = os.clock()
    return snapshotCache
end

local function scanEggs()
    local tokens = eggTokens()
    local exclude = { "eggplant" }
    local character = getCharacter()
    local matched = {}
    local results = {}

    for _, object in ipairs(workspaceSnapshot()) do
        if object:IsA("Model") or object:IsA("BasePart") then
            if matchesAny(object.Name, tokens) and not matchesAny(object.Name, exclude) then
                local insideCharacter = false
                local ancestor = object.Parent
                while ancestor and ancestor ~= workspace do
                    if ancestor == character then
                        insideCharacter = true
                        break
                    end
                    ancestor = ancestor.Parent
                end

                if not insideCharacter then
                    local duplicate = false
                    local parent = object.Parent
                    while parent and parent ~= workspace do
                        if matched[parent] then
                            duplicate = true
                            break
                        end
                        parent = parent.Parent
                    end

                    if not duplicate then
                        local position = objectPosition(object)
                        if position then
                            matched[object] = true
                            table.insert(results, {
                                Object = object,
                                Position = position,
                                Name = object.Name,
                            })
                        end
                    end
                end
            end
        end
    end

    return results
end

local function refreshEggCache(force)
    if not force and os.clock() - State.LastScan < 2.5 then
        return State.Eggs
    end
    State.LastScan = os.clock()
    if force then
        snapshotTime = 0
    end
    local ok, eggs = pcall(scanEggs)
    if ok and type(eggs) == "table" then
        State.Eggs = eggs
    end
    return State.Eggs
end

local promptCache, promptCacheTime = nil, 0

local function allPrompts()
    if promptCache and os.clock() - promptCacheTime < 2 and snapshotTime <= promptCacheTime then
        return promptCache
    end
    local list = {}
    for _, object in ipairs(workspaceSnapshot()) do
        if object:IsA("ProximityPrompt") and object.Enabled then
            table.insert(list, object)
        end
    end
    promptCache = list
    promptCacheTime = os.clock()
    return list
end

local function findPrompt(tokens, maxDistance)
    local root = getRoot()
    if not root then
        return nil
    end
    local best, bestDistance
    for _, prompt in ipairs(allPrompts()) do
        local target = prompt.Parent
        if target and (matchesAny(prompt.Name, tokens) or matchesAny(target.Name, tokens)) then
            local position = objectPosition(target)
            if position then
                local distance = (position - root.Position).Magnitude
                if (not maxDistance or distance <= maxDistance) and (not bestDistance or distance < bestDistance) then
                    best = { Prompt = prompt, Object = target, Position = position }
                    bestDistance = distance
                end
            end
        end
    end
    return best, bestDistance
end

local function findPromptIn(object)
    if not object then
        return nil
    end
    if object:IsA("ProximityPrompt") and object.Enabled then
        return object
    end
    for _, child in ipairs(object:GetDescendants()) do
        if child:IsA("ProximityPrompt") and child.Enabled then
            return child
        end
    end
    return nil
end

local function findDetectorIn(object)
    if not object then
        return nil
    end
    if object:IsA("ClickDetector") then
        return object
    end
    for _, child in ipairs(object:GetDescendants()) do
        if child:IsA("ClickDetector") then
            return child
        end
    end
    return nil
end

local function firePrompt(prompt)
    if not prompt or not prompt.Parent then
        return false
    end
    if type(fireproximityprompt) == "function" then
        local ok = pcall(fireproximityprompt, prompt)
        if ok then
            task.wait(0.15)
            return true
        end
    end
    local held = pcall(function()
        prompt:InputHoldBegin()
        task.wait(math.max(0.05, tonumber(prompt.HoldDuration) or 0.2) + 0.05)
        prompt:InputHoldEnd()
    end)
    task.wait(0.15)
    return held
end

local function fireDetector(detector)
    if not detector or not detector.Parent then
        return false
    end
    if type(fireclickdetector) == "function" then
        local ok = pcall(fireclickdetector, detector)
        if ok then
            return true
        end
    end
    return false
end

--------------------------------------------------------------------------------
-- MOVEMENT
--------------------------------------------------------------------------------

local function teleportTo(position)
    local root = getRoot()
    if not root or not position then
        return false
    end
    local ok = pcall(function()
        root.CFrame = CFrame.new(position + Vector3.new(0, 4, 0))
    end)
    task.wait(0.25)
    return ok
end

local function walkTo(position, timeout)
    local humanoid = getHumanoid()
    local root = getRoot()
    if not humanoid or not root then
        return false
    end
    humanoid:MoveTo(position)
    local started = os.clock()
    while os.clock() - started < (timeout or 12) do
        if not Session.Alive or not State.Running then
            return false
        end
        local currentRoot = getRoot()
        if not currentRoot then
            return false
        end
        if (currentRoot.Position - position).Magnitude <= 5 then
            humanoid:MoveTo(currentRoot.Position)
            return true
        end
        task.wait(0.08)
        humanoid:MoveTo(position)
    end
    return false
end

local function travelTo(position, timeout)
    if not position then
        return false
    end
    if string.lower(tostring(getFlag("StealMethod", "Walk"))) == "teleport" then
        return teleportTo(position)
    end
    return walkTo(position, timeout)
end

--------------------------------------------------------------------------------
-- CARRY / STEAL ENGINE
--------------------------------------------------------------------------------

local function isCarryingEgg()
    local character = getCharacter()
    if not character then
        return false
    end
    local tokens = eggTokens()
    for _, object in ipairs(character:GetDescendants()) do
        if object:IsA("Model") or object:IsA("BasePart") or object:IsA("Tool") then
            if matchesAny(object.Name, tokens) then
                return true
            end
        end
    end
    return false
end

local function eggDistance(egg)
    local root = getRoot()
    if not root or not egg then
        return 0
    end
    return (egg.Position - root.Position).Magnitude
end

local function nearestEgg(maxRange)
    refreshEggCache(false)
    local now = os.clock()
    local best, bestDistance
    for _, egg in ipairs(State.Eggs) do
        local cooldown = State.Cooldowns[egg.Object]
        if not cooldown or cooldown <= now then
            local distance = eggDistance(egg)
            if distance <= maxRange and (not bestDistance or distance < bestDistance) then
                best = egg
                bestDistance = distance
            end
        end
    end
    return best, bestDistance
end

local function runSideTask()
    local now = os.clock()

    if getBool("AutoHatch", false) and now >= State.NextHatch then
        State.NextHatch = now + getNumber("HatchDelay", 2)
        local target = findPrompt(parseList(getFlag("HatchFilter", Defaults.Hatch)), 60)
        if target then
            setStatus("Hatching eggs", "HATCH")
            travelTo(target.Position, 8)
            firePrompt(target.Prompt)
            task.wait(0.3)
            return true
        end
    end

    if getBool("AutoSell", false) and now >= State.NextSell then
        State.NextSell = now + getNumber("SellDelay", 5)
        local target = findPrompt(parseList(getFlag("SellFilter", Defaults.Sell)), 60)
        if target then
            setStatus("Selling eggs", "SELL")
            travelTo(target.Position, 8)
            firePrompt(target.Prompt)
            task.wait(0.3)
            return true
        end
    end

    if getBool("AutoClaim", false) and now >= State.NextClaim then
        State.NextClaim = now + getNumber("ClaimDelay", 10)
        local target = findPrompt(parseList(getFlag("ClaimFilter", Defaults.Claim)), 60)
        if target then
            setStatus("Claiming rewards", "CLAIM")
            travelTo(target.Position, 8)
            firePrompt(target.Prompt)
            task.wait(0.3)
            return true
        end
    end

    return false
end

local function depositCarriedEgg()
    local range = getNumber("StealRange", 150)
    local target = findPrompt(parseList(getFlag("DepositFilter", Defaults.Deposit)), range * 4)
    if not target then
        setStatus("No deposit point found", "WAIT")
        return false
    end

    setStatus("Depositing egg", "MOVE")
    travelTo(target.Position, 15)
    firePrompt(target.Prompt)
    task.wait(0.4)

    if not isCarryingEgg() then
        State.Steals += 1
        setStatus("Egg deposited", "OK")
        return true
    end

    setStatus("Deposit failed", "RETRY")
    return false
end

local function stealStep()
    if not State.Running then
        return
    end

    if runSideTask() then
        return
    end

    local range = getNumber("StealRange", 150)

    if isCarryingEgg() then
        State.Carried = true
        if not getBool("AutoDeposit", true) then
            setStatus("Carrying egg (deposit off)", "HOLD")
            task.wait(0.6)
            return
        end
        depositCarriedEgg()
        task.wait(getNumber("StealDelay", 0.5))
        return
    end

    State.Carried = false
    setStatus("Scanning for eggs", "SCAN")

    local egg, distance = nearestEgg(range)
    if not egg then
        refreshEggCache(true)
        egg, distance = nearestEgg(range)
    end
    if not egg then
        setStatus("No egg within range", "WAIT")
        task.wait(1)
        return
    end

    setStatus(string.format("Stealing %s (%.0fm)", egg.Name, distance), "MOVE")
    if not travelTo(egg.Position, 15) then
        State.Cooldowns[egg.Object] = os.clock() + 3
        setStatus("Egg unreachable — skipping", "RETRY")
        task.wait(0.3)
        return
    end

    local prompt = findPromptIn(egg.Object)
    if prompt then
        firePrompt(prompt)
    else
        local detector = findDetectorIn(egg.Object)
        if detector then
            fireDetector(detector)
        else
            local nearby = findPrompt({}, 25)
            if nearby then
                firePrompt(nearby.Prompt)
            end
        end
    end

    task.wait(0.35)

    if isCarryingEgg() then
        State.Grabs += 1
        setStatus("Egg grabbed", "OK")
    else
        State.Cooldowns[egg.Object] = os.clock() + 2
        setStatus("Grab failed", "RETRY")
    end

    task.wait(getNumber("StealDelay", 0.5))
end

--------------------------------------------------------------------------------
-- ESP
--------------------------------------------------------------------------------

local Esp = {
    Gui = nil,
    Highlights = nil,
    EggObjects = {},
    PlayerObjects = {},
}

local function ensureEspContainers()
    if not Esp.Gui or not Esp.Gui.Parent then
        local gui = Instance.new("ScreenGui")
        gui.Name = "AkyrisStealEggESP"
        gui.ResetOnSpawn = false
        gui.IgnoreGuiInset = true
        gui.DisplayOrder = 50
        local parent = (gethui and gethui()) or LocalPlayer:FindFirstChildOfClass("PlayerGui")
        if not parent then
            return false
        end
        gui.Parent = parent
        Esp.Gui = gui
    end
    if not Esp.Highlights or not Esp.Highlights.Parent then
        local folder = Instance.new("Folder")
        folder.Name = "AkyrisStealEggHighlights"
        folder.Parent = workspace
        Esp.Highlights = folder
    end
    return true
end

local function createBillboard(adornee, color, textSize)
    local billboard = Instance.new("BillboardGui")
    billboard.Name = "AkyrisESP"
    billboard.Adornee = adornee
    billboard.Size = UDim2.fromOffset(200, 30)
    billboard.StudsOffsetWorldSpace = Vector3.new(0, 2.5, 0)
    billboard.AlwaysOnTop = true
    billboard.MaxDistance = 1000
    billboard.Parent = Esp.Gui

    local label = Instance.new("TextLabel")
    label.BackgroundTransparency = 1
    label.Size = UDim2.fromScale(1, 1)
    label.Font = Enum.Font.GothamBold
    label.TextSize = textSize or 13
    label.TextColor3 = color
    label.TextStrokeTransparency = 0.3
    label.Text = ""
    label.Parent = billboard

    return billboard, label
end

local function createHighlight(adornee, color, alpha)
    local highlight = Instance.new("Highlight")
    highlight.Name = "AkyrisESP"
    highlight.Adornee = adornee
    highlight.FillColor = color
    highlight.FillTransparency = 1 - alpha
    highlight.OutlineColor = color
    highlight.OutlineTransparency = 0
    highlight.DepthMode = Enum.HighlightDepthMode.AlwaysOnTop
    highlight.Parent = Esp.Highlights
    return highlight
end

local function destroyEntry(entry)
    if not entry then
        return
    end
    for _, instance in ipairs(entry) do
        pcall(function()
            instance:Destroy()
        end)
    end
end

local function clearRegistry(registry)
    for key, entry in pairs(registry) do
        destroyEntry(entry)
        registry[key] = nil
    end
end

local function espStyle()
    return tostring(getFlag("EspStyle", "Both"))
end

local function readColor(picker, flagName, defaultColor)
    if picker then
        local ok, color = pcall(function()
            return (picker:Get())
        end)
        if ok and typeof(color) == "Color3" then
            return color
        end
    end
    return getColor(flagName, defaultColor)
end

local function readAlpha(picker, flagName, defaultAlpha)
    if picker and picker.GetAlpha then
        local ok, alpha = pcall(function()
            return picker:GetAlpha()
        end)
        if ok and tonumber(alpha) then
            return tonumber(alpha)
        end
    end
    return getAlpha(flagName, defaultAlpha)
end

local function refreshEggEsp()
    if not getBool("EggESP", false) then
        clearRegistry(Esp.EggObjects)
        return
    end
    if not ensureEspContainers() then
        return
    end

    local style = espStyle()
    local color = readColor(UiRefs.EggColorPicker, "EggESPColor", Color3.fromRGB(255, 196, 61))
    local alpha = readAlpha(UiRefs.EggColorPicker, "EggESPColor", 0.25)
    local maxDistance = getNumber("EspMaxDistance", 500)
    local seen = {}

    for _, egg in ipairs(State.Eggs) do
        local part = anchorPart(egg.Object)
        local distance = eggDistance(egg)
        if part and distance <= maxDistance then
            seen[part] = true
            local entry = Esp.EggObjects[part]
            if entry and entry.Style ~= style then
                destroyEntry(entry)
                entry = nil
                Esp.EggObjects[part] = nil
            end
            if not entry then
                entry = { Style = style }
                if style == "Billboard" or style == "Both" then
                    local billboard, label = createBillboard(part, color, 13)
                    entry.Label = label
                    table.insert(entry, billboard)
                end
                if style == "Highlight" or style == "Both" then
                    local highlight = createHighlight(egg.Object, color, alpha)
                    entry.Highlight = highlight
                    table.insert(entry, highlight)
                end
                Esp.EggObjects[part] = entry
            end

            if entry.Label then
                entry.Label.Text = string.format("%s  [%dm]", egg.Name, math.floor(distance))
                entry.Label.TextColor3 = color
            end
            if entry.Highlight then
                entry.Highlight.FillColor = color
                entry.Highlight.OutlineColor = color
                entry.Highlight.FillTransparency = 1 - alpha
            end
        end
    end

    for part, entry in pairs(Esp.EggObjects) do
        if not seen[part] then
            destroyEntry(entry)
            Esp.EggObjects[part] = nil
        end
    end
end

local function refreshPlayerEsp()
    if not getBool("PlayerESP", false) then
        clearRegistry(Esp.PlayerObjects)
        return
    end
    if not ensureEspContainers() then
        return
    end

    local color = readColor(UiRefs.PlayerColorPicker, "PlayerESPColor", Color3.fromRGB(56, 189, 248))
    local root = getRoot()
    local seen = {}

    for _, player in ipairs(Players:GetPlayers()) do
        if player ~= LocalPlayer then
            local character = player.Character
            local head = character and (character:FindFirstChild("Head") or character:FindFirstChild("HumanoidRootPart"))
            if character and head then
                seen[character] = true
                local entry = Esp.PlayerObjects[character]
                if not entry then
                    entry = {}
                    local billboard, label = createBillboard(head, color, 13)
                    label.Text = player.Name
                    entry.Label = label
                    table.insert(entry, billboard)

                    local highlight = createHighlight(character, color, 0.2)
                    entry.Highlight = highlight
                    table.insert(entry, highlight)

                    Esp.PlayerObjects[character] = entry
                end

                local distance = root and math.floor((head.Position - root.Position).Magnitude) or 0
                if entry.Label then
                    entry.Label.Text = string.format("%s  [%dm]", player.Name, distance)
                    entry.Label.TextColor3 = color
                end
                if entry.Highlight then
                    entry.Highlight.FillColor = color
                    entry.Highlight.OutlineColor = color
                end
            end
        end
    end

    for character, entry in pairs(Esp.PlayerObjects) do
        if not seen[character] or not character.Parent then
            destroyEntry(entry)
            Esp.PlayerObjects[character] = nil
        end
    end
end

--------------------------------------------------------------------------------
-- PLAYER / WORLD FEATURES
--------------------------------------------------------------------------------

local LightingBackup = nil

local function setFullbright(enabled)
    if enabled and not LightingBackup then
        LightingBackup = {
            Brightness = Lighting.Brightness,
            Ambient = Lighting.Ambient,
            OutdoorAmbient = Lighting.OutdoorAmbient,
            ClockTime = Lighting.ClockTime,
            GlobalShadows = Lighting.GlobalShadows,
            FogEnd = Lighting.FogEnd,
        }
        Lighting.Brightness = 3
        Lighting.Ambient = Color3.fromRGB(190, 190, 190)
        Lighting.OutdoorAmbient = Color3.fromRGB(190, 190, 190)
        Lighting.ClockTime = 14
        Lighting.GlobalShadows = false
    elseif not enabled and LightingBackup then
        for property, value in pairs(LightingBackup) do
            pcall(function()
                Lighting[property] = value
            end)
        end
        LightingBackup = nil
    end
end

local function setNoFog(enabled)
    if enabled then
        pcall(function()
            Lighting.FogEnd = 100000
            Lighting.FogStart = 0
        end)
    else
        pcall(function()
            Lighting.FogEnd = 1000
            Lighting.FogStart = 0
        end)
    end
end

local function applyMovement()
    local humanoid = getHumanoid()
    if not humanoid then
        return
    end

    if getBool("SpeedEnabled", false) then
        local speed = getNumber("WalkSpeed", 32)
        if humanoid.WalkSpeed ~= speed then
            humanoid.WalkSpeed = speed
        end
    end

    if getBool("JumpEnabled", false) then
        local power = getNumber("JumpPower", 60)
        pcall(function()
            humanoid.UseJumpPower = true
        end)
        if humanoid.JumpPower ~= power then
            humanoid.JumpPower = power
        end
    end
end

local function applyNoclip()
    if not getBool("Noclip", false) then
        return
    end
    local character = getCharacter()
    if not character then
        return
    end
    for _, part in ipairs(character:GetDescendants()) do
        if part:IsA("BasePart") and part.CanCollide then
            part.CanCollide = false
        end
    end
end

local function fetchServerList()
    local url = string.format(
        "https://games.roblox.com/v1/games/%d/servers/Public?limit=100&sortOrder=Asc",
        game.PlaceId
    )
    local body = httpGet(url)
    if not body then
        return {}
    end
    local ok, decoded = pcall(function()
        return HttpService:JSONDecode(body)
    end)
    if not ok or type(decoded) ~= "table" then
        return {}
    end
    return decoded.data or {}
end

local function joinServer(jobId)
    local ok, err = pcall(function()
        TeleportService:TeleportToPlaceInstance(game.PlaceId, jobId, LocalPlayer)
    end)
    if not ok then
        notify("Server Hop", "Teleport failed: " .. tostring(err), "error", 4)
    end
end

local function serverHop()
    setStatus("Finding a server", "HOP")
    local servers = fetchServerList()
    for _, server in ipairs(servers) do
        if server.id and server.id ~= game.JobId and (tonumber(server.playing) or 0) < (tonumber(server.maxPlayers) or 0) then
            joinServer(server.id)
            return
        end
    end
    notify("Server Hop", "No other server with free slots was found.", "warning", 4)
end

local function rejoin()
    local ok = pcall(function()
        TeleportService:TeleportToPlaceInstance(game.PlaceId, game.JobId, LocalPlayer)
    end)
    if not ok then
        notify("Rejoin", "Rejoin failed — try again from the Roblox menu.", "error", 4)
    end
end

local function copyJobId()
    if type(setclipboard) == "function" then
        pcall(setclipboard, game.JobId)
        notify("Job ID", "Copied to clipboard.", "success", 3)
    else
        notify("Job ID", tostring(game.JobId), "info", 5)
    end
end

--------------------------------------------------------------------------------
-- AUTOMATION CONTROL
--------------------------------------------------------------------------------

local function startAutoSteal()
    if State.Running then
        return
    end
    State.Running = true
    State.StartedAt = os.clock()
    setStatus("Starting", "RUN")
    if UiRefs.AutoStealToggle then
        UiRefs.AutoStealToggle:Set(true, true)
    end
    notify("Akyris Steal an Egg", "Auto Steal <b>started</b>.", "success", 3)
end

local function stopAutoSteal()
    if not State.Running then
        return
    end
    State.Running = false
    setStatus("Stopped", "IDLE")
    if UiRefs.AutoStealToggle then
        UiRefs.AutoStealToggle:Set(false, true)
    end
    local humanoid = getHumanoid()
    local root = getRoot()
    if humanoid and root then
        humanoid:MoveTo(root.Position)
    end
    notify("Akyris Steal an Egg", "Auto Steal <b>stopped</b>.", "warning", 3)
end

local function teleportToNearestEgg()
    refreshEggCache(true)
    local egg = nearestEgg(getNumber("StealRange", 150)) or State.Eggs[1]
    if not egg then
        notify("Egg Radar", "No eggs detected in this world.", "warning", 3)
        return
    end
    if teleportTo(egg.Position) then
        notify("Egg Radar", "Teleported to <b>" .. egg.Name .. "</b>.", "success", 3)
    else
        notify("Egg Radar", "Teleport failed.", "error", 3)
    end
end

local function teleportToSelectedEgg()
    local label = tostring(getFlag("EggTarget", "None"))
    local egg = State.EggLabels[label]
    if not egg then
        notify("Egg Radar", "Pick an egg from the list first, then press Refresh.", "warning", 3)
        return
    end
    if teleportTo(egg.Position) then
        notify("Egg Radar", "Teleported to <b>" .. egg.Name .. "</b>.", "success", 3)
    end
end

local function refreshEggList()
    refreshEggCache(true)
    local labels = {}
    local map = {}
    for _, egg in ipairs(State.Eggs) do
        local label = string.format("%s  [%dm]", egg.Name, math.floor(eggDistance(egg)))
        local unique = label
        local index = 2
        while map[unique] do
            unique = string.format("%s (%d)", label, index)
            index += 1
        end
        map[unique] = egg
        table.insert(labels, unique)
    end
    table.sort(labels)
    if #labels == 0 then
        labels = { "No eggs found" }
    end
    State.EggLabels = map
    if UiRefs.EggDropdown then
        UiRefs.EggDropdown:Refresh(labels, true)
    end
    if UiRefs.EggCountCard then
        UiRefs.EggCountCard:Set(tostring(#State.Eggs), "LIVE")
    end
end

local function rescanWorld()
    refreshEggCache(true)
    refreshEggList()
    notify("Egg Radar", string.format("Scan complete — <b>%d</b> eggs found.", #State.Eggs), "info", 3)
end

--------------------------------------------------------------------------------
-- WINDOW
--------------------------------------------------------------------------------

local Window = Akyris:CreateWindow({
    Name = "Akyris Steal an Egg",
    Subtitle = "v1.0 · Akyris UI v" .. AkyrisVersion,
    Theme = "Obsidian Glass",
    Size = Vector2.new(820, 540),
    ToggleKey = Enum.KeyCode.RightShift,
    Watermark = true,
    KeybindHUD = true,
    Blur = true,
    AmbientGlow = true,
    ConfigFolder = "AkyrisStealAnEgg",
    Loader = {
        Enabled = true,
        Title = "Akyris Steal an Egg",
        Subtitle = "v1.0 · Akyris UI v" .. AkyrisVersion,
        StepDelay = 0.22,
        Steps = {
            "Loading Akyris UI from " .. UI_LIBRARY.Url,
            "Scanning world for eggs...",
            "Wiring automation modules...",
            "Ready.",
        },
    },
})

if not Window then
    return
end

UiRefs.Window = Window

--------------------------------------------------------------------------------
-- DASHBOARD
--------------------------------------------------------------------------------

Window:AddCategory("Main")

local DashTab = Window:AddTab({
    Name = "Dashboard",
    Icon = "dashboard",
    Title = "Akyris Steal an Egg",
    Description = "Auto steal, carry and deposit eggs. Ctrl+K searches, « collapses the sidebar.",
    Badge = "v1.0",
})

local SessionSec = DashTab:AddSection({ Name = "Session", Side = "Left" })
UiRefs.StatusCard = SessionSec:AddStatCard({
    Name = "Status",
    Value = "Idle",
    Delta = "IDLE",
    Icon = "clock",
})
UiRefs.EggCountCard = SessionSec:AddStatCard({
    Name = "Eggs In World",
    Value = "0",
    Delta = "LIVE",
    Icon = "diamond",
})
UiRefs.StealCard = SessionSec:AddStatCard({
    Name = "Eggs Stolen",
    Value = "0",
    Delta = "+0",
    Icon = "crown",
})
UiRefs.RuntimeCard = SessionSec:AddStatCard({
    Name = "Session Runtime",
    Value = "00:00",
    Delta = "LIVE",
    Icon = "time",
})
UiRefs.GoalBar = SessionSec:AddProgressBar({
    Name = "Session Goal",
    Value = 0,
    Max = 50,
    ShowPercent = true,
    Tooltip = "Eggs stolen toward the goal set in the Steal tab",
})

local QuickSec = DashTab:AddSection({ Name = "Quick Actions", Side = "Right" })
QuickSec:AddButton({
    Name = "Start Auto Steal",
    Description = "Begins the steal → carry → deposit loop",
    Style = "primary",
    Icon = "play",
    Callback = startAutoSteal,
})
QuickSec:AddButton({
    Name = "Stop Auto Steal",
    Style = "danger",
    Icon = "pause",
    Callback = stopAutoSteal,
})
QuickSec:AddButton({
    Name = "Teleport To Nearest Egg",
    Icon = "target",
    Callback = teleportToNearestEgg,
})
QuickSec:AddButton({
    Name = "Rescan World",
    Icon = "refresh",
    Callback = rescanWorld,
})
QuickSec:AddButton({
    Name = "Send Test Notification",
    Icon = "bell",
    Callback = function()
        notify("Akyris Steal an Egg", "Interface is responsive.", "success", 3)
    end,
})
QuickSec:AddLabel({
    Text = "Akyris UI v" .. AkyrisVersion,
    Icon = "link",
    CopyText = UI_LIBRARY.Url,
    Tooltip = "Loaded from " .. tostring(AkyrisSource),
})

--------------------------------------------------------------------------------
-- STEAL TAB
--------------------------------------------------------------------------------

local StealTab = Window:AddTab({
    Name = "Steal",
    Icon = "target",
    Title = "Steal Automation",
    Description = "Grab eggs, carry them home, deposit — then repeat.",
})

local AutoSec = StealTab:AddSection({ Name = "Automation", Side = "Left" })
UiRefs.AutoStealToggle = AutoSec:AddToggle({
    Name = "Auto Steal",
    Description = "Full steal loop with automatic deposit",
    Default = false,
    Flag = "AutoSteal",
    Tooltip = "Walks/teleports to the nearest egg, grabs it and deposits it",
    Callback = function(enabled)
        Flags.AutoSteal = enabled
        if enabled then
            startAutoSteal()
        else
            stopAutoSteal()
        end
    end,
})
UiRefs.AutoStealToggle:AddKeybind({ Default = Enum.KeyCode.None, Mode = "Toggle", Flag = "AutoStealKey" })

AutoSec:AddToggle({
    Name = "Auto Deposit",
    Description = "Carry the egg to the nearest deposit point",
    Default = true,
    Flag = "AutoDeposit",
    Callback = function(enabled)
        Flags.AutoDeposit = enabled
    end,
})
AutoSec:AddSegmented({
    Name = "Travel Method",
    Options = { "Walk", "Teleport" },
    Default = "Walk",
    Flag = "StealMethod",
    Tooltip = "Teleport is faster but can be reverted by server anti-cheat",
})
AutoSec:AddSlider({
    Name = "Steal Range",
    Min = 20,
    Max = 600,
    Increment = 10,
    Default = 150,
    Suffix = " m",
    Flag = "StealRange",
})
AutoSec:AddSlider({
    Name = "Steal Delay",
    Min = 0.1,
    Max = 3,
    Increment = 0.1,
    Default = 0.5,
    Suffix = " s",
    Flag = "StealDelay",
})
AutoSec:AddSlider({
    Name = "Session Goal",
    Min = 10,
    Max = 500,
    Increment = 10,
    Default = 50,
    Suffix = " eggs",
    Flag = "SessionGoal",
})

local SideSec = StealTab:AddSection({ Name = "Secondary Tasks", Side = "Right" })
SideSec:AddToggle({
    Name = "Auto Hatch",
    Description = "Fires the nearest hatch/open prompt",
    Default = false,
    Flag = "AutoHatch",
    Callback = function(enabled)
        Flags.AutoHatch = enabled
    end,
})
SideSec:AddSlider({
    Name = "Hatch Delay",
    Min = 0.5,
    Max = 15,
    Increment = 0.5,
    Default = 2,
    Suffix = " s",
    Flag = "HatchDelay",
    DependsOn = { Flag = "AutoHatch", Value = true },
})
SideSec:AddToggle({
    Name = "Auto Sell",
    Description = "Fires the nearest sell prompt",
    Default = false,
    Flag = "AutoSell",
    Callback = function(enabled)
        Flags.AutoSell = enabled
    end,
})
SideSec:AddSlider({
    Name = "Sell Delay",
    Min = 1,
    Max = 60,
    Increment = 1,
    Default = 5,
    Suffix = " s",
    Flag = "SellDelay",
    DependsOn = { Flag = "AutoSell", Value = true },
})
SideSec:AddToggle({
    Name = "Auto Claim",
    Description = "Fires the nearest claim/reward prompt",
    Default = false,
    Flag = "AutoClaim",
    Callback = function(enabled)
        Flags.AutoClaim = enabled
    end,
})
SideSec:AddSlider({
    Name = "Claim Delay",
    Min = 2,
    Max = 120,
    Increment = 1,
    Default = 10,
    Suffix = " s",
    Flag = "ClaimDelay",
    DependsOn = { Flag = "AutoClaim", Value = true },
})

--------------------------------------------------------------------------------
-- EGGS TAB
--------------------------------------------------------------------------------

local EggsTab = Window:AddTab({
    Name = "Eggs",
    Icon = "diamond",
    Title = "Egg Radar & ESP",
    Description = "Live egg list, teleports, filters and world highlights.",
})

local RadarSec = EggsTab:AddSection({ Name = "Egg Radar", Side = "Left" })
RadarSec:AddParagraph({
    Title = "Detected Eggs",
    Content = "The radar rescans the workspace every few seconds and lists every object whose name matches the egg filter.",
})
UiRefs.EggDropdown = RadarSec:AddDropdown({
    Name = "Egg Targets",
    Options = { "None" },
    Default = "None",
    Flag = "EggTarget",
    Tooltip = "Refreshed from the live world scan",
})
RadarSec:AddButton({
    Name = "Refresh Egg List",
    Icon = "refresh",
    Callback = refreshEggList,
})
RadarSec:AddButton({
    Name = "Teleport To Selected Egg",
    Style = "primary",
    Icon = "target",
    Callback = teleportToSelectedEgg,
})

local FilterSec = EggsTab:AddSection({ Name = "Detection Filters", Side = "Left" })
FilterSec:AddParagraph({
    Title = "Name Matching",
    Content = "Comma separated keywords matched against object and prompt names. Tune these if the game uses different labels.",
})
FilterSec:AddInput({
    Name = "Egg Filter",
    Default = Defaults.Egg,
    Placeholder = "egg",
    Flag = "EggFilter",
})
FilterSec:AddInput({
    Name = "Deposit Filter",
    Default = Defaults.Deposit,
    Placeholder = "base,deposit,drop",
    Flag = "DepositFilter",
})
FilterSec:AddInput({
    Name = "Hatch Filter",
    Default = Defaults.Hatch,
    Placeholder = "hatch,open,crack",
    Flag = "HatchFilter",
})
FilterSec:AddInput({
    Name = "Sell Filter",
    Default = Defaults.Sell,
    Placeholder = "sell",
    Flag = "SellFilter",
})
FilterSec:AddInput({
    Name = "Claim Filter",
    Default = Defaults.Claim,
    Placeholder = "claim,reward",
    Flag = "ClaimFilter",
})

local EspSec = EggsTab:AddSection({ Name = "Egg ESP", Side = "Right" })
UiRefs.EggEspToggle = EspSec:AddToggle({
    Name = "Egg ESP",
    Description = "Highlights every detected egg",
    Default = true,
    Flag = "EggESP",
    Callback = function(enabled)
        Flags.EggESP = enabled
        if not enabled then
            clearRegistry(Esp.EggObjects)
        end
    end,
})
UiRefs.EggEspToggle:AddKeybind({ Default = Enum.KeyCode.E, Mode = "Toggle", Flag = "EggESPKey" })
UiRefs.EggColorPicker = EspSec:AddColorPicker({
    Name = "Egg Highlight Color",
    Default = Color3.fromRGB(255, 196, 61),
    Alpha = true,
    DefaultAlpha = 0.25,
    Flag = "EggESPColor",
})
EspSec:AddSegmented({
    Name = "Render Style",
    Options = { "Both", "Billboard", "Highlight" },
    Default = "Both",
    Flag = "EspStyle",
    Callback = function()
        clearRegistry(Esp.EggObjects)
    end,
})
EspSec:AddSlider({
    Name = "Max ESP Distance",
    Min = 50,
    Max = 2000,
    Increment = 50,
    Default = 500,
    Suffix = " m",
    Flag = "EspMaxDistance",
})

--------------------------------------------------------------------------------
-- PLAYER TAB
--------------------------------------------------------------------------------

local PlayerTab = Window:AddTab({
    Name = "Player",
    Icon = "player",
    Title = "Player & Visuals",
    Description = "Movement tuning, player ESP and environment tweaks.",
})

local MoveSec = PlayerTab:AddSection({ Name = "Movement", Side = "Left" })
local SpeedToggle = MoveSec:AddToggle({
    Name = "Custom Walk Speed",
    Default = false,
    Flag = "SpeedEnabled",
    Callback = function(enabled)
        Flags.SpeedEnabled = enabled
    end,
})
SpeedToggle:AddKeybind({ Default = Enum.KeyCode.None, Mode = "Toggle", Flag = "SpeedKey" })
MoveSec:AddSlider({
    Name = "Walk Speed",
    Min = 16,
    Max = 250,
    Increment = 1,
    Default = 40,
    Suffix = " ws",
    Flag = "WalkSpeed",
    DependsOn = { Flag = "SpeedEnabled", Value = true },
})
MoveSec:AddToggle({
    Name = "Custom Jump Power",
    Default = false,
    Flag = "JumpEnabled",
    Callback = function(enabled)
        Flags.JumpEnabled = enabled
    end,
})
MoveSec:AddSlider({
    Name = "Jump Power",
    Min = 50,
    Max = 400,
    Increment = 5,
    Default = 80,
    Suffix = " jp",
    Flag = "JumpPower",
    DependsOn = { Flag = "JumpEnabled", Value = true },
})
MoveSec:AddToggle({
    Name = "Infinite Jump",
    Default = false,
    Flag = "InfJump",
    Callback = function(enabled)
        Flags.InfJump = enabled
    end,
})
MoveSec:AddToggle({
    Name = "Noclip",
    Description = "Walk through walls and props",
    Default = false,
    Flag = "Noclip",
    Callback = function(enabled)
        Flags.Noclip = enabled
    end,
})
MoveSec:AddToggle({
    Name = "Anti-AFK",
    Default = true,
    Flag = "AntiAFK",
    Callback = function(enabled)
        Flags.AntiAFK = enabled
    end,
})

local VisualSec = PlayerTab:AddSection({ Name = "Visuals & Session", Side = "Right" })
VisualSec:AddToggle({
    Name = "Player ESP",
    Description = "Name, distance and highlight for other players",
    Default = false,
    Flag = "PlayerESP",
    Callback = function(enabled)
        Flags.PlayerESP = enabled
        if not enabled then
            clearRegistry(Esp.PlayerObjects)
        end
    end,
})
UiRefs.PlayerColorPicker = VisualSec:AddColorPicker({
    Name = "Player ESP Color",
    Default = Color3.fromRGB(56, 189, 248),
    Alpha = true,
    DefaultAlpha = 0.2,
    Flag = "PlayerESPColor",
})
VisualSec:AddToggle({
    Name = "Fullbright",
    Default = false,
    Flag = "Fullbright",
    Callback = function(enabled)
        Flags.Fullbright = enabled
        setFullbright(enabled)
    end,
})
VisualSec:AddToggle({
    Name = "No Fog",
    Default = false,
    Flag = "NoFog",
    Callback = function(enabled)
        Flags.NoFog = enabled
        setNoFog(enabled)
    end,
})
VisualSec:AddButton({
    Name = "Rejoin Server",
    Icon = "refresh",
    Callback = rejoin,
})
VisualSec:AddButton({
    Name = "Server Hop",
    Icon = "world",
    Callback = serverHop,
})
VisualSec:AddButton({
    Name = "Copy Job ID",
    Icon = "copy",
    Callback = copyJobId,
})

--------------------------------------------------------------------------------
-- SYSTEM TABS
--------------------------------------------------------------------------------

Window:AddCategory("System")
Window:AddSettingsTab("Settings")
Window:AddChangelogTab({
    {
        Version = "v1.0",
        Date = "Release",
        Badge = "LATEST",
        Notes = {
            "Auto Steal loop: scan → travel → grab → carry → deposit",
            "Walk and teleport travel modes with configurable range and delay",
            "Auto Hatch, Auto Sell and Auto Claim prompt tasks",
            "Egg radar with live target list and one-click teleport",
            "Egg ESP billboards and highlights with colour, style and distance options",
            "Player ESP, WalkSpeed, JumpPower, Infinite Jump and Noclip",
            "Anti-AFK, Fullbright, No Fog, Rejoin, Server Hop and Job ID copy",
            "Akyris theme presets, JSON config manager and keybind HUD",
            "Akyris UI v" .. AkyrisVersion .. " loaded from " .. UI_LIBRARY.Url,
        },
    },
})

Window:LoadAutoConfig()

-- Config values load silently, so re-apply the features that are not driven by a loop.
if getBool("Fullbright", false) then
    setFullbright(true)
end
if getBool("NoFog", false) then
    setNoFog(true)
end
if getBool("AutoSteal", false) then
    startAutoSteal()
end

--------------------------------------------------------------------------------
-- LOOPS
--------------------------------------------------------------------------------

local function stealLoop()
    while Session.Alive do
        if State.Running then
            local ok, err = pcall(stealStep)
            if not ok then
                setStatus("Error: " .. tostring(err), "ERROR")
                task.wait(1)
            end
        else
            task.wait(0.2)
        end
    end
end

local function maintenanceLoop()
    while Session.Alive do
        pcall(applyMovement)
        task.wait(0.2)
    end
end

local function statsLoop()
    while Session.Alive do
        local ok = pcall(function()
            refreshEggCache(false)
            if UiRefs.EggCountCard then
                UiRefs.EggCountCard:Set(tostring(#State.Eggs), State.Carried and "CARRY" or "LIVE")
            end
            if UiRefs.StealCard then
                UiRefs.StealCard:Set(tostring(State.Steals), "+" .. tostring(State.Grabs))
            end
            if UiRefs.RuntimeCard then
                UiRefs.RuntimeCard:Set(formatDuration(os.clock() - State.StartedAt), State.Running and "RUN" or "IDLE")
            end
            if UiRefs.GoalBar then
                UiRefs.GoalBar:Set(State.Steals, getNumber("SessionGoal", 50))
            end
        end)
        if not ok then
            -- keep the loop alive if a UI call fails mid-rebuild
        end
        task.wait(1)
    end
end

local function espLoop()
    while Session.Alive do
        pcall(refreshEggEsp)
        pcall(refreshPlayerEsp)
        task.wait(0.35)
    end
end

UserInputService.JumpRequest:Connect(function()
    if not getBool("InfJump", false) then
        return
    end
    local humanoid = getHumanoid()
    if humanoid then
        humanoid:ChangeState(Enum.HumanoidStateType.Jumping)
    end
end)

LocalPlayer.Idled:Connect(function()
    if not getBool("AntiAFK", true) then
        return
    end
    pcall(function()
        VirtualUser:CaptureController()
        VirtualUser:ClickButton1(Vector2.new(0, 0))
    end)
end)

RunService.Stepped:Connect(function()
    if Session.Alive then
        pcall(applyNoclip)
    end
end)

genv.__AKYRIS_STEAL_AN_EGG = {
    Stop = function()
        Session.Alive = false
        State.Running = false
        clearRegistry(Esp.EggObjects)
        clearRegistry(Esp.PlayerObjects)
        setFullbright(false)
        if UiRefs.Window then
            pcall(function()
                UiRefs.Window:Destroy()
            end)
        end
    end,
    State = State,
    Flags = Flags,
}

task.spawn(stealLoop)
task.spawn(maintenanceLoop)
task.spawn(statsLoop)
task.spawn(espLoop)

refreshEggCache(true)
refreshEggList()

Window:Notify({
    Title = "Akyris Steal an Egg",
    Content = "Akyris UI v" .. AkyrisVersion .. " loaded. Press <b>RightShift</b> to toggle, <b>Ctrl+K</b> to search.",
    Type = "success",
    Duration = 4,
})
