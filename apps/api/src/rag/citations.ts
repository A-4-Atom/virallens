import { NOT_FOUND_RESPONSE } from './prompt.js';
import type { RetrievedChunk } from './retriever.js';

export interface VerifiedCitation {
  sourceId: string;
  documentId: string;
  documentName: string;
  versionNumber: number;
  pageStart: number;
  pageEnd: number;
  snippet: string;
  deleted?: boolean;
}

export interface CitationVerificationResult {
  cleanText: string;
  citations: VerifiedCitation[];
  refused: boolean;
  droppedInvalidIds: string[];
}

function makeSnippet(content: string, maxLen: number = 360): string {
  const compact = content.trim();
  if (compact.length <= maxLen) return compact;
  return compact.slice(0, maxLen).trimEnd() + '...';
}

export function isRefusalText(text: string): boolean {
  const lower = text.toLowerCase().trim();
  return (
    lower === NOT_FOUND_RESPONSE.toLowerCase() ||
    lower.startsWith("i couldn't find an answer") ||
    lower.startsWith('i could not find an answer') ||
    lower.startsWith('not found in your documents')
  );
}

/**
 * Verify all [Sn] citations emitted by the LLM against the actual retrieved chunks,
 * stripping/flagging hallucinated IDs and preventing exfiltration markdown images.
 */
export function verifyAndResolveCitations(
  rawResponse: string,
  retrievedChunks: RetrievedChunk[]
): CitationVerificationResult {
  // Defense in depth: strip remote markdown images (![alt](url)) to prevent exfiltration
  let sanitized = rawResponse.replace(/!\[([^\]]*)\]\([^)]+\)/g, '[image removed]');

  const bySourceId = new Map(retrievedChunks.map((c) => [c.sourceId, c]));
  const usedIds: string[] = [];
  const droppedInvalidIds: string[] = [];

  // Normalize any comma-separated citations like [S1, S2] -> [S1][S2]
  sanitized = sanitized.replace(/\[(S\d+(?:\s*,\s*S\d+)+)\]/g, (_m, group: string) =>
    group
      .split(',')
      .map((part) => `[${part.trim()}]`)
      .join('')
  );

  // Validate every [S#] marker
  sanitized = sanitized.replace(/\[(S\d+)\]/g, (full, id: string) => {
    if (bySourceId.has(id)) {
      if (!usedIds.includes(id)) {
        usedIds.push(id);
      }
      return full;
    }
    if (!droppedInvalidIds.includes(id)) {
      droppedInvalidIds.push(id);
    }
    return '';
  });

  const cleanText = sanitized
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([.,;!?])/g, '$1')
    .trim();
  const refused = isRefusalText(cleanText);

  if (refused) {
    return {
      cleanText: NOT_FOUND_RESPONSE,
      citations: [],
      refused: true,
      droppedInvalidIds,
    };
  }

  // If the model answered substantively without a single valid citation, enforce grounding warning
  let finalText = cleanText;
  if (usedIds.length === 0 && retrievedChunks.length > 0) {
    finalText = NOT_FOUND_RESPONSE;
    return {
      cleanText: finalText,
      citations: [],
      refused: true,
      droppedInvalidIds,
    };
  }

  const citations: VerifiedCitation[] = usedIds.map((id) => {
    const chunk = bySourceId.get(id)!;
    return {
      sourceId: chunk.sourceId,
      documentId: chunk.documentId,
      documentName: chunk.documentName,
      versionNumber: chunk.versionNumber,
      pageStart: chunk.pageStart,
      pageEnd: chunk.pageEnd,
      snippet: makeSnippet(chunk.content),
    };
  });

  return {
    cleanText: finalText,
    citations,
    refused: false,
    droppedInvalidIds,
  };
}
