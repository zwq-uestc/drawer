import React from 'react';

function renderInline(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const regex = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  let lastIndex = 0;
  let m: RegExpExecArray | null;
  let key = 0;

  while ((m = regex.exec(text)) !== null) {
    if (m.index > lastIndex) {
      parts.push(text.slice(lastIndex, m.index));
    }
    const token = m[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(<code key={key++}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    }
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

export const SimpleMarkdown: React.FC<{ content: string; className?: string }> = React.memo(({
  content,
  className = '',
}) => {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let listItems: string[] = [];
  let quoteLines: string[] = [];
  let key = 0;

  const flushList = () => {
    if (listItems.length === 0) return;
    blocks.push(
      <ul key={key++}>
        {listItems.map((item, idx) => (
          <li key={idx}>{renderInline(item)}</li>
        ))}
      </ul>
    );
    listItems = [];
  };

  const flushQuote = () => {
    if (quoteLines.length === 0) return;
    blocks.push(
      <blockquote key={key++}>
        {quoteLines.map((ql, idx) => (
          <div key={idx}>{renderInline(ql)}</div>
        ))}
      </blockquote>
    );
    quoteLines = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();

    if (!trimmed) {
      flushList();
      flushQuote();
      continue;
    }

    if (trimmed.startsWith('>')) {
      flushList();
      quoteLines.push(trimmed.replace(/^>\s?/, ''));
      continue;
    } else {
      flushQuote();
    }

    if (/^[-*•]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
      listItems.push(trimmed.replace(/^(?:[-*•]|\d+\.)\s+/, ''));
      continue;
    } else {
      flushList();
    }

    if (trimmed === '---' || trimmed === '***') {
      flushList();
      flushQuote();
      blocks.push(<hr key={key++} />);
      continue;
    }

    if (trimmed.startsWith('### ')) {
      blocks.push(<h4 key={key++}>{renderInline(trimmed.slice(4))}</h4>);
    } else if (trimmed.startsWith('## ')) {
      blocks.push(<h3 key={key++}>{renderInline(trimmed.slice(3))}</h3>);
    } else if (trimmed.startsWith('# ')) {
      blocks.push(<h2 key={key++}>{renderInline(trimmed.slice(2))}</h2>);
    } else {
      blocks.push(<p key={key++}>{renderInline(line)}</p>);
    }
  }

  flushList();
  flushQuote();

  return <div className={`md break-words ${className}`}>{blocks}</div>;
});
