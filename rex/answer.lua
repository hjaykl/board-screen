-- An agent pane's last finished reply, and where it came from: "transcript", or "screen" (a guess).
-- Run: rex do answer.lua block=<block id> --json
local lib = dofile(os.getenv("HOME") .. "/.config/rex/agents/lib.lua")
local args = rex.args or {}
local block = args.block or error("block= is required")
local sid = lib.session_of(block) or error("no such pane: " .. block)
local text, from = lib.last_answer(sid, block, tonumber(args.patience) or 4)
return { text = text or "", from = from }
