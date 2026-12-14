-- Every coding agent pane in every Rex session, with its state and resume record (so its
-- conversation ID and folder), for the board screen. Run: rex do agents.lua --json
local lib = dofile(os.getenv("HOME") .. "/.config/rex/agents/lib.lua")
return lib.agents(nil, { resume = true })
