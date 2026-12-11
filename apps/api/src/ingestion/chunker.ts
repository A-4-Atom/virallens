import type { ExtractedBlock } from './textExtractor.js';

export interface DocumentChunk {
  chunkIndex: number;
  chunkType: 'text' | 'table';
  pageStart: number;
  pageEnd: number;
  content: string;
}

const TARGET_TEXT_CHARS = 1500;
const MAX_TEXT_CHARS = 2100;
const OVERLAP_CHARS = 200;
const MAX_TABLE_CHARS = 3200;

function wordSafeOverlap(text: string, overlapChars: number): string {
  if (text.length <= overlapChars) return text.trim();
  const raw = text.slice(-overlapChars);
  const firstBreak = raw.search(/\s+/);
  if (firstBreak === -1 || firstBreak > raw.length - 20) {
    return raw.trim();
  }
  return raw.slice(firstBreak).trim();
}

function splitParagraphs(text: string): string[] {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  const pieces: string[] = [];
  for (const para of paragraphs) {
    if (para.length <= MAX_TEXT_CHARS) {
      pieces.push(para);
      continue;
    }
    // Split oversized paragraphs on sentence boundaries or hard length
    const sentences = para.split(/(?<=[.!?])\s+/);
    let buf = '';
    for (const sentence of sentences) {
      if (sentence.length > MAX_TEXT_CHARS) {
        if (buf) {
          pieces.push(buf.trim());
          buf = '';
        }
        for (let i = 0; i < sentence.length; i += TARGET_TEXT_CHARS) {
          pieces.push(sentence.slice(i, i + TARGET_TEXT_CHARS).trim());
        }
        continue;
      }
      if ((buf + ' ' + sentence).trim().length > TARGET_TEXT_CHARS) {
        if (buf) pieces.push(buf.trim());
        buf = sentence;
      } else {
        buf = buf ? `${buf} ${sentence}` : sentence;
      }
    }
    if (buf.trim()) pieces.push(buf.trim());
  }

  return pieces;
}

function splitLargeTable(
  tableMarkdown: string,
  page: number
): Omit<DocumentChunk, 'chunkIndex'>[] {
  if (tableMarkdown.length <= MAX_TABLE_CHARS) {
    return [
      {
        chunkType: 'table',
        pageStart: page,
        pageEnd: page,
        content: tableMarkdown,
      },
    ];
  }

  const lines = tableMarkdown.split('\n').filter((l) => l.trim().length > 0);
  if (lines.length <= 3) {
    return [
      {
        chunkType: 'table',
        pageStart: page,
        pageEnd: page,
        content: tableMarkdown,
      },
    ];
  }

  const headerPrefix = `${lines[0]}\n${lines[1]}`;
  const dataRows = lines.slice(2);
  const chunks: Omit<DocumentChunk, 'chunkIndex'>[] = [];
  let currentRows: string[] = [];
  let currentLen = headerPrefix.length;

  for (const row of dataRows) {
    if (
      currentRows.length > 0 &&
      currentLen + row.length + 1 > MAX_TABLE_CHARS
    ) {
      chunks.push({
        chunkType: 'table',
        pageStart: page,
        pageEnd: page,
        content: `${headerPrefix}\n${currentRows.join('\n')}`,
      });
      currentRows = [row];
      currentLen = headerPrefix.length + row.length + 1;
    } else {
      currentRows.push(row);
      currentLen += row.length + 1;
    }
  }

  if (currentRows.length > 0) {
    chunks.push({
      chunkType: 'table',
      pageStart: page,
      pageEnd: page,
      content: `${headerPrefix}\n${currentRows.join('\n')}`,
    });
  }

  return chunks;
}

/**
 * Chunk extracted blocks while preserving page provenance and keeping Markdown tables whole
 * (repeating header rows if an unusually large table must be split across chunks).
 */
export function chunkExtractedBlocks(
  blocks: ExtractedBlock[]
): DocumentChunk[] {
  const chunks: DocumentChunk[] = [];
  let pendingText = '';
  let pendingPageStart = 1;
  let pendingPageEnd = 1;

  const flushPendingText = () => {
    const trimmed = pendingText.trim();
    if (trimmed.length > 0) {
      chunks.push({
        chunkIndex: chunks.length,
        chunkType: 'text',
        pageStart: pendingPageStart,
        pageEnd: pendingPageEnd,
        content: trimmed,
      });
    }
    pendingText = '';
  };

  for (const block of blocks) {
    if (block.type === 'table') {
      flushPendingText();
      const tableChunks = splitLargeTable(block.content, block.page);
      for (const tc of tableChunks) {
        chunks.push({
          ...tc,
          chunkIndex: chunks.length,
        });
      }
      continue;
    }

    const pieces = splitParagraphs(block.content);
    for (const piece of pieces) {
      if (!pendingText) {
        pendingText = piece;
        pendingPageStart = block.page;
        pendingPageEnd = block.page;
        continue;
      }

      if (pendingText.length + piece.length + 2 <= TARGET_TEXT_CHARS) {
        pendingText = `${pendingText}\n\n${piece}`;
        pendingPageEnd = block.page;
      } else {
        const overlap = wordSafeOverlap(pendingText, OVERLAP_CHARS);
        flushPendingText();
        if (overlap.length > 40 && overlap.length + piece.length + 2 <= MAX_TEXT_CHARS) {
          pendingText = `${overlap}\n\n${piece}`;
          pendingPageStart = Math.max(pendingPageEnd, block.page - 1);
        } else {
          pendingText = piece;
          pendingPageStart = block.page;
        }
        pendingPageEnd = block.page;
      }
    }
  }

  flushPendingText();
  return chunks;
}
