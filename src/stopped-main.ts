// `bun src/stopped-main.ts <cmd…>` (DEV-14204): runs the command with its output and exit code passed
// through, and passes SIGINT, SIGTERM and SIGHUP on to it. A run stopped by one of those exits 128+n
// whatever the command then exits with. bin/cached runs turbo through this because turbo exits 0
// when it is stopped: `npm test && …` carried on after Ctrl-C, and a landing whose tests hit their
// timeout merged them.

import { spawn } from "node:child_process"
import { constants } from "node:os"

const args = process.argv.slice(2)
if (!args.length) {
  console.error("usage: stopped-main <command…>")
  process.exit(2)
}

let stopped: NodeJS.Signals | null = null
const child = spawn(args[0]!, args.slice(1), { stdio: "inherit" })
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(sig, () => {
    stopped ??= sig
    child.kill(sig)
  })
}
child.on("error", (err) => {
  console.error(`couldn't run ${args[0]}: ${err.message}`)
  process.exit(127)
})
child.on("exit", (code, signal) => {
  const by = stopped ?? signal
  process.exit(by ? 128 + constants.signals[by] : (code ?? 1))
})
