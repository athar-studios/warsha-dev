import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { cleanup, render } from '@testing-library/react';
import { I18nProvider } from '@warsha/i18n/v3';
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { indexExperts } from '../../copy/experts';
import { DAEMON_SPEC_KIT } from '../../copy/specKitFixture';

import { SpecKitView } from './SpecKitView';

const css = readFileSync(join(__dirname, 'inbox.css'), 'utf8');

/** The declaration block of the rule whose selector list contains `selector`. */
function ruleFor(selector: string): string {
  for (const match of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const selectors = match[1].split(',').map((s) => s.trim());
    if (selectors.includes(selector)) return match[2];
  }
  return '';
}

/** A daemon text in which every kind of value spans several lines. */
const MULTI_LINE_KIT = [
  DAEMON_SPEC_KIT.replace('Problem: People lose focus while working', 'Problem: People lose focus\nwhile working remotely')
    .replace('- audience [covered]: Students', '- audience [covered]: Students\nand remote workers\nwho study at night')
    .replace('- 25 minute focus timer', '- 25 minute focus timer\nwith a long break'),
  'Re-staffing request: add a designer\nfor the checkout',
].join('\n\n');

afterEach(() => {
  cleanup();
  document.head.querySelectorAll('style[data-test-inbox-css]').forEach((node) => node.remove());
});

/** Draw the Spec Kit with the real stylesheet loaded, in the given language. */
function drawWithStylesheet(locale: 'en' | 'ar', text: string): HTMLElement {
  const style = document.createElement('style');
  style.setAttribute('data-test-inbox-css', 'true');
  style.textContent = css;
  document.head.append(style);
  const { container } = render(
    <I18nProvider initialLocale={locale}>
      <SpecKitView text={text} index={indexExperts([])} />
    </I18nProvider>
  );
  return container;
}

/** Every element that directly holds a text node containing a line break. */
function elementsHoldingLineBreaks(root: HTMLElement): HTMLElement[] {
  const found: HTMLElement[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if ((node.textContent ?? '').includes('\n') && node.parentElement !== null) {
      found.push(node.parentElement);
    }
  }
  return found;
}

/**
 * Resolve effective CSS `white-space` by walking ancestors up to `stopAt`.
 * `white-space` inherits in browsers, whereas jsdom returns `""` on children when only an
 * ancestor rule sets it — checking only the direct element would false-alarm on nested `<span>`s.
 */
function effectiveWhiteSpace(el: HTMLElement, stopAt: HTMLElement): string {
  let cur: HTMLElement | null = el;
  while (cur) {
    const value = getComputedStyle(cur).whiteSpace;
    if (value !== '' && value !== 'inherit' && value !== 'unset') return value;
    if (cur === stopAt) break;
    cur = cur.parentElement;
  }
  return 'normal';
}

describe('Spec Kit line breaks (SH, SH-2)', () => {
  it('keeps every line of a multi-line answer, list item and re-staffing note', () => {
    // The re-staffing notes render as `<ul className="v3-spec-kit-notes"><li>`, so they rely on the `li` rule.
    expect(ruleFor('.v3-spec-kit dd')).toMatch(/white-space:\s*pre-line/);
    expect(ruleFor('.v3-spec-kit li')).toMatch(/white-space:\s*pre-line/);
  });

  it('declares each Spec Kit element rule only once', () => {
    const owners = [...css.matchAll(/([^{}]+)\{/g)]
      .flatMap((match) => match[1].split(','))
      .map((selector) => selector.trim())
      .filter((selector) => selector === '.v3-spec-kit dd' || selector === '.v3-spec-kit li');
    expect(owners.sort()).toEqual(['.v3-spec-kit dd', '.v3-spec-kit li']);
  });

  it.each(['en', 'ar'] as const)(
    'every element that holds a multi-line value is computed as pre-line when rendered (%s)',
    (locale) => {
      const container = drawWithStylesheet(locale, MULTI_LINE_KIT);
      const holders = elementsHoldingLineBreaks(container);
      // problem, one audience answer, one key feature, one re-staffing note.
      expect(holders.length).toBeGreaterThanOrEqual(4);
      for (const holder of holders) {
        expect(
          effectiveWhiteSpace(holder, container),
          `<${holder.tagName.toLowerCase()}> holding "${(holder.textContent ?? '').slice(0, 30)}"`
        ).toBe('pre-line');
      }
    }
  );

  it('would catch a rule that stops covering the elements the view renders', () => {
    const container = drawWithStylesheet('en', MULTI_LINE_KIT);
    const holder = elementsHoldingLineBreaks(container)[0];
    expect(effectiveWhiteSpace(holder, container)).toBe('pre-line');
    // The same document without the rule: the check above must see the difference.
    document.head.querySelectorAll('style[data-test-inbox-css]').forEach((node) => {
      node.textContent = (node.textContent ?? '').replace(/white-space:\s*pre-line;/g, 'white-space: normal;');
    });
    expect(effectiveWhiteSpace(holder, container)).not.toBe('pre-line');
  });

  it('renders plain-text Spec Kit fallback with sans font so Arabic text never uses monospace (I-3)', () => {
    expect(ruleFor('.v3-spec-kit-plain')).toMatch(/font-family:\s*var\(--w-font-sans\)/);
    const container = drawWithStylesheet('ar', 'مؤقت بومودورو بسيط');
    const pre = container.querySelector('pre');
    expect(pre).not.toBeNull();
    const fontFamily = getComputedStyle(pre as Element).fontFamily;
    expect(fontFamily).toContain('--w-font-sans');
    expect(fontFamily).not.toMatch(/monospace/i);
  });

  it('does not false-alarm on nested inline elements that inherit white-space, while still catching an explicit normal override', () => {
    const style = document.createElement('style');
    style.setAttribute('data-test-inbox-css', 'true');
    style.textContent = css;
    document.head.append(style);
    const { container } = render(
      <div className="v3-spec-kit">
        <dl>
          <dt>Problem</dt>
          <dd>
            <span data-testid="nested-inherited">{'line one\nline two'}</span>
            <p data-testid="nested-override" style={{ whiteSpace: 'normal' }}>{'line a\nline b'}</p>
          </dd>
        </dl>
      </div>
    );
    const inherited = container.querySelector('[data-testid="nested-inherited"]') as HTMLElement;
    const overridden = container.querySelector('[data-testid="nested-override"]') as HTMLElement;
    // jsdom itself leaves the nested span's direct whiteSpace blank; inheritance resolves to pre-line.
    expect(getComputedStyle(inherited).whiteSpace).toBe('');
    expect(effectiveWhiteSpace(inherited, container)).toBe('pre-line');
    expect(effectiveWhiteSpace(overridden, container)).toBe('normal');
  });
});
