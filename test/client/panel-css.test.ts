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

  test("the built-in palette is maru's hanji-ink, in every block that carries it, and keeps WCAG AA contrast", () => {
    const MARU = {
      light: { bg: "#f5f1e6", surface: "#fcfaf3", text: "#221e15", "text-2": "#6c6353", line: "#dcd3bf", "line-2": "#b7ab8f", accent: "#b23a26", danger: "#96382a", warn: "#7a5520" },
      dark: { bg: "#181510", surface: "#231f17", text: "#f0ead9", "text-2": "#a29881", line: "#3d3729", "line-2": "#585041", accent: "#d96a4e", danger: "#d18074", warn: "#d6b070" },
    } as const;
    const body = (selector: string) => new RegExp(`${selector.replace(/[.[\]"]/g, "\\$&")} \\{([\\s\\S]*?)\\n\\}`).exec(css)?.[1] ?? "";
    // The colour a declaration resolves to without host tokens: the fallback of var(--acon-x, #...), or the plain value.
    const builtIn = (block: string, name: string) => {
      const match = new RegExp(`--vmem-${name}: (?:var\\(--acon-[a-z0-9-]+, (#[0-9a-f]{6})\\)|(#[0-9a-f]{6}));`).exec(block);
      return match?.[1] ?? match?.[2];
    };
    // A button's label and fill as palette names, read from its own rule with the base .vmem-button rule underneath.
    const rule = (selector: string) => /\{([^}]*)\}/.exec(css.slice(css.indexOf(`${selector} {`)))?.[1] ?? "";
    // An own declaration that is not a palette variable cannot be checked, so it reads as missing and fails below.
    const prop = (selector: string, name: string) => {
      const own = new RegExp(`(?:^|\\s)${name}: ([^;]+);`).exec(rule(selector))?.[1];
      const value = own ?? new RegExp(`(?:^|\\s)${name}: ([^;]+);`).exec(rule(".vmem-button"))?.[1];
      return /^var\(--vmem-([a-z0-9-]+)\)$/.exec(value ?? "")?.[1];
    };
    const buttons = ['.vmem-button', '.vmem-button-primary', '.vmem-button-danger', '.vmem-button[aria-pressed="true"]']
      .map((selector) => [prop(selector, "color"), prop(selector, "background")] as const);
    expect(buttons.every(([label, fill]) => label && fill)).toBe(true);
    const blocks = {
      light: [body(".vmem"), body('.vmem[data-theme-forced="light"]')],
      dark: [body('.vmem[data-theme="dark"]'), body('.vmem[data-theme-forced="dark"]')],
    };
    for (const mode of ["light", "dark"] as const) {
      for (const block of blocks[mode]) {
        for (const [name, value] of Object.entries(MARU[mode])) expect([mode, name, builtIn(block, name)]).toEqual([mode, name, value]);
      }
      const p = MARU[mode];
      // Text-like colours on both backgrounds, and each button's label on its own fill.
      const tone = (name: string) => (p as Record<string, string>)[name]!;
      const pairs: [string, string][] = [
        ...(["text", "text-2", "accent", "danger", "warn"] as const).flatMap((fg) => [[p[fg], p.bg], [p[fg], p.surface]] as [string, string][]),
        ...buttons.map(([label, fill]) => [tone(label!), tone(fill!)] as [string, string]),
      ];
      for (const [fg, bg] of pairs) expect([mode, fg, bg, contrast(fg, bg) >= 4.5]).toEqual([mode, fg, bg, true]);
    }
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

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
