// The machine's test slots (src/slots.ts) and bin/test-slot (DEV-13285), with fake holders in a
// temporary folder: never the state folder's.
import {
  afterAll,
  expect,
  test,
} from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readSlots } from "../src/config"
import {
  defaultSlots,
  enter,
  landingMark,
  landingSince,
  markLanding,
  release,
  take,
  tryTake,
  waitingLine,
} from "../src/slots"

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "board-screen-slots-")))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0
const fresh = () => join(tmp, `slots-${n++}`)

// Pids 1000–1999 are fake processes that run; any other fake pid is gone.
const alive = (pid: number) => pid >= 1000 && pid < 2000
const hold = (dir: string, pid: number, label: string) => {
  const id = enter(dir, label, false, { pid, alive })
  expect(tryTake(dir, id, 99, { alive }).taken).toBe(true)
  return id
}

test("with all N slots in use a run waits, told who holds them; it goes when one is given back", () => {
  const dir = fresh()
  const a = hold(dir, 1001, "issue-12333")
  hold(dir, 1002, "issue-12676")
  hold(dir, 1003, "landing")
  const me = enter(dir, "issue-1", false, { pid: 1004, alive })
  const r = tryTake(dir, me, 3, { alive })
  expect(r.taken).toBe(false)
  expect(waitingLine(r.holders)).toBe("waiting for a test slot (3 in use: issue-12333, issue-12676, landing)")
  release(dir, a)
  expect(tryTake(dir, me, 3, { alive }).taken).toBe(true)
})

test("a holder whose process is gone has its slot taken, and a dead waiter is no longer in line", () => {
  const dir = fresh()
  hold(dir, 1001, "issue-1")
  writeFileSync(join(dir, "held-1-1-5001-0.json"), JSON.stringify({ pid: 5001, label: "issue-2", since: 1 })) // its run was killed holding it
  enter(dir, "issue-3", false, { pid: 5002, alive }) // killed while it waited
  const me = enter(dir, "issue-4", false, { pid: 1004, alive })
  expect(tryTake(dir, me, 2, { alive }).taken).toBe(true)
  // Nothing of theirs is left: a file of pid 5001 or 5002 (a ticket is <first>-<when>-<pid>-<seq>, and
  // seq counts every ticket this process made, so it can hold a 5 of its own: matched by the pid alone).
  expect(readdirSync(dir).filter((f) => /^(held|wait)-\d-\d+-500[12]-/.test(f))).toEqual([])
})

test("a landing's mark says its tests' bin/test-slot waits, then since when it holds its slot (DEV-14324)", () => {
  const dir = join(tmp, "mark")
  const mark = landingMark(dir)
  expect(landingSince(mark)).toBeNull() // nothing said: no bin/test-slot ran
  markLanding(mark, null)
  expect(landingSince(mark)).toBe("waiting")
  expect(landingSince(mark, () => false)).toBeNull() // the one that waited is gone
  markLanding(mark, 1234)
  expect(landingSince(mark)).toBe(1234)
  expect(landingMark(dir)).not.toBe(mark)
})

test("a landing goes ahead of everyone waiting; the rest go in the order they came, as many as are free", () => {
  const dir = fresh()
  const a = hold(dir, 1001, "issue-1")
  const b = hold(dir, 1002, "issue-2")
  const early = enter(dir, "issue-3", false, { pid: 1003, alive, now: 1 })
  const late = enter(dir, "issue-4", false, { pid: 1004, alive, now: 2 })
  const landing = enter(dir, "landing", true, { pid: 1005, alive, now: 3 })
  release(dir, a)
  expect(tryTake(dir, early, 2, { alive }).taken).toBe(false)
  expect(tryTake(dir, landing, 2, { alive }).taken).toBe(true)
  release(dir, b)
  expect(tryTake(dir, late, 2, { alive }).taken).toBe(false) // one free, and issue-3 came first
  expect(tryTake(dir, late, 3, { alive }).taken).toBe(true) // two free: both go
  expect(tryTake(dir, early, 3, { alive }).taken).toBe(true)
})

test("a lock left by a run killed inside it doesn't stop the others", () => {
  const dir = fresh()
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, ".lock"), "5001")
  const me = enter(dir, "issue-1", false, { pid: 1001, alive })
  expect(tryTake(dir, me, 1, { alive }).taken).toBe(true)
})

