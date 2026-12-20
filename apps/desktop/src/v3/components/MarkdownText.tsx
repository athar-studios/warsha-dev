import React from 'react';

const HEADING_PATTERN = /^#{1,6}\s+(.+)$/;
const HEADING_PREFIX_PATTERN = /^#{1,6}\s+/;
const HR_PATTERN = /^(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
const UL_ITEM_PATTERN = /^(?:[-*•])\s+(.+)$/;
const UL_PREFIX_PATTERN = /^(?:[-*•])\s+/;
const OL_ITEM_PATTERN = /^(\d+)[.)]\s+(.+)$/;
const OL_PREFIX_PATTERN = /^\d+[.)]\s+/;

function leadingIndent(line: string): number {
  let count = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === ' ') count += 1;
    else if (line[i] === '\t') count += 2;
    else break;
  }
  return count;
}

function dedentLines(lines: string[]): string[] {
  const indents = lines.filter((line) => line.trim().length > 0).map(leadingIndent);
  const minIndent = indents.length > 0 ? Math.min(...indents) : 0;
  if (minIndent === 0) return lines;
  return lines.map((line) => {
    if (line.trim().length === 0) return '';
    let removed = 0;
    let idx = 0;
    while (idx < line.length && removed < minIndent) {
      if (line[idx] === ' ') {
        removed += 1;
        idx += 1;
      } else if (line[idx] === '\t') {
        removed += 2;
        idx += 1;
      } else {
        break;
      }
    }
    return line.slice(idx);
  });
}

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // Matches `code`, **bold**, __bold__, *italic*, _italic_ without backtracking explosions.
  const tokenPattern = /(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|(?<!\w)\*[^*\n]+\*(?!\w)|(?<!\w)_[^_\n]+_(?!\w))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenPattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${idx++}`;
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    } else if (
      (token.startsWith('**') && token.endsWith('**')) ||
      (token.startsWith('__') && token.endsWith('__'))
    ) {
      nodes.push(<strong key={key}>{renderInline(token.slice(2, -2), `${key}-b`)}</strong>);
    } else {
      nodes.push(<em key={key}>{renderInline(token.slice(1, -1), `${key}-i`)}</em>);
    }
    lastIndex = tokenPattern.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

interface OlItem {
  text: string;
  children: Block[];
}

type Block =
  | { kind: 'heading'; text: string }
  | { kind: 'hr' }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; start: number; items: OlItem[] }
  | { kind: 'paragraph'; lines: string[] };

function parseMarkdownBlocks(text: string): Block[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i] ?? '';
    const trimmed = raw.trim();
    if (!trimmed) {
      i++;
      continue;
    }

    const headingMatch = HEADING_PATTERN.exec(trimmed);
    if (headingMatch) {
      blocks.push({ kind: 'heading', text: (headingMatch[1] ?? '').trim() });
      i++;
      continue;
    }

    if (HR_PATTERN.test(trimmed)) {
      blocks.push({ kind: 'hr' });
      i++;
      continue;
    }

    if (UL_PREFIX_PATTERN.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const line = (lines[i] ?? '').trim();
        if (HR_PATTERN.test(line)) break;
        const bullet = UL_ITEM_PATTERN.exec(line);
        if (!bullet) break;
        items.push((bullet[1] ?? '').trim());
        i++;
      }
      blocks.push({ kind: 'ul', items });
      continue;
    }

    const firstOrdered = OL_ITEM_PATTERN.exec(trimmed);
    if (firstOrdered) {
      const baseIndent = leadingIndent(raw);
      const start = Number.parseInt(firstOrdered[1] ?? '1', 10);
      const rawItems: Array<{ text: string; subLines: string[] }> = [];

      while (i < lines.length) {
        const curRaw = lines[i] ?? '';
        const curTrimmed = curRaw.trim();

        if (!curTrimmed) {
          let lookahead = i + 1;
          while (lookahead < lines.length && !(lines[lookahead] ?? '').trim()) {
            lookahead++;
          }
          if (lookahead >= lines.length) break;
          const nextRaw = lines[lookahead] ?? '';
          const nextTrimmed = nextRaw.trim();
          const nextIndent = leadingIndent(nextRaw);
          if (HR_PATTERN.test(nextTrimmed) || HEADING_PATTERN.test(nextTrimmed)) break;
          if (nextIndent >= baseIndent + 2 && rawItems.length > 0) {
            rawItems[rawItems.length - 1]?.subLines.push('');
            i = lookahead;
            continue;
          }
          if (nextIndent < baseIndent + 2 && OL_ITEM_PATTERN.test(nextTrimmed)) {
            i = lookahead;
            continue;
          }
          break;
        }

        if (HR_PATTERN.test(curTrimmed) || HEADING_PATTERN.test(curTrimmed)) break;

        const curIndent = leadingIndent(curRaw);
        if (curIndent < baseIndent + 2) {
          const ordered = OL_ITEM_PATTERN.exec(curTrimmed);
          if (!ordered) break;
          rawItems.push({ text: (ordered[2] ?? '').trim(), subLines: [] });
          i++;
          continue;
        }

        if (rawItems.length === 0) break;
        rawItems[rawItems.length - 1]?.subLines.push(curRaw);
        i++;
      }

      const items: OlItem[] = rawItems.map((item) => ({
        text: item.text,
        children:
          item.subLines.length > 0
            ? parseMarkdownBlocks(dedentLines(item.subLines).join('\n'))
            : [],
      }));
      blocks.push({ kind: 'ol', start, items });
      continue;
    }

    const paragraphLines: string[] = [];
    while (i < lines.length) {
      const line = (lines[i] ?? '').trim();
      if (
        !line ||
        HEADING_PREFIX_PATTERN.test(line) ||
        HR_PATTERN.test(line) ||
        UL_PREFIX_PATTERN.test(line) ||
        OL_PREFIX_PATTERN.test(line)
      ) {
        break;
      }
      paragraphLines.push(line);
      i++;
    }
    blocks.push({ kind: 'paragraph', lines: paragraphLines });
  }

  return blocks;
}

function renderBlocks(blocks: Block[], keyPrefix: string): React.ReactNode[] {
  return blocks.map((block, blockIdx) => {
    const key = `${keyPrefix}-${blockIdx}`;
    if (block.kind === 'heading') {
      return (
        <h4 key={key} dir="auto">
          {renderInline(block.text, `${key}-h`)}
        </h4>
      );
    }
    if (block.kind === 'hr') {
      return <hr key={key} className="v3-md-hr" />;
    }
    if (block.kind === 'ul') {
      return (
        <ul key={key}>
          {block.items.map((item, itemIdx) => (
            <li key={itemIdx} dir="auto">
              {renderInline(item, `${key}-ul-${itemIdx}`)}
            </li>
          ))}
        </ul>
      );
    }
    if (block.kind === 'ol') {
      return (
        <ol key={key} start={block.start !== 1 ? block.start : undefined}>
          {block.items.map((item, itemIdx) => (
            <li key={itemIdx} dir="auto">
              {renderInline(item.text, `${key}-ol-${itemIdx}`)}
              {item.children.length > 0
                ? renderBlocks(item.children, `${key}-ol-${itemIdx}-sub`)
                : null}
            </li>
          ))}
        </ol>
      );
    }
    return (
      <p key={key} dir="auto">
        {block.lines.map((line, lineIdx) => (
          <React.Fragment key={lineIdx}>
            {lineIdx > 0 && <br />}
            {renderInline(line, `${key}-p-${lineIdx}`)}
          </React.Fragment>
        ))}
      </p>
    );
  });
}

/**
 * Pure-React Markdown subset renderer for human-facing daemon prose (headings,
 * horizontal rules, lists, paragraphs, **bold**, *italic*, `code`). Never uses
 * dangerouslySetInnerHTML, so untrusted text stays escaped while raw Markdown
 * syntax never leaks on screen.
 */
export interface MarkdownTextProps {
  text: string;
  className?: string;
  'data-testid'?: string;
}

/**
 * Safe structured Markdown subset renderer for HR/advisory assessments (`Chain RAA`, Item 2).
 * Renders headings, horizontal rules, bullet lists, numbered lists, paragraphs, and inline
 * bold/italic/code using React elements rather than `dangerouslySetInnerHTML` or raw `<pre>`.
 */
export function MarkdownText({
  text,
  className,
  'data-testid': testId,
}: MarkdownTextProps): React.ReactElement {
  const blocks = parseMarkdownBlocks(text);
  return (
    <div className={className ? `v3-markdown ${className}` : 'v3-markdown'} data-testid={testId}>
      {renderBlocks(blocks, 'b')}
    </div>
  );
}
