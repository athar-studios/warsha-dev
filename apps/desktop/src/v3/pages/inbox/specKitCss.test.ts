import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const css = readFileSync(join(__dirname, 'inbox.css'), 'utf8');

/** The declaration block of the rule whose selector list contains `selector`. */
function ruleFor(selector: string): string {
  for (const match of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const selectors = match[1].split(',').map((s) => s.trim());
    if (selectors.includes(selector)) return match[2];
  }
  return '';
}

describe('Spec Kit line breaks (SH)', () => {
  it('keeps every line of a multi-line answer, list item and re-staffing note', () => {
    // The re-staffing notes render as `<ul className="v3-spec-kit-notes"><li>`, so they rely on the `li` rule.
    expect(ruleFor('.v3-spec-kit dd')).toMatch(/white-space:\s*pre-line/);
    expect(ruleFor('.v3-spec-kit li')).toMatch(/white-space:\s*pre-line/);
  });

  it('declares each Spec Kit element rule only once', () => {
    expect(css.match(/\.v3-spec-kit dd,?\s*(\n|\{)/g)?.length ?? 0).toBe(1);
  });
});
