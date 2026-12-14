-- What runs in front in a pane (DEV-96: a resume line is typed only into a shell), or nothing when
-- the pane is gone or Rex can't say. Run: rex do foreground.lua block=<block id> --json
local lib = dofile(os.getenv("HOME") .. "/.config/rex/agents/lib.lua")
local block = (rex.args or {}).block or error("block= is required")
local sid = lib.session_of(block)
if not sid then return { found = false } end
local fg = lib.foreground(sid, block)
return { found = true, name = fg and fg.name or nil, argv0 = fg and fg.argv0 or nil }
