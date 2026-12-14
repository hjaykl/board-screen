// A stand-in runner for test/start.test.ts: holds the lock as runner-main does (holdLock), with a
// starter that records it ran, after its parent is gone, and whether the lock was free by then.
import { holdLock } from "../../src/requests"

const [dir, mark] = process.argv.slice(2) as [string, string]
const starter = ["/bin/sh", "-c", 'sleep 0.3; [ -e "$1/runner.lock" ] && echo held > "$2" || echo free > "$2"', "sh", dir, mark]
if (!holdLock(dir, starter)) process.exit(3)
console.log("holding")
setInterval(() => {}, 1000)