test("take waits, says so once, and gives the slot back", async () => {
  const dir = fresh()
  const a = enter(dir, "issue-1", false) // this process: one that runs
  expect(tryTake(dir, a, 1).taken).toBe(true)
  const told: string[] = []
  const got = take({ dir, n: 1, label: "landing", first: true, poll: 5, onWait: (h) => told.push(waitingLine(h)) })
  while (!told.length) await Bun.sleep(5)
  release(dir, a)
  const give = await got
  expect(told).toEqual(["waiting for a test slot (1 in use: issue-1)"])
  expect(readdirSync(dir).filter((f) => f.startsWith("held-"))).toHaveLength(1)
  give()
  expect(readdirSync(dir).filter((f) => !f.startsWith("."))).toEqual([])
})

test("N is about a third of the cores, at least 1; the config's testSlots is a whole number from 1", () => {
  expect(defaultSlots(10)).toBe(3)
  expect(defaultSlots(2)).toBe(1)
  expect(defaultSlots(1)).toBe(1)
  expect(readSlots(undefined)).toBe(defaultSlots())
  expect(readSlots(5)).toBe(5)
  expect(() => readSlots(0)).toThrow("testSlots isn't a whole number from 1")
  expect(() => readSlots("3")).toThrow("testSlots isn't a whole number from 1")
})

// bin/test-slot itself, in a state folder of its own, with a holder that runs (this process).
const script = join(import.meta.dir, "../bin/test-slot")
function slotRun(cmd: string[], state: string, env: Record<string, string> = {}) {
  const config = join(state, "config.json")
  return Bun.spawn([script, "--label", "issue-1", ...cmd], { env: { ...process.env, BOARD_SCREEN_STATE: state, BOARD_SCREEN_CONFIG: config, TEST_SLOT_HELD: "", ...env }, stdout: "pipe", stderr: "pipe" })
}

test("bin/test-slot waits for a slot, then runs the command with its output and exit code", async () => {
  const state = fresh()
  mkdirSync(state, { recursive: true })
  writeFileSync(join(state, "config.json"), JSON.stringify({ testSlots: 1 }))
  const dir = join(state, "test-slots")
  const holder = enter(dir, "issue-12333", false)
  expect(tryTake(dir, holder, 1).taken).toBe(true)
  const p = slotRun(["sh", "-c", 'echo "out $TEST_SLOT_HELD"; echo err >&2; exit 3'], state)
  // Its waiting line comes first; nothing runs until the slot is given back.
  const err = p.stderr.getReader()
  const text = async () => new TextDecoder().decode((await err.read()).value)
  expect(await text()).toBe("waiting for a test slot (1 in use: issue-12333)\n")
  release(dir, holder)
  expect(await p.exited).toBe(3)
  expect(await new Response(p.stdout).text()).toBe("out 1\n")
  expect(await text()).toBe("err\n")
  expect(readdirSync(dir).filter((f) => !f.startsWith("."))).toEqual([]) // its slot is given back
})

/** Whether a process is still running, waiting (up to 10 s) for one that is stopping. */
async function stillRuns(pid: number): Promise<boolean> {
  for (let i = 0; i < 200; i++) {
    try {
      process.kill(pid, 0)
    } catch {
      return false
    }
    await Bun.sleep(50)
  }
  return true
}

// DEV-13679: the command is usually an `sh -c`, and the tests run under it.
test("bin/test-slot stopped passes the stop to everything under its command, not only the command", async () => {
  const state = fresh()
  mkdirSync(state, { recursive: true })
  writeFileSync(join(state, "config.json"), JSON.stringify({ testSlots: 1 }))
  const pidFile = join(state, "under.pid")
  const p = slotRun(["sh", "-c", `sleep 30 & echo $! > ${pidFile}; wait`], state)
  while (!existsSync(pidFile) || !readFileSync(pidFile, "utf8").trim()) await Bun.sleep(20)
  const under = Number(readFileSync(pidFile, "utf8"))
  p.kill("SIGTERM")
  expect(await p.exited).toBe(128 + 15)
  const runs = await stillRuns(under)
  if (runs) process.kill(under, "SIGKILL")
  expect(runs).toBe(false)
  expect(readdirSync(join(state, "test-slots")).filter((f) => !f.startsWith("."))).toEqual([]) // and its slot is given back
})

test("bin/test-slot inside a run that holds a slot runs at once", async () => {
  const state = fresh()
  const dir = join(state, "test-slots")
  const holder = enter(dir, "landing", true)
  expect(tryTake(dir, holder, 99).taken).toBe(true)
  writeFileSync(join(state, "config.json"), JSON.stringify({ testSlots: 1 }))
  const p = slotRun(["echo", "nested"], state, { TEST_SLOT_HELD: "1" })
  expect(await p.exited).toBe(0)
  expect(await new Response(p.stdout).text()).toBe("nested\n")
  expect(await new Response(p.stderr).text()).toBe("")
  expect(readdirSync(dir).filter((f) => f.startsWith("held-"))).toEqual([`held-${holder}.json`]) // took none of its own
})
