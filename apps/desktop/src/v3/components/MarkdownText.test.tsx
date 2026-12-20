import { render } from '@testing-library/react';
import React from 'react';
import { describe, expect, it } from 'vitest';

import { MarkdownText } from './MarkdownText';

describe('MarkdownText', () => {
  it('renders standalone horizontal rule lines (---, ***, ___, spaced) as <hr class="v3-md-hr"> without colliding with lists (R-RES-7)', () => {
    const md = [
      'Intro line',
      '---',
      'After dashes',
      '',
      '***',
      '',
      '___',
      '',
      '- - -',
      '* * *',
      '_ _ _',
      '- Actual bullet item',
      '- - -',
      '-- Not an HR (only two dashes)',
      '--- not an HR either',
    ].join('\n');

    const { container } = render(<MarkdownText text={md} />);
    const hrs = container.querySelectorAll('hr.v3-md-hr');
    expect(hrs).toHaveLength(7);

    const listItems = [...container.querySelectorAll('ul li')].map((li) => li.textContent);
    expect(listItems).toEqual(['Actual bullet item']);

    const paragraphs = [...container.querySelectorAll('p')].map((p) => p.textContent);
    expect(paragraphs.some((p) => p?.includes('-- Not an HR'))).toBe(true);
    expect(paragraphs.some((p) => p?.includes('--- not an HR either'))).toBe(true);
  });

  it('preserves ordered list numbering when sub-bullets or nested content are indented inside items (R-RES-8)', () => {
    const md = [
      '1. **Frontend Developer** (`frontend-developer`)',
      '   - Builds the UI',
      '   - Ensures RTL layout',
      '2. **Backend Engineer** (`backend-engineer`)',
      '   - Designs APIs',
      '3. **QA Engineer** (`qa-engineer`)',
      '   - Verifies test coverage',
    ].join('\n');

    const { container } = render(<MarkdownText text={md} />);
    const ols = container.querySelectorAll(':scope > div > ol');
    expect(ols).toHaveLength(1);
    expect(ols[0]?.getAttribute('start')).toBeNull();

    const topItems = ols[0]?.querySelectorAll(':scope > li') ?? [];
    expect(topItems).toHaveLength(3);
    expect(topItems[0]?.querySelector('strong')?.textContent).toBe('Frontend Developer');
    expect(topItems[0]?.querySelectorAll('ul li')).toHaveLength(2);
    expect(topItems[1]?.querySelector('strong')?.textContent).toBe('Backend Engineer');
    expect(topItems[1]?.querySelectorAll('ul li')).toHaveLength(1);
    expect(topItems[2]?.querySelector('strong')?.textContent).toBe('QA Engineer');
    expect(topItems[2]?.querySelectorAll('ul li')).toHaveLength(1);
  });

  it('preserves ordered list numbering with <ol start={...}> across unindented bullets, paragraphs, and headings (R-RES-8)', () => {
    const md = [
      '1. First member',
      '- Unindented note for first',
      '2. Second member',
      '',
      'Explanatory paragraph between steps.',
      '',
      '3. Third member',
      '4. Fourth member',
    ].join('\n');

    const { container } = render(<MarkdownText text={md} />);
    const ols = [...container.querySelectorAll('ol')];
    expect(ols).toHaveLength(3);
    expect(ols[0]?.start).toBe(1);
    expect(ols[1]?.getAttribute('start')).toBe('2');
    expect(ols[2]?.getAttribute('start')).toBe('3');
    expect(ols[2]?.querySelectorAll('li')).toHaveLength(2);
  });

  it('keeps blank-line-separated ordered items in a single <ol> and respects non-1 initial start', () => {
    const md = ['3. Third step', '', '4. Fourth step', '', '5. Fifth step'].join('\n');
    const { container } = render(<MarkdownText text={md} />);
    const ols = container.querySelectorAll('ol');
    expect(ols).toHaveLength(1);
    expect(ols[0]?.getAttribute('start')).toBe('3');
    expect(ols[0]?.querySelectorAll('li')).toHaveLength(3);
  });
});
