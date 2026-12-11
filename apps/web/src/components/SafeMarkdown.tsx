'use client';

import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { VerifiedCitation } from '@/lib/api';

interface SafeMarkdownProps {
  content: string;
  citations?: VerifiedCitation[];
  onSelectCitation?: (citation: VerifiedCitation) => void;
}

function injectCitationLinks(text: string): string {
  // Replace [S1] tokens with markdown links to #cite-S1 so users can click inline citations
  return text.replace(/\[(S\d+)\]/g, '[$1](#cite-$1)');
}

export function SafeMarkdown({
  content,
  citations = [],
  onSelectCitation,
}: SafeMarkdownProps) {
  const citationMap = new Map(citations.map((c) => [c.sourceId, c]));
  const prepared = injectCitationLinks(content);

  return (
    <div className="prose-chat text-sm text-slate-800 break-words">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        disallowedElements={[
          'img',
          'script',
          'iframe',
          'object',
          'embed',
          'style',
          'form',
        ]}
        components={{
          a({ href, children }) {
            if (href && href.startsWith('#cite-')) {
              const sourceId = href.slice(6);
              const matched = citationMap.get(sourceId);
              if (matched && onSelectCitation) {
                return (
                  <button
                    type="button"
                    onClick={() => onSelectCitation(matched)}
                    className="mx-0.5 inline-flex items-center rounded bg-indigo-50 px-1.5 py-0.5 text-xs font-semibold text-indigo-700 ring-1 ring-indigo-200 hover:bg-indigo-100 transition-colors"
                    title={`${matched.documentName} (v${matched.versionNumber}, p.${matched.pageStart})`}
                  >
                    [{sourceId}]
                  </button>
                );
              }
              return (
                <span className="mx-0.5 inline-flex items-center rounded bg-slate-100 px-1.5 py-0.5 text-xs font-medium text-slate-600">
                  [{sourceId}]
                </span>
              );
            }

            const isSafeHttp =
              href &&
              (href.startsWith('https://') || href.startsWith('http://'));
            if (!isSafeHttp) {
              return <span className="underline">{children}</span>;
            }

            return (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-indigo-600 underline hover:text-indigo-800"
              >
                {children}
              </a>
            );
          },
        }}
      >
        {prepared}
      </ReactMarkdown>
    </div>
  );
}
