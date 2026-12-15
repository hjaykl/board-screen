// A supervisor over test/fixtures/crasher.ts, for test/start.test.ts: `dir` its state folder, `okOn`
// as crasher's, `wait` its back-off (ms). Exits with 0 when stopped, 1 otherwise.
import { join } from "node:path"
import { supervise } from "../../src/supervise"

const [dir, okOn, wait] = process.argv.slice(2) as [string, string, string]
const outcome = await supervise({ argv: [process.execPath, join(import.meta.dir, "crasher.ts"), dir, okOn], dir, backoff: [Number(wait)] })
process.exit(outcome === "stopped" ? 0 : 1)
