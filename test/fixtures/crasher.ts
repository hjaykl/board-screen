// A runner that crashes, for test/supervise.test.ts: counts its runs in <dir>/runs, and crashes on
// each until the run named by `okOn` (0: never), which exits cleanly.
import {
  appendFileSync,
  readFileSync,
} from "node:fs"
import { join } from "node:path"

const [dir, okOn] = process.argv.slice(2) as [string, string]
appendFileSync(join(dir, "runs"), "x")
const run = readFileSync(join(dir, "runs"), "utf8").length
if (run === Number(okOn)) process.exit(0)
console.error(`board-runner: couldn't read the board at http://x: run ${run} failed`)
process.exit(1)
