import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listPublicFiles } from "./core-public-assets";

describe("listPublicFiles", () => {
  it("lists every file as a root-relative path", () => {
    const dir = mkdtempSync(join(tmpdir(), "pub-"));
    mkdirSync(join(dir, "img"));
    writeFileSync(join(dir, "a.css"), "");
    writeFileSync(join(dir, "img", "b.png"), "");
    expect(listPublicFiles(dir)).toEqual(["/a.css", "/img/b.png"]);
  });

  it("returns nothing for a missing directory", () => {
    expect(listPublicFiles(join(tmpdir(), "does-not-exist-xyz"))).toEqual([]);
  });
});
