// Keeping the Mac awake while agents work (DEV-16805): `caffeinate -i` stops idle sleep for as long as
// it runs. Tied to the runner's process (-w), so a runner that crashes or moves to a new version lets
// go as well. It does nothing for a closed lid: docs/work.md.

/** Holds the Mac awake; the function it gives lets go. Throws when caffeinate can't start (not macOS). */
export function stayAwake(): () => void {
  if (process.platform !== "darwin") throw new Error("caffeinate is macOS's, and this isn't macOS")
  const p = Bun.spawn(["caffeinate", "-i", "-w", String(process.pid)], { stdio: ["ignore", "ignore", "ignore"] })
  return () => p.kill()
}
