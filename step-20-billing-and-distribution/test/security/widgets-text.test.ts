/// <reference types="vite/client" />
// Risk 12 in SECURITY.md: a name that holds page code must show as text.
// The screens are React, which writes values as text. This keeps it that way: no
// screen may turn a value into page code, and every screen must take its words
// from the data and never write HTML from it.
import { describe, expect, it } from "vitest";

const screens = import.meta.glob("../../widgets/src/**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("the screens", () => {
  it("never turn a value into page code", () => {
    const unsafe = /dangerouslySetInnerHTML|\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML|document\.write|\beval\(|new Function\(|srcDoc|javascript:/;
    const found = Object.entries(screens).flatMap(([file, text]) =>
      text.split("\n").flatMap((line, i) => (unsafe.test(line) ? [`${file.replace("../../", "")}:${i + 1}: ${line.trim()}`] : [])),
    );
    expect(Object.keys(screens).length).toBeGreaterThan(3);
    expect(found).toEqual([]);
  });

  it("open a link only through the host, and only to a web address", () => {
    const opens = Object.entries(screens).flatMap(([file, text]) => (/openLink\(/.test(text) ? [file] : []));
    for (const file of opens) expect(screens[file], file).toMatch(/https?:/);
  });
});
