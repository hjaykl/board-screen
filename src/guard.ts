// Tests never reach Jacob's own folders (DEV-1328). `bun test` sets NODE_ENV=test and test/preload.ts
// points every folder at a temporary one; a default path asked for under test throws instead, so a
// test that loses its override fails rather than writing where the live runner reads.

/** `path`, unless it's a default of Jacob's asked for under `bun test`: then it throws, naming `env`,
 *  the variable that moves it. */
export function notUnderTest(path: string, env: string): string {
  if (process.env.NODE_ENV === "test") throw new Error(`a test asked for ${path}: set $${env} (test/preload.ts does) so it never reaches the real one`)
  return path
}
