import React from 'react';

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // Matches `code`, **bold**, __bold__, *italic*, _italic_ without backtracking explosions.
  const tokenPattern =
    /(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|(?<!\w)\*[^*\n]+\*(?!\w)|(?<!\w)_[^_\n]+_(?!\w))/g;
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

type Block =
  | { kind: 'hr' }
  | { kind: 'heading'; text: string }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; start: number; items: string[] }
  | { kind: 'paragraph'; lines: string[] };

function isHorizontalRule(line: string): boolean {
  return /^(?:-(?:\s*-){2,}|\*(?:\s*\*){2,}|_(?:\s*_){2,})$/.test(line);
}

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

    if (isHorizontalRule(trimmed)) {
      blocks.push({ kind: 'hr' });
      i++;
      continue;
    }

    const headingMatch = /^#{1,6}\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push({ kind: 'heading', text: (headingMatch[1] ?? '').trim() });
      i++;
      continue;
    }

    if (/^(?:[-*•])\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const line = (lines[i] ?? '').trim();
        if (isHorizontalRule(line)) break;
        const bullet = /^(?:[-*•])\s+(.+)$/.exec(line);
        if (!bullet) break;
        items.push((bullet[1] ?? '').trim());
        i++;
      }
      blocks.push({ kind: 'ul', items });
      continue;
    }

    if (/^\d+[.)]\s+/.test(trimmed)) {
      const start = Number.parseInt(trimmed, 10);
      const items: string[] = [];
      while (i < lines.length) {
        const line = (lines[i] ?? '').trim();
        const ordered = /^\d+[.)]\s+(.+)$/.exec(line);
        if (!ordered) break;
        items.push((ordered[1] ?? '').trim());
        i++;
      }
      blocks.push({ kind: 'ol', start, items });
      continue;
    }

    const paragraphLines: string[] = [];
    while (i < lines.length) {
      const line = (lines[i] ?? '').trim();
      if (
        !line ||
        isHorizontalRule(line) ||
        /^#{1,6}\s+/.test(line) ||
        /^(?:[-*•])\s+/.test(line) ||
        /^\d+[.)]\s+/.test(line)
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

/**
 * Pure-React Markdown subset renderer for human-facing daemon prose (headings,
 * lists, paragraphs, **bold**, *italic*, `code`). Never uses dangerouslySetInnerHTML,
 * so untrusted text stays escaped while raw Markdown syntax never leaks on screen.
 */
export interface MarkdownTextProps {
  text: string;
  className?: string;
  'data-testid'?: string;
}

/**
 * Safe structured Markdown subset renderer for HR/advisory assessments (`Chain RAA`, Item 2).
 * Renders headings, bullet lists, numbered lists, paragraphs, and inline bold/italic/code
 * using React elements rather than `dangerouslySetInnerHTML` or raw `<pre>`.
 */
export function MarkdownText({
  text,
  className,
  'data-testid': testId,
}: MarkdownTextProps): React.ReactElement {
  const blocks = parseMarkdownBlocks(text);
  return (
    <div className={className ? `v3-markdown ${className}` : 'v3-markdown'} data-testid={testId}>
      {blocks.map((block, blockIdx) => {
        if (block.kind === 'hr') return <hr key={blockIdx} />;
        if (block.kind === 'heading') {
          return (
            <h4 key={blockIdx} dir="auto">
              {renderInline(block.text, `h-${blockIdx}`)}
            </h4>
          );
        }
        if (block.kind === 'ul') {
          return (
            <ul key={blockIdx}>
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx} dir="auto">
                  {renderInline(item, `ul-${blockIdx}-${itemIdx}`)}
                </li>
              ))}
            </ul>
          );
        }
        if (block.kind === 'ol') {
          return (
            <ol key={blockIdx} start={block.start}>
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx} dir="auto">
                  {renderInline(item, `ol-${blockIdx}-${itemIdx}`)}
                </li>
              ))}
            </ol>
          );
        }
        return (
          <p key={blockIdx} dir="auto">
            {block.lines.map((line, lineIdx) => (
              <React.Fragment key={lineIdx}>
                {lineIdx > 0 && <br />}
                {renderInline(line, `p-${blockIdx}-${lineIdx}`)}
              </React.Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}
