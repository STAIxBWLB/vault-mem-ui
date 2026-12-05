import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../../src/client/panel.css", import.meta.url), "utf8");

describe("panel.css", () => {
  test("proposal text retains the bounded, wrapping body style", () => {
    const rule = /\.vmem-body\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toContain("max-height: 60vh");
    expect(rule).toContain("white-space: pre-wrap");
    expect(rule).toContain("overflow-wrap: anywhere");
    expect(rule).toContain("var(--vmem-mono)");
    expect(readFileSync(new URL("../../src/client/views/proposals.tsx", import.meta.url), "utf8")).toContain('className="vmem-body"');
  });
  test("loads nothing remote and imports nothing, so the panel is one file the host serves", () => {
    expect(css).not.toMatch(/@import/i);
    expect(css).not.toMatch(/url\(/i);
    expect(css).not.toMatch(/https?:/i);
  });

  test("takes every colour and metric from acon's tokens with a standalone fallback", () => {
    const block = /\.vmem \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
    const defined = [...block.matchAll(/--vmem-([a-z0-9-]+):/g)].map((match) => match[1]!);
    expect(defined.length).toBeGreaterThan(10);
    const withoutToken = defined.filter((name) => !new RegExp(`--vmem-${name}: var\\(--acon-`).test(block));
    expect(withoutToken).toEqual([]);
  });

  test("dark that follows the host keeps its tokens; a person's choice against the host's mode overrides them", () => {
    const block = (selector: string) => new RegExp(`\\.vmem\\[${selector}\\] \\{([\\s\\S]*?)\\n\\}`).exec(css)?.[1] ?? "";
    const followed = block('data-theme="dark"');
    for (const name of ["bg", "surface", "text", "accent"]) expect(followed).toContain(`--vmem-${name}: var(--acon-${name},`);
    for (const mode of ["dark", "light"]) {
      const forced = block(`data-theme-forced="${mode}"`);
      for (const name of ["bg", "surface", "text", "accent"]) expect(forced).toContain(`--vmem-${name}:`);
      expect(forced).not.toContain("var(--acon-");
    }
  });

  test("reduced motion turns off both transitions and animations, for the whole panel", () => {
    const rule = /\.vmem\[data-motion="reduced"\] \* \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
    expect(rule).toMatch(/transition:\s*none/);
    expect(rule).toMatch(/animation:\s*none/);
  });

  test("every control that takes focus shows where the focus is", () => {
    const focus = /:focus-visible/.test(css);
    expect(focus).toBe(true);
    const selectors = /([^{}]*:focus-visible[^{}]*)\{/.exec(css)?.[1] ?? "";
    for (const className of [".vmem-button", ".vmem-input", ".vmem-row", ".vmem-nav-item"]) {
      expect(selectors).toContain(className);
    }
    expect(css).toMatch(/outline:\s*2px solid var\(--vmem-accent\)/);
  });
});
