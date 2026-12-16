// Transcripts as Claude Code and pi write them, for the tests of what agents spent (DEV-16807): only
// the fields src/usage.ts reads, in the shapes seen on disk.

import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import {
  dirname,
  join,
} from "node:path"

/** A new temporary folder. */
export const temp = (name: string) => mkdtempSync(join(tmpdir(), `${name}-`))

export const T = "2026-12-15T10:00:00.000Z"

/** A person's message in Claude Code's transcript. */
export const claudeUser = (text: string, at = T) => JSON.stringify({ type: "user", timestamp: at, message: { role: "user", content: text } })
/** A tool's result in Claude Code's transcript (a `user` line). */
export const claudeTool = (at = T) => JSON.stringify({ type: "user", timestamp: at, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "ok" }] } })
/** A reply with its usage, Claude Code's names for it. */
export function claudeReply(id: string, model: string, u: { input?: number; output?: number; read?: number; write?: number; write1h?: number; speed?: string; geo?: string }, at = T) {
  return JSON.stringify({
    type: "assistant",
    timestamp: at,
    requestId: `req_${id}`,
    message: {
      id,
      model,
      role: "assistant",
      content: [{ type: "text", text: "done" }],
      usage: {
        input_tokens: u.input ?? 0,
        output_tokens: u.output ?? 0,
        cache_read_input_tokens: u.read ?? 0,
        cache_creation_input_tokens: (u.write ?? 0) + (u.write1h ?? 0),
        cache_creation: { ephemeral_5m_input_tokens: u.write ?? 0, ephemeral_1h_input_tokens: u.write1h ?? 0 },
        ...(u.speed ? { speed: u.speed } : {}),
        ...(u.geo ? { inference_geo: u.geo } : {}),
      },
    },
  })
}

/** A pi message: a person's, a tool's result, or a reply with its usage and pi's cost. */
export const piUser = (text: string, at = T) => JSON.stringify({ type: "message", id: "u", parentId: null, timestamp: at, message: { role: "user", content: [{ type: "text", text }] } })
export const piTool = (at = T) => JSON.stringify({ type: "message", id: "t", parentId: null, timestamp: at, message: { role: "toolResult", content: [{ type: "text", text: "ok" }] } })
export function piReply(provider: string, model: string, u: { input?: number; output?: number; read?: number; write?: number; cost?: number } | null, at = T) {
  const usage = u ? { input: u.input ?? 0, output: u.output ?? 0, cacheRead: u.read ?? 0, cacheWrite: u.write ?? 0, totalTokens: 0, ...(u.cost !== undefined ? { cost: { total: u.cost } } : {}) } : undefined
  return JSON.stringify({ type: "message", id: "a", parentId: null, timestamp: at, message: { role: "assistant", content: [{ type: "text", text: "done" }], provider, model, ...(usage ? { usage } : {}) } })
}

/** Writes a transcript's lines to `path`, its folders made. */
export function writeTranscript(path: string, lines: string[]) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, lines.map((l) => `${l}\n`).join(""))
}
