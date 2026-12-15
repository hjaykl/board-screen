// What src/agents.ts reads of the transcripts under $HOME, for test/agents.test.ts: run with HOME set to
// a folder the test filled, since agents.ts takes the home folder as it loads. Prints, for each row
// given (a JSON list), its session file and its steps.
import {
  type AgentRow,
  sessionFile,
  steps,
} from "../../src/agents"

const rows = JSON.parse(process.argv[2]!) as AgentRow[]
console.log(JSON.stringify(rows.map((r) => ({ file: sessionFile(r), steps: steps(r).map((s) => s.text), few: steps(r, 2).map((s) => s.text) }))))
