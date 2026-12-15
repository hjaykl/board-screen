-- Opens a background tab that resumes an agent's conversation (DEV-96): lib.spawn's tab (a login
-- shell, the folder trusted, the agent marked as just sent to), running `line` in place of a fresh
-- agent. In the Rex session labelled `session`, made with this tab as its first when there is none.
-- Run: rex do resume.lua agent=claude label=DEV-96 cwd=<folder> session=<label> line=<shell line> --json
local lib = dofile(os.getenv("HOME") .. "/.config/rex/agents/lib.lua")
local args = rex.args or {}
local line = args.line ~= nil and tostring(args.line) or error("line= is required")
local label = args.session or error("session= is required")
local o = { agent = args.agent or "claude", label = args.label, cwd = args.cwd, focus = false, command = line }
-- lib.spawn runs o.command in place of a fresh agent (DEV-10490), as spawn_command's line. A lib.lua
-- from before that ignores it, so this script's copy of spawn_command is replaced instead, as it was:
-- the dotfiles and board-screen land separately. Drop it once the dotfiles have it.
if lib.spawn_command(o.agent, { command = line }) ~= line then lib.spawn_command = function() return line end end
local sid = lib.find_session(label)
if not sid then o.new_session = label end
return lib.spawn(sid or rex.session_id, o)
