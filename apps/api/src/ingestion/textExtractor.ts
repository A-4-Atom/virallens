export interface ExtractedBlock {
  page: number;
  type: 'text' | 'table';
  content: string;
}

export interface ExtractionResult {
  pageCount: number;
  blocks: ExtractedBlock[];
}

function isMarkdownTableSeparator(line: string): boolean {
  return /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(line);
}

function isMarkdownTableRow(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.includes('|') && trimmed.replace(/[^|]/g, '').length >= 2;
}

export function extractBlocksFromText(
  rawText: string,
  pageNumber: number = 1
): ExtractedBlock[] {
  const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  const blocks: ExtractedBlock[] = [];
  let textBuffer: string[] = [];
  let i = 0;

  const flushText = () => {
    const joined = textBuffer.join('\n').trim();
    if (joined.length > 0) {
      blocks.push({ page: pageNumber, type: 'text', content: joined });
    }
    textBuffer = [];
  };

  while (i < lines.length) {
    if (
      i + 1 < lines.length &&
      isMarkdownTableRow(lines[i]) &&
      isMarkdownTableSeparator(lines[i + 1])
    ) {
      flushText();
      const tableLines: string[] = [lines[i].trim(), lines[i + 1].trim()];
      i += 2;
      while (i < lines.length && isMarkdownTableRow(lines[i])) {
        tableLines.push(lines[i].trim());
        i++;
      }
      blocks.push({
        page: pageNumber,
        type: 'table',
        content: tableLines.join('\n'),
      });
      continue;
    }

    textBuffer.push(lines[i]);
    i++;
  }

  flushText();
  return blocks;
}

export function extractFromTextBuffer(buffer: Buffer): ExtractionResult {
  const text = buffer.toString('utf8').trim();
  if (!text) {
    throw new Error('Document contains no readable text');
  }
  const blocks = extractBlocksFromText(text, 1);
  if (blocks.length === 0) {
    throw new Error('Document contains no readable text');
  }
  return { pageCount: 1, blocks };
}
