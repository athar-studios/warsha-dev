import { render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it } from 'vitest';

import { MarkdownText } from './MarkdownText';

function ordinals(list: HTMLOListElement): number[] {
  return Array.from(list.children, (item, index) =>
    item.hasAttribute('value') ? Number(item.getAttribute('value')) : list.start + index
  );
}

describe('R-RES-7', () => {
  it.each(['---', '***', '___', '- - -', '* * *', '_ _ _'])(
    'renders %s as one semantic separator',
    (marker) => {
      const { container } = render(<MarkdownText text={marker} />);
      expect(screen.getAllByRole('separator')).toHaveLength(1);
      expect(container.textContent).toBe('');
      expect(screen.getByRole('separator').getAttribute('aria-hidden')).not.toBe('true');
    }
  );

  it.each([
    ['before', 'after', '\n'],
    ['قبل', 'بعد', '\n'],
    ['before', 'after', '\r\n'],
    ['قبل', 'بعد', '\n\n'],
  ])('preserves paragraphs and inline markup around separator: %s', (before, after, newline) => {
    const { container } = render(
      <MarkdownText
        text={`**${before}** *em* \`code\`${newline}---${newline}**${after}** *em* \`code\``}
      />
    );
    const root = container.firstElementChild!;
    expect(Array.from(root.children, (node) => node.tagName)).toEqual(['P', 'HR', 'P']);
    expect(screen.getAllByRole('separator')).toHaveLength(1);
    for (const [index, text] of [before, after].entries()) {
      const paragraph = root.querySelectorAll('p')[index]!;
      expect(paragraph.textContent).toBe(`${text} em code`);
      expect(paragraph.querySelector('strong')?.textContent).toBe(text);
      expect(paragraph.querySelector('em')?.textContent).toBe('em');
      expect(paragraph.querySelector('code')?.textContent).toBe('code');
      expect(paragraph.getAttribute('dir')).toBe('auto');
    }
  });

  it.each(['--', '- item', 'a --- b', '-*_', '***word'])(
    'does not classify %s as a separator',
    (text) => {
      const { container } = render(<MarkdownText text={text} />);
      expect(screen.queryByRole('separator')).toBeNull();
      if (text === '- item') {
        expect(container.querySelector('ul > li')?.textContent).toBe('item');
        expect(container.querySelector('ol')).toBeNull();
      } else {
        expect(container.textContent).toBe(text);
      }
    }
  );
});

describe('R-RES-8', () => {
  for (const punctuation of ['.', ')']) {
    it.each([1, 3, 10])('retains explicit start %i with ' + punctuation, (start) => {
      const { container } = render(
        <MarkdownText text={`${start}${punctuation} First\n${start + 1}${punctuation} Second`} />
      );
      const list = container.querySelector('ol')!;
      expect(list.start).toBe(start);
      expect(ordinals(list)).toEqual([start, start + 1]);
    });
  }

  it.each([
    '1. First\n  - Detail\n3. Third\n  Explanation\n10) Tenth',
    '1. First\n\nExplanation\n\n3. Third\n\nMore explanation\n\n10) Tenth',
  ])('preserves interrupted starts and all content: %s', (text) => {
    const { container } = render(<MarkdownText text={text} />);
    const lists = Array.from(container.querySelectorAll('ol'));
    expect(lists.map((list) => list.start)).toEqual([1, 3, 10]);
    expect(lists.flatMap(ordinals)).toEqual([1, 3, 10]);
    expect(lists.map((list) => list.textContent)).toEqual(['First', 'Third', 'Tenth']);
    expect(container.textContent).toContain('Explanation');
    const content = container.textContent!;
    expect(content.indexOf('First')).toBeLessThan(content.indexOf('Third'));
    expect(content.indexOf('Third')).toBeLessThan(content.indexOf('Tenth'));
    if (text.includes('Detail'))
      expect(container.querySelector('ul > li')?.textContent).toBe('Detail');
  });

  it('preserves contiguous lists, explicit restarts, bullets and ordinary prose', () => {
    const { container } = render(
      <MarkdownText
        text={'1. First\n2. Second\n\nBreak\n\n1. Restart\n- Bullet\nThere are 10 people.'}
      />
    );
    const lists = Array.from(container.querySelectorAll('ol'));
    expect(lists.map((list) => list.start)).toEqual([1, 1]);
    expect(lists.map(ordinals)).toEqual([[1, 2], [1]]);
    expect(container.querySelector('ul > li')?.textContent).toBe('Bullet');
    expect(container.querySelectorAll('p')[1]?.textContent).toBe('There are 10 people.');
  });

  it.each(['English assessment', 'تقييم الفريق'])(
    'escapes untrusted bilingual inline content: %s',
    (text) => {
      const { container } = render(
        <MarkdownText
          text={`3. **${text}** *em* \`code\` <img src=x onerror=alert(1)>\n\n${text} <script>alert(1)</script>`}
        />
      );
      expect(container.querySelector('ol')?.start).toBe(3);
      expect(container.querySelector('strong')?.textContent).toBe(text);
      expect(container.querySelector('em')?.textContent).toBe('em');
      expect(container.querySelector('code')?.textContent).toBe('code');
      expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
      expect(container.textContent).toContain('<script>alert(1)</script>');
      expect(container.querySelector('img, script, [onerror], [onclick]')).toBeNull();
      for (const node of container.querySelectorAll('li, p'))
        expect(node.getAttribute('dir')).toBe('auto');
    }
  );
});
