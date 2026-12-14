// A new version's tab for test/update.test.ts: the fake runner (candidate.ts) under the real
// supervisor, on trial, as src/supervise.ts runs runner-main.
import { join } from "node:path"
import { supervise } from "../../src/supervise"

const [dir, mode, sha] = process.argv.slice(2) as [string, string, string]
process.exit(await supervise({ argv: [process.execPath, join(import.meta.dir, "candidate.ts"), dir, mode], dir, trial: sha, log: () => {}, tee: () => {} }))
