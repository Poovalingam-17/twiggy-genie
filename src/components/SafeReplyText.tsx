"use client";

import type { ReactNode } from "react";

/**
 * Safely renders lightweight markdown (**bold**, *italic*, `code`, and bullet lists)
 * as React elements — NEVER uses dangerouslySetInnerHTML. Any raw HTML tags in
 * untrusted restaurant or dish text are automatically escaped as plain text by React.
 */
function renderInline(line: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*([^*]+)\*\*|`([^`]+)`|\*([^*\n]+)\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = pattern.exec(line)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(line.slice(lastIndex, match.index));
    }
    const key = `${keyPrefix}-${idx++}`;
    if (match[2] !== undefined) {
      nodes.push(
        <strong key={key} className="font-semibold text-[#14213D]">
          {match[2]}
        </strong>,
      );
    } else if (match[3] !== undefined) {
      nodes.push(
        <code key={key} className="bg-[#14213D]/6 px-1 py-0.5 font-mono text-[12px]">
          {match[3]}
        </code>,
      );
    } else if (match[4] !== undefined) {
      nodes.push(<em key={key}>{match[4]}</em>);
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < line.length) {
    nodes.push(line.slice(lastIndex));
  }
  return nodes;
}

export default function SafeReplyText({ text }: { text: string }) {
  const lines = text.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let listItems: string[] = [];
  let blockIdx = 0;

  const flushList = () => {
    if (listItems.length === 0) return;
    const key = `ul-${blockIdx++}`;
    blocks.push(
      <ul key={key} className="my-1.5 list-disc space-y-1 pl-5">
        {listItems.map((item, i) => (
          <li key={`${key}-${i}`}>{renderInline(item, `${key}-${i}`)}</li>
        ))}
      </ul>,
    );
    listItems = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const bulletMatch = /^(?:[-*•])\s+(.+)$/.exec(trimmed);
    if (bulletMatch?.[1]) {
      listItems.push(bulletMatch[1]);
      continue;
    }

    flushList();
    if (!trimmed) {
      blocks.push(<div key={`sp-${blockIdx++}`} className="h-2" aria-hidden="true" />);
      continue;
    }

    // Strip leading markdown heading hashes cleanly instead of showing raw ###
    const headingMatch = /^#{1,4}\s+(.+)$/.exec(trimmed);
    if (headingMatch?.[1]) {
      blocks.push(
        <p key={`h-${blockIdx++}`} className="font-semibold text-[#14213D]">
          {renderInline(headingMatch[1], `h-${blockIdx}`)}
        </p>,
      );
      continue;
    }

    blocks.push(
      <p key={`p-${blockIdx++}`} className="leading-relaxed">
        {renderInline(trimmed, `p-${blockIdx}`)}
      </p>,
    );
  }
  flushList();

  return <div className="space-y-0.5 text-sm text-[#14213D]/95">{blocks}</div>;
}
