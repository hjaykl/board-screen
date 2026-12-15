-- Which of the functions board-screen calls by name the dotfiles' agents library lacks (DEV-10490),
-- for the runner's check at start (src/dotfiles.ts). `loaded` is false when lib.lua can't be loaded.
-- Run: rex do needs.lua lib=<path of lib.lua> names=agents,spawn,… --json
local args = rex.args or {}
local path = args.lib or error("lib= is required")
local ok, lib = pcall(dofile, path)
if not ok or type(lib) ~= "table" then return { loaded = false, why = tostring(lib) } end
local lacks = {}
for name in tostring(args.names or ""):gmatch("[^,]+") do
  if type(lib[name]) ~= "function" then lacks[#lacks + 1] = name end
end
-- A string, not a list: an empty Lua table could come back as {} or [].
return { loaded = true, lacks = table.concat(lacks, ",") }
