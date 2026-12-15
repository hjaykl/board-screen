// gx's links (src/ui/app.tsx: linksIn, DEV-10160).
import {
  expect,
  test,
} from "bun:test"
import { linksIn } from "../src/ui/app"

test("a link's Markdown and punctuation aren't part of it; its own parentheses are", () => {
  expect(linksIn("See **https://example.com/a** now")).toEqual(["https://example.com/a"])
  expect(linksIn("https://en.wikipedia.org/wiki/Foo_(bar)")).toEqual(["https://en.wikipedia.org/wiki/Foo_(bar)"])
  expect(linksIn("[Foo](https://en.wikipedia.org/wiki/Foo_(bar)) and (https://x.dev/y).")).toEqual(["https://en.wikipedia.org/wiki/Foo_(bar)", "https://x.dev/y"])
  expect(linksIn("| docs | https://example.com/docs|\n| _https://example.com/i_ |")).toEqual(["https://example.com/docs", "https://example.com/i"])
  expect(linksIn("[the docs](https://example.com/docs/page) and https://example.com/two.")).toEqual(["https://example.com/docs/page", "https://example.com/two"])
})
