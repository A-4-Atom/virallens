import mammoth from 'mammoth';
import {
  extractBlocksFromText,
  type ExtractedBlock,
  type ExtractionResult,
} from './textExtractor.js';

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function stripTags(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

function htmlTableToMarkdown(tableHtml: string): string | null {
  const rowMatches = [...tableHtml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
  const rows: string[][] = [];

  for (const rowMatch of rowMatches) {
    const cellMatches = [
      ...rowMatch[1].matchAll(/<(td|th)\b[^>]*>([\s\S]*?)<\/\1>/gi),
    ];
    const cells = cellMatches.map((m) => stripTags(m[2]).replace(/\|/g, '\\|'));
    if (cells.length > 0) {
      rows.push(cells);
    }
  }

  if (rows.length === 0) return null;
  const colCount = Math.max(...rows.map((r) => r.length));
  const normalize = (r: string[]) => {
    const padded = [...r];
    while (padded.length < colCount) padded.push('');
    return `| ${padded.join(' | ')} |`;
  };

  const header = normalize(rows[0]);
  const separator = `| ${Array(colCount).fill('---').join(' | ')} |`;
  const body = rows.slice(1).map(normalize);
  return [header, separator, ...body].join('\n');
}

export async function extractFromDocxBuffer(
  buffer: Buffer
): Promise<ExtractionResult> {
  const result = await mammoth.convertToHtml({ buffer });
  const html = result.value;

  if (!html || stripTags(html).length === 0) {
    throw new Error('DOCX file contains no readable text');
  }

  const blocks: ExtractedBlock[] = [];
  const parts = html.split(/(<table\b[^>]*>[\s\S]*?<\/table>)/gi);

  for (const part of parts) {
    if (!part) continue;
    if (/^<table\b/i.test(part)) {
      const mdTable = htmlTableToMarkdown(part);
      if (mdTable) {
        blocks.push({ page: 1, type: 'table', content: mdTable });
      }
      continue;
    }

    const textWithBreaks = decodeHtmlEntities(
      part
        .replace(/<\/(p|h[1-6]|li|div|blockquote)>/gi, '\n')
        .replace(/<li\b[^>]*>/gi, '- ')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, '')
    );

    blocks.push(...extractBlocksFromText(textWithBreaks, 1));
  }

  if (blocks.length === 0) {
    throw new Error('DOCX file contains no readable text');
  }

  return { pageCount: 1, blocks };
}
