--[[
    Akyris Steal an Egg — v2.0
    Client script for the Roblox game "Steal An Egg"
    (place 107778070777162 · universe 10563114921), built on the
    Akyris Hub UI framework (https://github.com/XxDEMONxX-lab/Akyris-UI).

    Game loop it automates
      • Stand on your treadmill to gain Speed
      • Run to the best biome your Speed unlocks and carry an egg out
      • Bring it home, plant it in your pen, hatch it into a pet
      • Equip the best pet, upgrade base and treadmill, repeat

    Features
      • Auto Farm (biome pick by Speed, egg pick by distance/rarity, carry, home, plant)
      • Auto Hatch, Auto Equip Best, Auto Treadmill, Auto Base/Treadmill upgrade
      • Egg radar with biome, rarity and distance; egg ESP + guard ESP
      • Player ESP, WalkSpeed, JumpPower, Infinite Jump, Noclip
      • Anti-AFK, Fullbright, No Fog, Rejoin, Server Hop, Job ID
      • Akyris Settings tab (themes, JSON configs, keybinds) + Changelog

    The game renames its remotes between place versions, so every endpoint is
    resolved at runtime across the known layouts and the Bridge panel in the
    Dashboard shows exactly what resolved.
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

--------------------------------------------------------------------------------
-- SERVICES
--------------------------------------------------------------------------------

local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local UserInputService = game:GetService("UserInputService")
local Lighting = game:GetService("Lighting")
local TeleportService = game:GetService("TeleportService")
local HttpService = game:GetService("HttpService")
local VirtualUser = game:GetService("VirtualUser")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local Workspace = game:GetService("Workspace")
local LocalPlayer = Players.LocalPlayer

local GAME = {
    PlaceId = 107778070777162,
    UniverseId = 10563114921,
    Name = "Steal An Egg",
}

--------------------------------------------------------------------------------
-- STATE
--------------------------------------------------------------------------------

local State = {
    Alive = true,
    StartedAt = os.clock(),
    Status = "Idle",
    Tag = "IDLE",
    Carrying = false,
    CarriedUid = nil,
    Stolen = 0,
    Placed = 0,
    Hatched = 0,
    Failed = 0,
    Eggs = {},
    LastScan = 0,
    FarmState = "Idle",
}

local Esp = {
    Eggs = {},
    Guards = {},
    Players = {},
    EggAlpha = 0.35,
    PlayerAlpha = 0.3,
}

local Farm = {
    Enabled = false,
}

local Treadmill = {
    Enabled = false,
    Active = false,
    LastEquip = 0,
}

local Bridge = {
    Modules = {},
    Endpoints = {},
    Notes = {},
}

--------------------------------------------------------------------------------
-- FLAGS
--------------------------------------------------------------------------------

local function getFlag(name, default)
    local value = Akyris and Akyris.Flags and Akyris.Flags[name]
    if value == nil then
        return default
    end
    return value
end

local function getBool(name, default)
    return getFlag(name, default) == true
end

local function getNumber(name, default)
    local value = getFlag(name, default)
    if type(value) == "number" then
        return value
    end
    local asNumber = tonumber(value)
    return asNumber or default
end

local function getColor(name, default)
    local value = getFlag(name, default)
    if typeof(value) == "Color3" then
        return value
    end
    return default
end

--------------------------------------------------------------------------------
-- HELPERS
--------------------------------------------------------------------------------

local function notify(title, content, kind, duration)
    if not Akyris or not Akyris.Notify then
        return
    end
    pcall(Akyris.Notify, Akyris, {
        Title = title,
        Content = content,
        Type = kind or "info",
        Duration = duration or 4,
    })
end

local function setStatus(text, tag)
    State.Status = text
    State.Tag = tag or "IDLE"
end

local function formatMoney(value)
    local number = tonumber(value) or 0
    local suffixes = { "", "K", "M", "B", "T", "Qa", "Qi" }
    local index = 1
    while math.abs(number) >= 1000 and index < #suffixes do
        number = number / 1000
        index = index + 1
    end
    if index == 1 then
        return tostring(math.floor(number))
    end
    return string.format("%.2f%s", number, suffixes[index])
end

local function formatDistance(studs)
    if not studs or studs == math.huge then
        return "--"
    end
    if studs >= 1000 then
        return string.format("%.1fk", studs / 1000)
    end
    return string.format("%dm", math.floor(studs))
end

local function getCharacter()
    return LocalPlayer and LocalPlayer.Character
end

local function getHumanoid()
    local character = getCharacter()
    return character and character:FindFirstChildOfClass("Humanoid")
end

local function getRoot()
    local character = getCharacter()
    if not character then
        return nil
    end
    return character:FindFirstChild("HumanoidRootPart")
end

local function copyText(text)
    if type(setclipboard) == "function" then
        pcall(setclipboard, text)
        return true
    end
    return false
end

--------------------------------------------------------------------------------
-- GAME BRIDGE
-- The game moved its client API between place versions. v445 flattened
-- ReplicatedStorage (Library.Client -> Client, Library.Shared -> Shared,
-- Directory -> Data) and replaced the flat Network module with Shared.Remotes,
-- a namespace table. Older versions keep the modules and the Network folder,
-- so everything below resolves both and falls back to prompts last.
--------------------------------------------------------------------------------

local function findChild(parent, name)
    if not parent then
        return nil
    end
    return parent:FindFirstChild(name)
end

local function awaitChild(parent, name, timeout)
    local child = findChild(parent, name)
    if child then
        return child
    end
    local ok, found = pcall(function()
        return parent:WaitForChild(name, timeout or 0.5)
    end)
    return ok and found or nil
end

local Roots = {}

local function resolveRoots()
    Roots.Client = awaitChild(ReplicatedStorage, "Client", 6)
    if not Roots.Client then
        local library = awaitChild(ReplicatedStorage, "Library", 4)
        Roots.Client = library and awaitChild(library, "Client", 2)
    end

    Roots.Shared = awaitChild(ReplicatedStorage, "Shared", 2)
    if not Roots.Shared then
        local library = findChild(ReplicatedStorage, "Library")
        Roots.Shared = library and findChild(library, "Shared")
    end

    Roots.Data = awaitChild(ReplicatedStorage, "Data", 2) or findChild(ReplicatedStorage, "Directory")
end

local function gameModule(rootName, ...)
    local node = Roots[rootName]
    for _, name in ipairs({ ... }) do
        if not node then
            return nil
        end
        node = findChild(node, name)
    end
    if not node then
        return nil
    end
    local ok, module = pcall(require, node)
    return ok and module or nil
end

resolveRoots()

local Remotes = gameModule("Shared", "Remotes")
local EggCmds = gameModule("Client", "EggState") or gameModule("Client", "EggCmds")
local SaveMod = gameModule("Shared", "Save")
local BasesDir = gameModule("Data", "Bases")
local TreadmillsDir = gameModule("Data", "Treadmills")
local AssetsModule = gameModule("Data", "Assets")
local AssetsDir = type(AssetsModule) == "table" and (AssetsModule.Directory or AssetsModule) or nil

Bridge.Modules.EggCmds = EggCmds ~= nil
Bridge.Modules.Save = SaveMod ~= nil
Bridge.Modules.Bases = BasesDir ~= nil
Bridge.Modules.Treadmills = TreadmillsDir ~= nil
Bridge.Modules.Assets = AssetsDir ~= nil
Bridge.Modules.Remotes = Remotes ~= nil

local function endpoint(path)
    local namespace, key = string.match(path, "^(.-)%.(.+)$")
    if not namespace then
        return nil
    end
    local group = Remotes and Remotes[namespace]
    if type(group) ~= "table" then
        return nil
    end
    local instance = group[key]
    if instance and (type(instance.InvokeServer) == "function" or type(instance.FireServer) == "function") then
        return instance
    end
    return nil
end

local ENDPOINTS = {
    Snapshot = { "EggWorld.AskFieldEggSnapshot", "EggWorld.RequestAreaEggSnapshot" },
    Carry = { "EggWorld.AskFieldEggCarry", "EggWorld.RequestAreaEggCarry" },
    Drop = { "EggWorld.AskFieldEggDrop", "EggWorld.RequestAreaEggDrop" },
    Place = { "EggWorld.AskPlaceEgg", "EggWorld.RequestPlaceEgg" },
    Hatch = { "EggWorld.AskHatch", "EggWorld.RequestHatchEgg" },
    FinishHatch = { "EggWorld.AskFinishHatch", "EggWorld.RequestCompleteHatchEgg" },
    EquipBest = { "Haul.WearBest", "Backpack.EquipBest" },
    TreadmillOn = { "Treadmill.AskWearStill" },
    TreadmillOff = { "Treadmill.AskDoff" },
    BaseUpgrade = { "Homestead.AskBaseTierRaise" },
    TreadmillUpgrade = { "Treadmill.AskTierRaise" },
}

local LEGACY_ENDPOINTS = {
    Carry = { "Eggs: RequestAreaEggCarry" },
    Place = { "Eggs: RequestPlaceEgg" },
    Hatch = { "Eggs: RequestHatchEgg" },
    FinishHatch = { "Eggs: RequestCompleteHatchEgg" },
    EquipBest = { "Backpack: EquipBest" },
}

local function legacyEndpoint(name)
    local network = findChild(ReplicatedStorage, "Network")
    if not network then
        return nil
    end
    for _, remoteName in ipairs(LEGACY_ENDPOINTS[name] or {}) do
        local instance = findChild(network, remoteName)
        if instance and type(instance.InvokeServer) == "function" then
            return instance
        end
    end
    return nil
end

local function resolveEndpoints()
    for name, paths in pairs(ENDPOINTS) do
        local resolved = nil
        for _, path in ipairs(paths) do
            resolved = endpoint(path)
            if resolved then
                Bridge.Endpoints[name] = path
                break
            end
        end
        if not resolved then
            resolved = legacyEndpoint(name)
            if resolved then
                Bridge.Endpoints[name] = "Network." .. name
            end
        end
    end
end

resolveEndpoints()

local function invokeEndpoint(name, ...)
    local instance = nil
    local path = Bridge.Endpoints[name]
    if path and not string.find(path, "^Network%.") then
        instance = endpoint(path)
    else
        instance = legacyEndpoint(name)
    end
    if not instance then
        return false
    end
    local ok, first, second = pcall(function(...)
        return instance:InvokeServer(...)
    end, ...)
    if not ok then
        return false
    end
    return first, second
end

local function fireEndpoint(name, ...)
    local path = Bridge.Endpoints[name]
    local instance = path and endpoint(path) or nil
    if not instance then
        return false
    end
    if type(instance.FireServer) ~= "function" then
        return false
    end
    local ok = pcall(function(...)
        instance:FireServer(...)
    end, ...)
    return ok
end

--------------------------------------------------------------------------------
-- EGG API
--------------------------------------------------------------------------------

local function eggSnapshot()
    local records = {}
    local result = invokeEndpoint("Snapshot")
    if type(result) ~= "table" then
        return records
    end
    local list = result.Records or result
    if type(list) ~= "table" then
        return records
    end
    for key, record in pairs(list) do
        if type(record) == "table" then
            local uid = record.Uid or record.UID or record.Id or (type(key) == "string" and key) or nil
            if uid then
                records[#records + 1] = {
                    uid = tostring(uid),
                    raw = record,
                    area = record.AreaId or record.Area or record.Biome,
                    nest = record.NestId or record.Nest,
                    category = record.AssetCategory or record.Category or record.AssetId,
                }
            end
        end
    end
    return records
end

local function eggCarry(uid, slotKey)
    local payload = { Uid = uid }
    if slotKey then
        payload.FirstAreaSlotKey = slotKey
    end
    local result = invokeEndpoint("Carry", payload)
    if result == true then
        return true
    end
    if EggCmds then
        for _, fn in ipairs({ "RequestCarryAreaEgg", "RequestCarryEgg", "CarryAreaEgg" }) do
            if type(EggCmds[fn]) == "function" then
                local ok, carried = pcall(EggCmds[fn], uid)
                if ok and carried == true then
                    return true
                end
            end
        end
    end
    return false
end

local function eggDrop()
    if invokeEndpoint("Drop", { Reason = "PlayerRequest" }) == true then
        return true
    end
    if EggCmds and type(EggCmds.RequestDropEgg) == "function" then
        local ok, dropped = pcall(EggCmds.RequestDropEgg)
        return ok and dropped == true
    end
    return false
end

local function eggPlace(uid, cframe, offset)
    local placed, reason = invokeEndpoint("Place", { Uid = uid, LocalCFrame = cframe })
    if placed == true then
        return true, nil
    end
    if EggCmds then
        if type(EggCmds.PlantEgg) == "function" then
            local ok, okPlaced, err = pcall(EggCmds.PlantEgg, uid, cframe)
            if ok and okPlaced == true then
                return true, nil
            end
            reason = ok and err or reason
        end
        if type(EggCmds.RequestPlaceEgg) == "function" then
            local ok, okPlaced = pcall(EggCmds.RequestPlaceEgg, uid, offset or CFrame.new(0, -0.5, 0))
            if ok and okPlaced == true then
                return true, nil
            end
        end
    end
    return false, reason
end

local function eggHatch(uid)
    if invokeEndpoint("Hatch", uid) == true then
        return true
    end
    if EggCmds then
        for _, fn in ipairs({ "RequestHatchEgg", "RequestHatch" }) do
            if type(EggCmds[fn]) == "function" then
                local ok, hatched = pcall(EggCmds[fn], uid)
                if ok and hatched == true then
                    return true
                end
            end
        end
    end
    return false
end

local function eggFinishHatch(uid)
    if invokeEndpoint("FinishHatch", uid) == true then
        return true
    end
    if EggCmds then
        for _, fn in ipairs({ "RequestCompleteHatchEgg", "RequestFinishHatch" }) do
            if type(EggCmds[fn]) == "function" then
                local ok, done = pcall(EggCmds[fn], uid)
                if ok and done == true then
                    return true
                end
            end
        end
    end
    return false
end

local function eggReady(uid)
    if EggCmds then
        for _, fn in ipairs({ "IsReadyToHatch", "IsLocalEggReady", "IsEggReady" }) do
            if type(EggCmds[fn]) == "function" then
                local ok, ready = pcall(EggCmds[fn], uid)
                if ok then
                    return ready == true
                end
            end
        end
    end
    return true
end

local function ownedEggs()
    local map = {}
    if not EggCmds then
        return map
    end

    local function absorb(records)
        if type(records) ~= "table" then
            return
        end
        for key, record in pairs(records) do
            if type(record) == "table" and record.Uid then
                map[tostring(record.Uid)] = record
            elseif type(key) == "string" then
                map[key] = record
            end
        end
    end

    if type(EggCmds.ReadOwnedEggs) == "function" then
        local ok, owners = pcall(EggCmds.ReadOwnedEggs)
        if ok and type(owners) == "table" then
            for _, entry in ipairs(owners) do
                if type(entry) == "table" and entry.OwnerUserId == LocalPlayer.UserId then
                    absorb(entry.Records)
                end
            end
        end
    end

    if next(map) == nil and type(EggCmds.GetOwnerRuntimeRecords) == "function" then
        local ok, records = pcall(EggCmds.GetOwnerRuntimeRecords, LocalPlayer.UserId)
        if ok then
            absorb(records)
        end
    end

    return map
end

local function equipBest()
    if invokeEndpoint("EquipBest") then
        return true
    end
    if EggCmds then
        for _, fn in ipairs({ "RequestEquipBest", "EquipBest" }) do
            if type(EggCmds[fn]) == "function" then
                local ok = pcall(EggCmds[fn])
                if ok then
                    return true
                end
            end
        end
    end
    return false
end

--------------------------------------------------------------------------------
-- WORLD
--------------------------------------------------------------------------------

local function eggContainer()
    return findChild(Workspace, "AreaEggSlotsClient")
        or findChild(Workspace, "AreaEggSlots")
        or findChild(Workspace, "EggSlots")
end

local function eggPosition(model)
    if not model then
        return nil
    end
    if model:IsA("BasePart") then
        return model.Position
    end
    local plane = findChild(model, "Plane")
    if plane and plane:IsA("BasePart") then
        return plane.Position
    end
    if model.PrimaryPart then
        return model.PrimaryPart.Position
    end
    local part = model:FindFirstChildWhichIsA("BasePart", true)
    return part and part.Position or nil
end

local function eggModels()
    local models = {}
    local container = eggContainer()
    if not container then
        return models
    end
    for _, child in ipairs(container:GetChildren()) do
        if child:IsA("Model") or child:IsA("BasePart") then
            models[child.Name] = child
        end
    end
    return models
end

local function guardAreas()
    local areas = {}
    local objects = findChild(Workspace, "__OBJECTS")
    local areaFolder = objects and findChild(objects, "Areas")
    local guardFolder = areaFolder and findChild(areaFolder, "GuardAreas")
    if not guardFolder then
        return areas
    end
    for _, area in ipairs(guardFolder:GetChildren()) do
        areas[area.Name] = area
    end
    return areas
end

local function areaCenter(area)
    if not area then
        return nil
    end
    local bounds = findChild(area, "Bounds")
    if bounds and bounds:IsA("BasePart") then
        return bounds.Position
    end
    local ok, pivot = pcall(function()
        return area:GetPivot().Position
    end)
    return ok and pivot or nil
end

local function areaGuard(area)
    if not area then
        return nil
    end
    return findChild(area, "Guard")
end

local function speedValue()
    local leaderstats = findChild(LocalPlayer, "leaderstats")
    local speed = leaderstats and findChild(leaderstats, "Speed")
    if speed and (speed:IsA("NumberValue") or speed:IsA("IntValue")) then
        return speed.Value
    end
    return 0
end

local BIOME_GATES = {
    ["Forest"] = 0,
    ["Lake"] = 900,
    ["Desert"] = 10000,
    ["Jungle"] = 40000,
    ["Snow"] = 170000,
    ["Volcano"] = 700000,
    ["Abyss Ocean"] = 2500000,
    ["Prehistoric"] = 17000000,
    ["Cosmic"] = 700000000,
    ["Cherry Blossom"] = 2500000000,
    ["Titan Temple"] = 7000000000,
    ["Enchanted Forest"] = 50000000000,
}

local function biomeGates()
    local gates = {}
    for name, area in pairs(guardAreas()) do
        local gate = BIOME_GATES[name]
        if gate == nil then
            for _, attribute in ipairs({ "SpeedRequired", "SpeedReq", "RequiredSpeed", "Speed" }) do
                local value = area:GetAttribute(attribute)
                if type(value) == "number" then
                    gate = value
                    break
                end
            end
        end
        gates[name] = gate or 0
    end
    if next(gates) == nil then
        for name, gate in pairs(BIOME_GATES) do
            gates[name] = gate
        end
    end
    return gates
end

local function myPlot()
    local plots = findChild(Workspace, "Plots")
    if not plots then
        return nil
    end
    local userId = tostring(LocalPlayer.UserId)
    for _, plot in ipairs(plots:GetChildren()) do
        local sign = findChild(plot, "PlotSign")
        local frame = sign and findChild(sign, "PlayerPlotSign")
        frame = frame and findChild(frame, "Frame")
        local icon = frame and findChild(frame, "PlayerIcon")
        if icon and icon:IsA("ImageLabel") and string.find(icon.Image or "", userId, 1, true) then
            return plot
        end
        local owner = plot:GetAttribute("Owner") or plot:GetAttribute("OwnerUserId")
        if tostring(owner) == userId then
            return plot
        end
    end
    return nil
end

local function plotCenter(plot)
    plot = plot or myPlot()
    if not plot then
        return nil
    end
    local center = findChild(plot, "CenterPoint")
    if center and center:IsA("BasePart") then
        return center.Position
    end
    local ok, pivot = pcall(function()
        return plot:GetPivot().Position
    end)
    return ok and pivot or nil
end

local function treadmillBottom(plot)
    plot = plot or myPlot()
    if not plot then
        return nil
    end
    local bottom = findChild(plot, "TreadmillBottom") or findChild(plot, "Treadmill")
    if bottom and bottom:IsA("BasePart") then
        return bottom
    end
    return nil
end

--------------------------------------------------------------------------------
-- PROMPTS (last-resort interaction path, same one the real client uses)
--------------------------------------------------------------------------------

local function fireProximityPrompt(prompt)
    if not prompt then
        return false
    end
    pcall(function()
        prompt.HoldDuration = 0
    end)
    if type(fireproximityprompt) == "function" then
        local ok = pcall(fireproximityprompt, prompt, 1)
        if not ok then
            ok = pcall(fireproximityprompt, prompt)
        end
        return ok
    end
    return false
end

local function nearestPrompt(action, maxDistance)
    local root = getRoot()
    if not root then
        return nil
    end
    local best, bestDistance = nil, nil
    for _, object in ipairs(Workspace:GetChildren()) do
        if object:IsA("BasePart") and (object.Name == "SmartPromptPart" or object.Name == "ProximityPrompt") then
            local distance = (object.Position - root.Position).Magnitude
            if distance <= (maxDistance or 40) and (not bestDistance or distance < bestDistance) then
                for _, child in ipairs(object:GetChildren()) do
                    if child:IsA("ProximityPrompt") and child.Enabled then
                        local actionText = string.lower(child.ActionText or "")
                        if action == nil or string.find(actionText, action, 1, true) then
                            best, bestDistance = child, distance
                        end
                    end
                end
            end
        end
    end
    return best
end

Bridge.Prompt = function(action)
    return fireProximityPrompt(nearestPrompt(action, 60))
end

local function formatDuration(seconds)
    local total = math.max(0, math.floor(seconds or 0))
    return string.format("%02d:%02d", math.floor(total / 60), total % 60)
end

--------------------------------------------------------------------------------
-- MOVEMENT
--------------------------------------------------------------------------------

local function teleportTo(position)
    local root = getRoot()
    if not root or not position then
        return false
    end
    pcall(function()
        root.CFrame = CFrame.new(position + Vector3.new(0, 4, 0))
    end)
    task.wait(0.15)
    return true
end

local function walkTo(position, timeout)
    local humanoid, root = getHumanoid(), getRoot()
    if not humanoid or not root or not position then
        return false
    end
    local deadline = os.clock() + (timeout or 12)
    humanoid:MoveTo(position)
    while os.clock() < deadline and State.Alive do
        local current = getRoot()
        if current and (current.Position - position).Magnitude <= 9 then
            humanoid:MoveTo(position)
            return true
        end
        humanoid:MoveTo(position)
        task.wait(0.15)
    end
    return false
end

local function travelTo(position, timeout)
    if not position then
        return false
    end
    if getFlag("TravelMode", "Teleport") == "Walk" then
        return walkTo(position, timeout)
    end
    return teleportTo(position)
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
        if part:IsA("BasePart") then
            part.CanCollide = false
        end
    end
end

local lightingState = nil
local fogState = nil

local function setFullbright(enabled)
    pcall(function()
        if enabled then
            if not lightingState then
                lightingState = {
                    Brightness = Lighting.Brightness,
                    ClockTime = Lighting.ClockTime,
                    GlobalShadows = Lighting.GlobalShadows,
                    OutdoorAmbient = Lighting.OutdoorAmbient,
                }
            end
            Lighting.Brightness = 3
            Lighting.ClockTime = 14
            Lighting.GlobalShadows = false
            Lighting.OutdoorAmbient = Color3.fromRGB(160, 160, 160)
        elseif lightingState then
            Lighting.Brightness = lightingState.Brightness
            Lighting.ClockTime = lightingState.ClockTime
            Lighting.GlobalShadows = lightingState.GlobalShadows
            Lighting.OutdoorAmbient = lightingState.OutdoorAmbient
            lightingState = nil
        end
    end)
end

local function setNoFog(enabled)
    pcall(function()
        if enabled then
            if not fogState then
                fogState = { Start = Lighting.FogStart, End = Lighting.FogEnd }
            end
            Lighting.FogStart = 100000
            Lighting.FogEnd = 100000
        elseif fogState then
            Lighting.FogStart = fogState.Start
            Lighting.FogEnd = fogState.End
            fogState = nil
        end
    end)
end

--------------------------------------------------------------------------------
-- ESP
--------------------------------------------------------------------------------

local espGui = nil

local function ensureEspGui()
    if espGui and espGui.Parent then
        return espGui
    end
    local gui = Instance.new("ScreenGui")
    gui.Name = "AkyrisStealAnEggESP"
    gui.ResetOnSpawn = false
    gui.IgnoreGuiInset = true
    gui.ZIndexBehavior = Enum.ZIndexBehavior.Sibling
    local ok = pcall(function()
        gui.Parent = game:GetService("CoreGui")
    end)
    if not ok or not gui.Parent then
        gui.Parent = LocalPlayer:WaitForChild("PlayerGui")
    end
    espGui = gui
    return gui
end

local function clearRegistry(registry)
    for key, entry in pairs(registry) do
        if entry.billboard then
            pcall(function()
                entry.billboard:Destroy()
            end)
        end
        if entry.highlight then
            pcall(function()
                entry.highlight:Destroy()
            end)
        end
        registry[key] = nil
    end
end

local function createBillboard(adornee, color, size)
    local billboard = Instance.new("BillboardGui")
    billboard.Name = "AkyrisEggESP"
    billboard.Adornee = adornee
    billboard.Size = UDim2.new(0, 220, 0, 42)
    billboard.StudsOffset = Vector3.new(0, 4, 0)
    billboard.AlwaysOnTop = true
    billboard.MaxDistance = getNumber("EspMaxDistance", 4000)
    billboard.Parent = ensureEspGui()

    local label = Instance.new("TextLabel")
    label.BackgroundTransparency = 1
    label.Size = UDim2.fromScale(1, 1)
    label.Font = Enum.Font.GothamBold
    label.TextSize = size or 14
    label.TextColor3 = color
    label.TextStrokeTransparency = 0.4
    label.Text = ""
    label.Parent = billboard

    return billboard, label
end

local function createHighlight(adornee, color, alpha)
    local highlight = Instance.new("Highlight")
    highlight.Name = "AkyrisEggHighlight"
    highlight.Adornee = adornee
    highlight.FillColor = color
    highlight.FillTransparency = 1 - (alpha or 0.35)
    highlight.OutlineColor = color
    highlight.OutlineTransparency = 0.15
    highlight.DepthMode = Enum.HighlightDepthMode.AlwaysOnTop
    highlight.Parent = ensureEspGui()
    return highlight
end

local function espStyle()
    return getFlag("EspStyle", "Both")
end

--------------------------------------------------------------------------------
-- EGG SCAN
--------------------------------------------------------------------------------

local function eggRarity(egg)
    local category = egg.category or (egg.raw and egg.raw.AssetCategory)
    local config = AssetsDir and category and AssetsDir[category]
    if type(config) == "table" then
        for _, field in ipairs({ "Rarity", "RarityName", "Tier", "RarityTier" }) do
            local value = config[field]
            if type(value) == "string" then
                return value
            end
        end
    end
    local raw = egg.raw
    if type(raw) == "table" then
        for _, field in ipairs({ "Rarity", "RarityName", "Tier" }) do
            if type(raw[field]) == "string" then
                return raw[field]
            end
        end
    end
    return nil
end

local function eggIncome(egg)
    local category = egg.category or (egg.raw and egg.raw.AssetCategory)
    local config = AssetsDir and category and AssetsDir[category]
    if type(config) == "table" then
        for _, field in ipairs({ "Income", "IncomePerSecond", "Value", "Price" }) do
            if type(config[field]) == "number" then
                return config[field]
            end
        end
    end
    return 0
end

local RARITY_RANK = {
    common = 1,
    uncommon = 2,
    rare = 3,
    epic = 4,
    legendary = 5,
    mythic = 6,
    divine = 7,
    secret = 8,
    celestial = 9,
    transcendent = 10,
    exclusive = 11,
}

local function rarityRank(egg)
    local rarity = eggRarity(egg)
    if not rarity then
        return 0
    end
    local lower = string.lower(rarity)
    for key, rank in pairs(RARITY_RANK) do
        if string.find(lower, key, 1, true) then
            return rank
        end
    end
    return 0
end

local function eggDisplayName(egg)
    local category = egg.category or (egg.raw and egg.raw.AssetCategory)
    local name = tostring(category or egg.uid or "Egg")
    return (string.gsub(name, "_", " "))
end

local function refreshEggs(force)
    if not force and os.clock() - State.LastScan < 1.5 then
        return State.Eggs
    end
    State.LastScan = os.clock()

    local list = {}
    local models = eggModels()
    local records = eggSnapshot()

    if #records > 0 then
        for _, record in ipairs(records) do
            local model = models[record.uid]
            table.insert(list, {
                uid = record.uid,
                raw = record.raw,
                area = record.area,
                category = record.category,
                model = model,
                position = eggPosition(model),
            })
        end
    else
        for uid, model in pairs(models) do
            table.insert(list, {
                uid = uid,
                model = model,
                position = eggPosition(model),
            })
        end
    end

    State.Eggs = list
    return list
end

local function eggDistance(egg)
    local root = getRoot()
    if not root or not egg.position or not root.Position then
        return math.huge
    end
    return (egg.position - root.Position).Magnitude
end

local function pickEgg(biomeName)
    local eggs = refreshEggs(false)
    local root = getRoot()
    if not root or #eggs == 0 then
        return nil
    end

    local area = biomeName and guardAreas()[biomeName] or nil
    local center = areaCenter(area)
    local radius = getNumber("BiomeRadius", 900)
    local pool = {}

    for _, egg in ipairs(eggs) do
        if egg.position then
            if center then
                if (egg.position - center).Magnitude <= radius then
                    table.insert(pool, egg)
                end
            else
                table.insert(pool, egg)
            end
        end
    end

    if #pool == 0 then
        pool = eggs
    end
    if #pool == 0 then
        return nil
    end

    local preference = getFlag("EggPreference", "Closest")
    table.sort(pool, function(a, b)
        if preference == "Rarest" then
            local rankA, rankB = rarityRank(a), rarityRank(b)
            if rankA ~= rankB then
                return rankA > rankB
            end
        elseif preference == "Richest" then
            local incomeA, incomeB = eggIncome(a), eggIncome(b)
            if incomeA ~= incomeB then
                return incomeA > incomeB
            end
        end
        return eggDistance(a) < eggDistance(b)
    end)

    return pool[1]
end

--------------------------------------------------------------------------------
-- FARM
--------------------------------------------------------------------------------

local function bestBiome()
    local chosen = getFlag("FarmBiome", "Auto")
    if chosen and chosen ~= "Auto" then
        return chosen
    end
    local speed = speedValue()
    local bestName, bestGate = nil, -1
    for name, gate in pairs(biomeGates()) do
        if gate <= speed and gate > bestGate then
            bestName, bestGate = name, gate
        end
    end
    return bestName
end

local function carrying()
    return State.Carrying == true
end

local function setCarrying(value, uid)
    State.Carrying = value == true
    State.CarriedUid = value and uid or nil
    State.CarrySince = value and os.clock() or nil
end

local function grabEgg(egg)
    if not egg then
        return false
    end

    local mode = getFlag("GrabMode", "Remote")
    if mode == "Prompt" then
        Bridge.Prompt("steal")
        task.wait(0.2)
        if carrying() then
            return true
        end
    end

    local slotKey = nil
    if egg.raw and egg.raw.AreaId and egg.raw.NestId then
        slotKey = tostring(egg.raw.AreaId) .. ":" .. tostring(egg.raw.NestId)
    end

    if eggCarry(egg.uid, slotKey) then
        setCarrying(true, egg.uid)
        return true
    end

    if Bridge.Prompt("steal") or Bridge.Prompt("carry") or Bridge.Prompt("grab") then
        task.wait(0.25)
        setCarrying(true, egg.uid)
        return true
    end

    return false
end

-- Pen-relative spot: the game places eggs relative to the plot origin, so a
-- small offset is what both the remote and the module expect.
local function placeSpot()
    local radius = getNumber("PlaceRadius", 16)
    local angle = math.random() * math.pi * 2
    local distance = math.random() * radius
    return CFrame.new(math.cos(angle) * distance, -0.5, math.sin(angle) * distance)
end

local function placedEggs()
    local placed = {}
    local renders = findChild(Workspace, "PlacedEggRenders")
    if not renders then
        return placed
    end
    local prefix = tostring(LocalPlayer.UserId) .. "_"
    for _, model in ipairs(renders:GetChildren()) do
        if string.find(model.Name, prefix, 1, true) == 1 then
            placed[string.sub(model.Name, #prefix + 1)] = true
        end
    end
    return placed
end

local function placeOwned()
    local center = plotCenter()
    if not center then
        return 0
    end
    local owned = ownedEggs()
    local placed = placedEggs()
    local count = 0
    for uid in pairs(owned) do
        if not placed[uid] and count < 12 then
            local cframe = placeSpot()
            local ok = eggPlace(uid, cframe, cframe)
            if ok then
                count = count + 1
                State.Placed = State.Placed + 1
            end
            task.wait(0.08)
        end
    end
    return count
end

local function hatchReady()
    local owned = ownedEggs()
    local hatched = 0
    for uid in pairs(owned) do
        if eggReady(uid) then
            if eggHatch(uid) then
                task.delay(0.4, function()
                    eggFinishHatch(uid)
                end)
                hatched = hatched + 1
                State.Hatched = State.Hatched + 1
            end
            task.wait(0.12)
        end
    end
    return hatched
end

local function farmStep()
    if carrying() then
        if not getBool("AutoPlace", true) then
            eggDrop()
            setCarrying(false)
            setStatus("Dropped egg (auto plant off)", "DROP")
            return
        end

        local center = plotCenter()
        if not center then
            setStatus("No plot found", "ERR")
            return
        end

        travelTo(center)
        local placed = placeOwned()
        if placed > 0 then
            setStatus("Planted " .. placed .. " egg(s)", "PLACE")
        end
        if getBool("AutoHatch", true) then
            hatchReady()
        end
        if getBool("AutoEquipBest", true) then
            equipBest()
        end

        if placed > 0 then
            setCarrying(false)
        elseif State.CarrySince and os.clock() - State.CarrySince > 10 then
            eggDrop()
            setCarrying(false)
            setStatus("Egg dropped after failed plant", "DROP")
        end
        State.FarmState = "Idle"
        return
    end

    local biome = bestBiome()
    local egg = pickEgg(biome)
    if not egg then
        setStatus("No eggs in reach", "IDLE")
        State.FarmState = "Idle"
        return
    end

    setStatus("Stealing " .. eggDisplayName(egg), "STEAL")
    State.FarmState = "Travel"
    travelTo(egg.position, 10)

    State.FarmState = "Grab"
    if grabEgg(egg) then
        State.Stolen = State.Stolen + 1
        State.FailStreak = 0
        setStatus("Carrying " .. eggDisplayName(egg), "CARRY")
    else
        State.FailStreak = (State.FailStreak or 0) + 1
        State.Failed = State.Failed + 1
        setStatus("Grab failed", "FAIL")
    end
end

local function farmLoop()
    while State.Alive do
        if Farm.Enabled then
            local ok, err = pcall(farmStep)
            if not ok then
                Bridge.Notes.LastError = tostring(err)
            end
            task.wait(getNumber("FarmDelay", 0.4))
        else
            task.wait(0.3)
        end
    end
end

local function startFarm()
    Farm.Enabled = true
    setStatus("Farming", "RUN")
end

local function stopFarm()
    Farm.Enabled = false
    setStatus("Idle", "IDLE")
end

--------------------------------------------------------------------------------
-- TREADMILL / UPGRADES
--------------------------------------------------------------------------------

local function treadmillTick()
    if Farm.Enabled then
        return
    end
    if not Treadmill.Enabled then
        if Treadmill.Active then
            invokeEndpoint("TreadmillOff")
            Treadmill.Active = false
        end
        return
    end

    local bottom = treadmillBottom()
    if not bottom then
        return
    end

    local root = getRoot()
    if not root then
        return
    end

    if (root.Position - bottom.Position).Magnitude > 8 then
        travelTo(bottom.Position, 8)
        return
    end

    if not Treadmill.Active and os.clock() - Treadmill.LastEquip > 1.5 then
        Treadmill.LastEquip = os.clock()
        if invokeEndpoint("TreadmillOn") == true then
            Treadmill.Active = true
            setStatus("Training on treadmill", "TRAIN")
        end
    end
end

local function saveData()
    if not SaveMod or type(SaveMod.Get) ~= "function" then
        return nil
    end
    local ok, save = pcall(SaveMod.Get, LocalPlayer, false)
    return ok and type(save) == "table" and save or nil
end

local function upgradeTick()
    local save = saveData()
    if not save then
        return
    end
    local money = tonumber(save.Money) or 0

    if getBool("AutoBaseUpgrade", false) and BasesDir then
        local level = tonumber(save.BaseUpgradeLevel) or 1
        local nextConfig = BasesDir.BASES and BasesDir.BASES[level + 1]
        if nextConfig and money >= (tonumber(nextConfig.Cost) or math.huge) then
            fireEndpoint("BaseUpgrade")
            setStatus("Base upgraded to Lv " .. tostring(level + 1), "UPGRADE")
        end
    end

    if getBool("AutoTreadmillUpgrade", false) and TreadmillsDir then
        local level = tonumber(save.TreadmillUpgradeLevel) or 1
        if type(TreadmillsDir.GetByUpgradeLevel) == "function" then
            local ok, nextConfig = pcall(TreadmillsDir.GetByUpgradeLevel, level + 1)
            if ok and type(nextConfig) == "table" and nextConfig._id then
                if money >= (tonumber(nextConfig.Price) or math.huge) then
                    if invokeEndpoint("TreadmillUpgrade", nextConfig._id) == true then
                        setStatus("Treadmill upgraded", "UPGRADE")
                    end
                end
            end
        end
    end
end

--------------------------------------------------------------------------------
-- ESP REFRESH
--------------------------------------------------------------------------------

local function refreshEggEsp()
    if not getBool("EggESP", false) then
        clearRegistry(Esp.Eggs)
        return
    end
    local eggs = refreshEggs(false)
    local style = espStyle()
    local color = getColor("EggESPColor", Color3.fromRGB(255, 196, 61))
    local maxDistance = getNumber("EspMaxDistance", 4000)
    local seen = {}

    for _, egg in ipairs(eggs) do
        local adornee = egg.model
        if adornee and adornee.Parent and eggDistance(egg) <= maxDistance then
            seen[egg.uid] = true
            local entry = Esp.Eggs[egg.uid]
            if not entry then
                entry = {}
                if style ~= "Highlight" then
                    entry.billboard, entry.label = createBillboard(adornee, color)
                end
                if style ~= "Billboard" then
                    entry.highlight = createHighlight(adornee, color, Esp.EggAlpha)
                end
                Esp.Eggs[egg.uid] = entry
            end
            if entry.billboard then
                entry.billboard.MaxDistance = maxDistance
            end
            if entry.label then
                local rarity = eggRarity(egg)
                local parts = { eggDisplayName(egg) }
                if rarity then
                    table.insert(parts, rarity)
                end
                if egg.area then
                    table.insert(parts, tostring(egg.area))
                end
                table.insert(parts, formatDistance(eggDistance(egg)))
                entry.label.Text = table.concat(parts, " · ")
            end
        end
    end

    for uid, entry in pairs(Esp.Eggs) do
        if not seen[uid] then
            if entry.billboard then
                entry.billboard:Destroy()
            end
            if entry.highlight then
                entry.highlight:Destroy()
            end
            Esp.Eggs[uid] = nil
        end
    end
end

local function refreshGuardEsp()
    if not getBool("GuardESP", false) then
        clearRegistry(Esp.Guards)
        return
    end
    local color = Color3.fromRGB(255, 80, 80)
    local seen = {}
    for name, area in pairs(guardAreas()) do
        local guard = areaGuard(area)
        if guard then
            seen[name] = true
            local entry = Esp.Guards[name]
            if not entry then
                local adornee = guard.PrimaryPart or guard:FindFirstChildWhichIsA("BasePart", true) or guard
                entry = { highlight = createHighlight(adornee, color, 0.4) }
                entry.billboard, entry.label = createBillboard(adornee, color, 13)
                entry.label.Text = "Guard · " .. name
                Esp.Guards[name] = entry
            end
        end
    end
    for name, entry in pairs(Esp.Guards) do
        if not seen[name] then
            if entry.billboard then
                entry.billboard:Destroy()
            end
            if entry.highlight then
                entry.highlight:Destroy()
            end
            Esp.Guards[name] = nil
        end
    end
end

local function refreshPlayerEsp()
    if not getBool("PlayerESP", false) then
        clearRegistry(Esp.Players)
        return
    end
    local color = getColor("PlayerESPColor", Color3.fromRGB(120, 200, 255))
    local seen = {}
    local root = getRoot()
    for _, player in ipairs(Players:GetPlayers()) do
        if player ~= LocalPlayer and player.Character then
            local head = player.Character:FindFirstChild("Head")
            local humanoid = player.Character:FindFirstChildOfClass("Humanoid")
            if head and humanoid and humanoid.Health > 0 then
                seen[player.Name] = true
                local entry = Esp.Players[player.Name]
                if not entry then
                    entry = {}
                    entry.billboard, entry.label = createBillboard(head, color, 13)
                    entry.highlight = createHighlight(player.Character, color, Esp.PlayerAlpha)
                    Esp.Players[player.Name] = entry
                end
                local distance = root and (head.Position - root.Position).Magnitude or 0
                entry.label.Text = player.Name .. " · " .. formatDistance(distance)
            end
        end
    end
    for name, entry in pairs(Esp.Players) do
        if not seen[name] then
            if entry.billboard then
                entry.billboard:Destroy()
            end
            if entry.highlight then
                entry.highlight:Destroy()
            end
            Esp.Players[name] = nil
        end
    end
end

local function espLoop()
    while State.Alive do
        pcall(refreshEggEsp)
        pcall(refreshGuardEsp)
        pcall(refreshPlayerEsp)
        task.wait(0.45)
    end
end


--------------------------------------------------------------------------------
-- WINDOW
--------------------------------------------------------------------------------

local UiRefs = {}
local EggIndex = {}
local eggOptions = { "None" }
local refreshEggList

local isTargetGame = game.PlaceId == GAME.PlaceId or game.GameId == GAME.UniverseId

local function bridgeReport()
    local lines = {}
    table.insert(lines, string.format("place %s · universe %s · %s",
        tostring(game.PlaceId), tostring(game.GameId), isTargetGame and GAME.Name or "unrecognised game"))
    for _, key in ipairs({ "Snapshot", "Carry", "Drop", "Place", "Hatch", "FinishHatch", "EquipBest", "TreadmillOn", "TreadmillOff", "BaseUpgrade", "TreadmillUpgrade" }) do
        table.insert(lines, string.format("%-16s %s", key, Bridge.Endpoints[key] or "not found"))
    end
    for _, key in ipairs({ "Remotes", "EggCmds", "Save", "Bases", "Treadmills", "Assets" }) do
        table.insert(lines, string.format("module %-10s %s", key, Bridge.Modules[key] and "ok" or "missing"))
    end
    return table.concat(lines, "\n")
end

local Window = Akyris:CreateWindow({
    Name = "Akyris Steal an Egg",
    Subtitle = "v2.0 · Akyris UI v" .. AkyrisVersion,
    Theme = "Obsidian Glass",
    Size = Vector2.new(880, 580),
    ToggleKey = Enum.KeyCode.RightShift,
    Watermark = true,
    KeybindHUD = true,
    Blur = true,
    AmbientGlow = true,
    ConfigFolder = "AkyrisStealAnEgg",
    Loader = {
        Enabled = true,
        Title = "Akyris Steal an Egg",
        Subtitle = "v2.0 · Akyris UI v" .. AkyrisVersion,
        StepDelay = 0.22,
        Steps = {
            "Loading Akyris UI from " .. UI_LIBRARY.Url,
            "Reading the game bridge...",
            "Scanning biomes and eggs...",
            "Ready.",
        },
    },
})

if not Window then
    return
end

UiRefs.Window = Window
Window:AddCategory("Main")

--------------------------------------------------------------------------------
-- DASHBOARD
--------------------------------------------------------------------------------

local DashTab = Window:AddTab({
    Name = "Dashboard",
    Icon = "dashboard",
    Title = "Akyris Steal an Egg",
    Description = "Speed-gated egg theft for Steal An Egg. Ctrl+K searches, « collapses the sidebar.",
    Badge = "v2.0",
})

local SessionSec = DashTab:AddSection({ Name = "Session", Side = "Left" })
UiRefs.StatusCard = SessionSec:AddStatCard({ Name = "Status", Value = "Idle", Delta = "IDLE", Icon = "clock" })
UiRefs.SpeedCard = SessionSec:AddStatCard({ Name = "Speed", Value = "0", Delta = "STAT", Icon = "player" })
UiRefs.EggCard = SessionSec:AddStatCard({ Name = "Eggs In Field", Value = "0", Delta = "LIVE", Icon = "diamond" })
UiRefs.StolenCard = SessionSec:AddStatCard({ Name = "Eggs Stolen", Value = "0", Delta = "+0", Icon = "crown" })
UiRefs.PlacedCard = SessionSec:AddStatCard({ Name = "Eggs Planted", Value = "0", Delta = "+0", Icon = "world" })
UiRefs.HatchedCard = SessionSec:AddStatCard({ Name = "Eggs Hatched", Value = "0", Delta = "+0", Icon = "bell" })
UiRefs.MoneyCard = SessionSec:AddStatCard({ Name = "Money", Value = "0", Delta = "SAVE", Icon = "coin" })
UiRefs.GoalBar = SessionSec:AddProgressBar({
    Name = "Session Goal",
    Value = 0,
    Max = 50,
    ShowPercent = true,
    Tooltip = "Eggs stolen toward the goal set in the Farm tab",
})

local QuickSec = DashTab:AddSection({ Name = "Quick Actions", Side = "Right" })
QuickSec:AddButton({
    Name = "Start Auto Farm",
    Description = "Steal, carry home, plant and hatch",
    Style = "primary",
    Icon = "play",
    Callback = startFarm,
})
QuickSec:AddButton({
    Name = "Stop Auto Farm",
    Style = "danger",
    Icon = "pause",
    Callback = stopFarm,
})
QuickSec:AddButton({
    Name = "Plant All Eggs",
    Description = "Places every unplanted egg in your pen",
    Icon = "world",
    Callback = function()
        local count = placeOwned()
        notify("Akyris Steal an Egg", "Planted " .. tostring(count) .. " egg(s).", "success", 3)
    end,
})
QuickSec:AddButton({
    Name = "Hatch Ready Eggs",
    Icon = "bell",
    Callback = function()
        local count = hatchReady()
        notify("Akyris Steal an Egg", "Hatched " .. tostring(count) .. " egg(s).", "success", 3)
    end,
})
QuickSec:AddButton({
    Name = "Equip Best Pet",
    Icon = "crown",
    Callback = function()
        local ok = equipBest()
        notify("Akyris Steal an Egg", ok and "Equipped your best pet." or "Equip endpoint unavailable.", ok and "success" or "warning", 3)
    end,
})
QuickSec:AddButton({
    Name = "Refresh Egg Radar",
    Icon = "refresh",
    Callback = function()
        refreshEggs(true)
        notify("Akyris Steal an Egg", "Radar refreshed.", "info", 2)
    end,
})
QuickSec:AddLabel({
    Text = "Akyris UI v" .. AkyrisVersion,
    Icon = "link",
    CopyText = UI_LIBRARY.Url,
    Tooltip = "Loaded from " .. tostring(AkyrisSource),
})

local BridgeSec = DashTab:AddSection({ Name = "Game Bridge", Side = "Right" })
BridgeSec:AddParagraph({
    Title = isTargetGame and "Steal An Egg detected" or "Game not recognised",
    Content = isTargetGame
        and "Endpoints resolved from the live place. If a feature stops answering after a game update, copy this report."
        or "This script is written for place " .. tostring(GAME.PlaceId) .. ". Features will stay idle here.",
})
BridgeSec:AddButton({
    Name = "Copy Bridge Report",
    Icon = "copy",
    Callback = function()
        if copyText(bridgeReport()) then
            notify("Akyris Steal an Egg", "Bridge report copied.", "success", 3)
        else
            notify("Akyris Steal an Egg", "Clipboard unavailable in this executor.", "warning", 3)
        end
    end,
})

--------------------------------------------------------------------------------
-- FARM TAB
--------------------------------------------------------------------------------

local FarmTab = Window:AddTab({
    Name = "Farm",
    Icon = "target",
    Title = "Auto Farm",
    Description = "Pick the best unlocked biome, carry an egg home, plant and hatch it.",
    Badge = "CORE",
})

local AutoSec = FarmTab:AddSection({ Name = "Automation", Side = "Left" })
UiRefs.FarmToggle = AutoSec:AddToggle({
    Name = "Auto Farm",
    Description = "Steal → carry home → plant → hatch loop",
    Default = false,
    Flag = "AutoFarm",
    Callback = function(enabled)
        if enabled then
            startFarm()
        else
            stopFarm()
        end
    end,
})
UiRefs.FarmToggle:AddKeybind({ Default = Enum.KeyCode.None, Mode = "Toggle", Flag = "AutoFarmKey" })

AutoSec:AddSegmented({
    Name = "Travel Mode",
    Options = { "Teleport", "Walk" },
    Default = "Teleport",
    Flag = "TravelMode",
    Tooltip = "Teleport crosses biomes instantly; Walk is slower but looks human",
})
AutoSec:AddSegmented({
    Name = "Grab Mode",
    Options = { "Remote", "Prompt" },
    Default = "Remote",
    Flag = "GrabMode",
    Tooltip = "Remote calls the carry endpoint, Prompt fires the in-world ProximityPrompt",
})
AutoSec:AddDropdown({
    Name = "Egg Preference",
    Options = { "Closest", "Rarest", "Richest" },
    Default = "Closest",
    Flag = "EggPreference",
    Tooltip = "How the next target is chosen inside the biome",
})
AutoSec:AddToggle({ Name = "Auto Plant", Description = "Plant carried and stored eggs in your pen", Default = true, Flag = "AutoPlace" })
AutoSec:AddToggle({ Name = "Auto Hatch", Description = "Hatch every egg that is ready", Default = true, Flag = "AutoHatch" })
AutoSec:AddToggle({ Name = "Auto Equip Best", Description = "Wear the strongest pet after hatching", Default = true, Flag = "AutoEquipBest" })
AutoSec:AddSlider({ Name = "Farm Delay", Min = 0.1, Max = 2, Increment = 0.1, Default = 0.4, Suffix = " s", Flag = "FarmDelay" })
AutoSec:AddSlider({ Name = "Plant Radius", Min = 6, Max = 40, Increment = 1, Default = 16, Suffix = " studs", Flag = "PlaceRadius" })
AutoSec:AddSlider({ Name = "Session Goal", Min = 10, Max = 500, Increment = 10, Default = 50, Suffix = " eggs", Flag = "SessionGoal" })

local BiomeSec = FarmTab:AddSection({ Name = "Biomes", Side = "Right" })
local biomeOptionList = { "Auto" }
do
    local gates = biomeGates()
    local names = {}
    for name in pairs(gates) do
        table.insert(names, name)
    end
    table.sort(names, function(a, b)
        return gates[a] < gates[b]
    end)
    for _, name in ipairs(names) do
        table.insert(biomeOptionList, name)
    end
end

UiRefs.BiomeDropdown = BiomeSec:AddDropdown({
    Name = "Target Biome",
    Options = biomeOptionList,
    Default = "Auto",
    Flag = "FarmBiome",
    Tooltip = "Auto picks the highest biome your Speed unlocks",
})
BiomeSec:AddSlider({ Name = "Biome Radius", Min = 200, Max = 2000, Increment = 50, Default = 900, Suffix = " studs", Flag = "BiomeRadius" })
BiomeSec:AddButton({
    Name = "Teleport To Biome",
    Icon = "target",
    Callback = function()
        local biome = bestBiome()
        local area = biome and guardAreas()[biome]
        local center = areaCenter(area)
        if center then
            teleportTo(center)
            notify("Akyris Steal an Egg", "Travelled to " .. biome .. ".", "info", 2)
        else
            notify("Akyris Steal an Egg", "Biome not found in this server.", "warning", 3)
        end
    end,
})
BiomeSec:AddButton({
    Name = "Teleport To Nearest Egg",
    Icon = "diamond",
    Callback = function()
        local egg = pickEgg(bestBiome())
        if egg and egg.position then
            teleportTo(egg.position)
        else
            notify("Akyris Steal an Egg", "No egg found.", "warning", 2)
        end
    end,
})

local ProgSec = FarmTab:AddSection({ Name = "Progression", Side = "Right" })
UiRefs.TreadmillToggle = ProgSec:AddToggle({
    Name = "Auto Treadmill",
    Description = "Stand on your treadmill and keep it active",
    Default = false,
    Flag = "AutoTreadmill",
    Callback = function(enabled)
        Treadmill.Enabled = enabled
        if not enabled then
            invokeEndpoint("TreadmillOff")
            Treadmill.Active = false
        end
    end,
})
ProgSec:AddToggle({ Name = "Auto Base Upgrade", Description = "Buy the next base tier when affordable", Default = false, Flag = "AutoBaseUpgrade" })
ProgSec:AddToggle({ Name = "Auto Treadmill Upgrade", Description = "Buy the next treadmill when affordable", Default = false, Flag = "AutoTreadmillUpgrade" })
ProgSec:AddButton({
    Name = "Drop Carried Egg",
    Style = "danger",
    Icon = "pause",
    Callback = function()
        eggDrop()
        setCarrying(false)
    end,
})

--------------------------------------------------------------------------------
-- EGGS TAB
--------------------------------------------------------------------------------

local EggsTab = Window:AddTab({
    Name = "Eggs",
    Icon = "diamond",
    Title = "Egg Radar",
    Description = "Every egg in the field with biome, rarity and distance.",
    Badge = "ESP",
})

local RadarSec = EggsTab:AddSection({ Name = "Radar", Side = "Left" })
UiRefs.EggCountLabel = RadarSec:AddLabel({
    Text = "No eggs scanned yet",
    Icon = "diamond",
})
UiRefs.EggDropdown = RadarSec:AddDropdown({
    Name = "Egg Targets",
    Options = eggOptions,
    Default = "None",
    Flag = "EggTarget",
    Tooltip = "Rebuilt from the live field snapshot",
})
RadarSec:AddButton({
    Name = "Refresh Egg List",
    Icon = "refresh",
    Callback = function()
        refreshEggList()
        notify("Akyris Steal an Egg", "Radar refreshed.", "info", 2)
    end,
})
RadarSec:AddButton({
    Name = "Teleport To Selected Egg",
    Style = "primary",
    Icon = "target",
    Callback = function()
        local egg = EggIndex[getFlag("EggTarget", "None")]
        if egg and egg.position then
            teleportTo(egg.position)
            notify("Akyris Steal an Egg", "Travelled to " .. eggDisplayName(egg) .. ".", "info", 2)
        else
            notify("Akyris Steal an Egg", "Select an egg first.", "warning", 2)
        end
    end,
})
RadarSec:AddButton({
    Name = "Steal Selected Egg",
    Icon = "crown",
    Callback = function()
        local egg = EggIndex[getFlag("EggTarget", "None")]
        if not egg then
            notify("Akyris Steal an Egg", "Select an egg first.", "warning", 2)
            return
        end
        travelTo(egg.position, 10)
        if grabEgg(egg) then
            State.Stolen = State.Stolen + 1
            notify("Akyris Steal an Egg", "Carrying " .. eggDisplayName(egg) .. ".", "success", 3)
        else
            notify("Akyris Steal an Egg", "Grab failed.", "warning", 3)
        end
    end,
})

local EspSec = EggsTab:AddSection({ Name = "Egg ESP", Side = "Right" })
UiRefs.EggEspToggle = EspSec:AddToggle({
    Name = "Egg ESP",
    Description = "Highlight and label every egg in range",
    Default = true,
    Flag = "EggESP",
    Callback = function(enabled)
        if not enabled then
            clearRegistry(Esp.Eggs)
        end
    end,
})
UiRefs.EggEspToggle:AddKeybind({ Default = Enum.KeyCode.E, Mode = "Toggle", Flag = "EggESPKey" })
UiRefs.EggColorPicker = EspSec:AddColorPicker({
    Name = "Egg Colour",
    Default = Color3.fromRGB(255, 196, 61),
    Alpha = true,
    DefaultAlpha = 0.35,
    Flag = "EggESPColor",
    Callback = function(_, alpha)
        Esp.EggAlpha = alpha or 0.35
        clearRegistry(Esp.Eggs)
    end,
})
EspSec:AddSegmented({
    Name = "Render Style",
    Options = { "Both", "Billboard", "Highlight" },
    Default = "Both",
    Flag = "EspStyle",
    Callback = function()
        clearRegistry(Esp.Eggs)
    end,
})
EspSec:AddSlider({ Name = "Max ESP Distance", Min = 100, Max = 8000, Increment = 100, Default = 4000, Suffix = " studs", Flag = "EspMaxDistance" })
EspSec:AddToggle({
    Name = "Guard ESP",
    Description = "Marks the protector standing over each nest",
    Default = false,
    Flag = "GuardESP",
    Callback = function(enabled)
        if not enabled then
            clearRegistry(Esp.Guards)
        end
    end,
})


--------------------------------------------------------------------------------
-- PLAYER TAB
--------------------------------------------------------------------------------

local PlayerTab = Window:AddTab({
    Name = "Player",
    Icon = "player",
    Title = "Character",
    Description = "Movement, visuals and the usual session utilities.",
    Badge = "MOVE",
})

local MoveSec = PlayerTab:AddSection({ Name = "Movement", Side = "Left" })
UiRefs.SpeedToggle = MoveSec:AddToggle({
    Name = "WalkSpeed",
    Description = "Overrides the humanoid walk speed",
    Default = false,
    Flag = "SpeedEnabled",
})
UiRefs.SpeedToggle:AddKeybind({ Default = Enum.KeyCode.None, Mode = "Toggle", Flag = "SpeedKey" })
MoveSec:AddSlider({ Name = "WalkSpeed Value", Min = 16, Max = 300, Increment = 1, Default = 60, Flag = "WalkSpeed" })
UiRefs.JumpToggle = MoveSec:AddToggle({
    Name = "JumpPower",
    Description = "Overrides jump height",
    Default = false,
    Flag = "JumpEnabled",
})
MoveSec:AddSlider({ Name = "JumpPower Value", Min = 50, Max = 400, Increment = 5, Default = 120, Flag = "JumpPower" })
UiRefs.InfJumpToggle = MoveSec:AddToggle({ Name = "Infinite Jump", Default = false, Flag = "InfJump" })
UiRefs.InfJumpToggle:AddKeybind({ Default = Enum.KeyCode.None, Mode = "Toggle", Flag = "InfJumpKey" })
MoveSec:AddToggle({ Name = "Noclip", Description = "Walks through parts while held on", Default = false, Flag = "Noclip" })

local VisualSec = PlayerTab:AddSection({ Name = "Visuals & Utility", Side = "Right" })
UiRefs.PlayerEspToggle = VisualSec:AddToggle({
    Name = "Player ESP",
    Default = false,
    Flag = "PlayerESP",
    Callback = function(enabled)
        if not enabled then
            clearRegistry(Esp.Players)
        end
    end,
})
UiRefs.PlayerColorPicker = VisualSec:AddColorPicker({
    Name = "Player Colour",
    Default = Color3.fromRGB(120, 200, 255),
    Alpha = true,
    DefaultAlpha = 0.3,
    Flag = "PlayerESPColor",
    Callback = function(_, alpha)
        Esp.PlayerAlpha = alpha or 0.3
        clearRegistry(Esp.Players)
    end,
})
VisualSec:AddToggle({
    Name = "Fullbright",
    Default = false,
    Flag = "Fullbright",
    Callback = setFullbright,
})
VisualSec:AddToggle({
    Name = "No Fog",
    Default = false,
    Flag = "NoFog",
    Callback = setNoFog,
})
VisualSec:AddToggle({
    Name = "Anti-AFK",
    Description = "Keeps you in the server while idle",
    Default = true,
    Flag = "AntiAFK",
})
VisualSec:AddButton({
    Name = "Rejoin Server",
    Icon = "refresh",
    Callback = function()
        TeleportService:Teleport(game.PlaceId, LocalPlayer)
    end,
})
VisualSec:AddButton({
    Name = "Server Hop",
    Description = "Jumps to a random public server with room",
    Icon = "world",
    Callback = function()
        local ok, body = pcall(function()
            return game:HttpGet(string.format(
                "https://games.roblox.com/v1/games/%d/servers/Public?sortOrder=Asc&limit=100",
                game.PlaceId
            ))
        end)
        if not ok or type(body) ~= "string" then
            notify("Akyris Steal an Egg", "Server list request failed.", "warning", 3)
            return
        end
        local decoded = HttpService:JSONDecode(body)
        local candidates = {}
        for _, server in ipairs(decoded.data or {}) do
            if server.id ~= game.JobId and (server.playing or 0) < (server.maxPlayers or 0) then
                table.insert(candidates, server.id)
            end
        end
        if #candidates == 0 then
            notify("Akyris Steal an Egg", "No other servers available.", "warning", 3)
            return
        end
        local target = candidates[math.random(1, #candidates)]
        notify("Akyris Steal an Egg", "Hopping servers...", "info", 3)
        TeleportService:TeleportToPlaceInstance(game.PlaceId, target, LocalPlayer)
    end,
})
VisualSec:AddButton({
    Name = "Copy Job ID",
    Icon = "copy",
    Callback = function()
        if copyText(game.JobId) then
            notify("Akyris Steal an Egg", "Job ID copied.", "success", 2)
        else
            notify("Akyris Steal an Egg", game.JobId, "info", 6)
        end
    end,
})

--------------------------------------------------------------------------------
-- SETTINGS + CHANGELOG
--------------------------------------------------------------------------------

Window:AddSettingsTab("Settings")
Window:AddChangelogTab({
    {
        Version = "2.0",
        Date = "2026-12-31",
        Badge = "Latest",
        Notes = {
            "Rebuilt around the real Steal An Egg loop: treadmill, biome speed gates, carry, pen, hatch",
            "Game bridge resolves EggWorld/Homestead/Treadmill endpoints across place versions",
            "Auto Plant, Auto Hatch, Auto Equip Best, Auto Base and Treadmill upgrades",
            "Egg radar with biome, rarity and distance plus egg, guard and player ESP",
            "Bridge report copies every resolved endpoint for after-update debugging",
        },
    },
    {
        Version = "1.0",
        Date = "2026-12-30",
        Notes = {
            "Initial Akyris Hub release with prompt-driven stealing and egg ESP",
        },
    },
})

Window:LoadAutoConfig()

--------------------------------------------------------------------------------
-- RADAR LIST
--------------------------------------------------------------------------------

function refreshEggList()
    local eggs = refreshEggs(true)
    local options = {}
    EggIndex = {}

    for index, egg in ipairs(eggs) do
        local label = string.format("%s · %s · %s",
            eggDisplayName(egg),
            tostring(egg.area or "field"),
            formatDistance(eggDistance(egg)))
        if EggIndex[label] then
            label = label .. " #" .. tostring(index)
        end
        EggIndex[label] = egg
        table.insert(options, label)
    end

    if #options == 0 then
        options = { "None" }
    end
    table.sort(options)

    if UiRefs.EggDropdown then
        pcall(function()
            UiRefs.EggDropdown:Refresh(options, true)
        end)
    end
    if UiRefs.EggCountLabel then
        pcall(function()
            UiRefs.EggCountLabel:Set(string.format("%d eggs in field · %s",
                #eggs, tostring(bestBiome() or "no biome")))
        end)
    end
end

--------------------------------------------------------------------------------
-- LOOPS
--------------------------------------------------------------------------------

local function applyMovement()
    local humanoid = getHumanoid()
    if not humanoid then
        return
    end
    if getBool("SpeedEnabled", false) then
        humanoid.WalkSpeed = getNumber("WalkSpeed", 60)
    else
        humanoid.WalkSpeed = 16
    end
    if getBool("JumpEnabled", false) then
        humanoid.UseJumpPower = true
        humanoid.JumpPower = getNumber("JumpPower", 120)
    end
end

local function movementLoop()
    while State.Alive do
        pcall(applyMovement)
        task.wait(0.35)
    end
end

local function treadmillLoop()
    while State.Alive do
        pcall(treadmillTick)
        task.wait(0.8)
    end
end

local function upgradeLoop()
    while State.Alive do
        pcall(upgradeTick)
        task.wait(2.5)
    end
end

local function statsLoop()
    while State.Alive do
        pcall(function()
            if UiRefs.StatusCard then
                UiRefs.StatusCard:Set(State.Status, formatDuration(os.clock() - State.StartedAt))
            end
            if UiRefs.SpeedCard then
                UiRefs.SpeedCard:Set(formatMoney(speedValue()), "STAT")
            end
            if UiRefs.EggCard then
                UiRefs.EggCard:Set(tostring(#State.Eggs), "LIVE")
            end
            if UiRefs.StolenCard then
                UiRefs.StolenCard:Set(tostring(State.Stolen), "+" .. tostring(State.Stolen))
            end
            if UiRefs.PlacedCard then
                UiRefs.PlacedCard:Set(tostring(State.Placed), "+" .. tostring(State.Placed))
            end
            if UiRefs.HatchedCard then
                UiRefs.HatchedCard:Set(tostring(State.Hatched), "+" .. tostring(State.Hatched))
            end
            local save = saveData()
            if UiRefs.MoneyCard and save then
                UiRefs.MoneyCard:Set(formatMoney(save.Money), "SAVE")
            end
            if UiRefs.GoalBar then
                UiRefs.GoalBar:Set(State.Stolen, getNumber("SessionGoal", 50))
            end
        end)
        task.wait(1)
    end
end

local function maintenanceLoop()
    while State.Alive do
        pcall(function()
            refreshEggs(false)
            refreshEggList()
        end)
        task.wait(4)
    end
end

RunService.Stepped:Connect(function()
    if State.Alive then
        pcall(applyNoclip)
    end
end)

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

genv.__AKYRIS_STEAL_AN_EGG = {
    Start = startFarm,
    Stop = stopFarm,
    Destroy = function()
        State.Alive = false
        Farm.Enabled = false
        clearRegistry(Esp.Eggs)
        clearRegistry(Esp.Guards)
        clearRegistry(Esp.Players)
        setFullbright(false)
        setNoFog(false)
        if UiRefs.Window then
            pcall(function()
                UiRefs.Window:Destroy()
            end)
        end
    end,
    State = State,
    Bridge = Bridge,
    Refresh = function()
        refreshEggs(true)
        refreshEggList()
    end,
}

task.spawn(farmLoop)
task.spawn(espLoop)
task.spawn(movementLoop)
task.spawn(treadmillLoop)
task.spawn(upgradeLoop)
task.spawn(statsLoop)
task.spawn(maintenanceLoop)

refreshEggs(true)
refreshEggList()

Window:Notify({
    Title = "Akyris Steal an Egg",
    Content = string.format(
        "Akyris UI v%s ready · %s · press <b>RightShift</b> to toggle, <b>Ctrl+K</b> to search.",
        AkyrisVersion,
        isTargetGame and "Steal An Egg detected" or "game not recognised"
    ),
    Type = isTargetGame and "success" or "warning",
    Duration = 5,
})

