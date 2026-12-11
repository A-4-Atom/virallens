import type { ExtractedBlock, ExtractionResult } from './textExtractor.js';

export interface PositionedToken {
  text: string;
  x: number;
  y: number;
  width: number;
  fontName?: string;
}

interface VisualLine {
  y: number;
  tokens: PositionedToken[];
  cells: Array<{ x: number; text: string }>;
}

const Y_TOLERANCE = 3.5;
const COLUMN_GAP_THRESHOLD = 14;
const COLUMN_CLUSTER_TOLERANCE = 16;

const SPECIAL_SHIFTED_GLYPHS: Record<number, string> = {
  133: '£',
  179: '“',
  180: '‘',
  181: '”',
  182: '’',
  191: 'fi',
  192: 'fl',
};

function englishReadabilityScore(text: string): number {
  let score = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c > 0 && c < 32) {
      score -= 4; // Control characters are never valid prose
    } else if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) {
      score += 2;
    } else if (c === 32) {
      score += 1.5;
    } else if (c >= 48 && c <= 57) {
      score += 1;
    } else if (c === 44 || c === 46 || c === 58 || c === 45) {
      score += 0.5;
    } else if (c === 91 || c === 92 || c === 93 || c === 94 || c === 95 || c === 123 || c === 125) {
      score -= 1.5;
    }
  }
  return score;
}

function decodeShifted29(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 32) {
      // pdfjs normalizes some separator/bracket control codes to 0x20; preserve as space
      out += ' ';
    } else if (code >= 3 && code <= 97) {
      out += String.fromCharCode(code + 29);
    } else if (SPECIAL_SHIFTED_GLYPHS[code]) {
      out += SPECIAL_SHIFTED_GLYPHS[code];
    } else {
      out += text[i];
    }
  }
  return out;
}

/**
 * Repair PDF fonts whose missing ToUnicode CMap causes TrueType glyph indices
 * to be extracted shifted by -29 (where ASCII space 32 appears as \x03).
 */
export function repairGlyphShiftedTokens(
  tokens: PositionedToken[]
): PositionedToken[] {
  const byFont = new Map<string, string[]>();
  for (const t of tokens) {
    if (!t.fontName || !t.text) continue;
    const arr = byFont.get(t.fontName) ?? [];
    arr.push(t.text);
    byFont.set(t.fontName, arr);
  }

  const shiftedFonts = new Set<string>();
  for (const [fontName, samples] of byFont.entries()) {
    const joined = samples.join('');
    let ctrlCount = 0;
    for (let i = 0; i < joined.length; i++) {
      const code = joined.charCodeAt(i);
      if (code > 0 && code < 32) ctrlCount++;
    }
    if (ctrlCount === 0) continue;

    const decoded = decodeShifted29(joined);
    if (englishReadabilityScore(decoded) > englishReadabilityScore(joined)) {
      shiftedFonts.add(fontName);
    }
  }

  if (shiftedFonts.size === 0) {
    return tokens;
  }

  return tokens.map((t) =>
    t.fontName && shiftedFonts.has(t.fontName)
      ? { ...t, text: decodeShifted29(t.text) }
      : t
  );
}

/**
 * Remove duplicate drop-shadow/stroke glyphs drawn at identical or overlapping coordinates.
 */
export function deduplicateOverlappingTokens(
  tokens: PositionedToken[]
): PositionedToken[] {
  const seenExact = new Set<string>();
  const unique: PositionedToken[] = [];

  for (const tok of tokens) {
    if (!tok.text) continue;
    const key = `${Math.round(tok.x)}:${Math.round(tok.y)}:${tok.text}`;
    if (seenExact.has(key)) continue;
    seenExact.add(key);
    unique.push(tok);
  }

  // Drop single-character ghost glyphs overlapping inside a wider multi-char token at same Y
  return unique.filter((tok) => {
    const trimmed = tok.text.trim();
    if (trimmed.length > 2) return true;
    return !unique.some((other) => {
      if (other === tok || other.text.trim().length <= 3) return false;
      if (Math.abs(other.y - tok.y) > 2) return false;
      const otherEnd = other.x + Math.max(other.width, other.text.length * 4);
      const tokEnd = tok.x + Math.max(tok.width, tok.text.length * 3);
      return (
        tok.x >= other.x - 2 &&
        tokEnd <= otherEnd + 2 &&
        other.text.includes(trimmed)
      );
    });
  });
}

/**
 * Group positioned PDF text tokens into visual horizontal lines and split each line
 * into cell segments wherever there is a wide horizontal gap.
 */
export function buildVisualLines(tokens: PositionedToken[]): VisualLine[] {
  const repaired = deduplicateOverlappingTokens(
    repairGlyphShiftedTokens(tokens)
  );
  const nonEmpty = repaired.filter((t) => t.text.trim().length > 0);
  if (nonEmpty.length === 0) return [];

  // PDF Y coordinates run bottom-to-top, so descending Y = top-to-bottom reading order
  const sorted = [...nonEmpty].sort((a, b) => {
    if (Math.abs(b.y - a.y) > Y_TOLERANCE) return b.y - a.y;
    return a.x - b.x;
  });

  const rows: PositionedToken[][] = [];
  for (const token of sorted) {
    const lastRow = rows[rows.length - 1];
    if (lastRow && Math.abs(lastRow[0].y - token.y) <= Y_TOLERANCE) {
      lastRow.push(token);
    } else {
      rows.push([token]);
    }
  }

  return rows.map((row) => {
    const ordered = [...row].sort((a, b) => a.x - b.x);
    const cells: Array<{ x: number; text: string }> = [];

    let currentX = ordered[0].x;
    let currentText = ordered[0].text;
    let prevEnd = ordered[0].x + Math.max(ordered[0].width, ordered[0].text.length * 4);

    for (let i = 1; i < ordered.length; i++) {
      const tok = ordered[i];
      const gap = tok.x - prevEnd;
      if (gap >= COLUMN_GAP_THRESHOLD) {
        cells.push({ x: currentX, text: currentText.trim() });
        currentX = tok.x;
        currentText = tok.text;
      } else {
        const needsSpace =
          gap > 1.5 &&
          !currentText.endsWith(' ') &&
          !tok.text.startsWith(' ');
        currentText += (needsSpace ? ' ' : '') + tok.text;
      }
      prevEnd = Math.max(
        prevEnd,
        tok.x + Math.max(tok.width, tok.text.length * 4)
      );
    }

    cells.push({ x: currentX, text: currentText.trim() });

    return {
      y: ordered[0].y,
      tokens: ordered,
      cells: cells.filter((c) => c.text.length > 0),
    };
  });
}

function clusterColumnPositions(lines: VisualLine[]): number[] {
  const allX = lines
    .flatMap((line) => line.cells.map((c) => c.x))
    .sort((a, b) => a - b);

  const clusters: number[][] = [];
  for (const x of allX) {
    const last = clusters[clusters.length - 1];
    if (last && Math.abs(last[0] - x) <= COLUMN_CLUSTER_TOLERANCE) {
      last.push(x);
    } else {
      clusters.push([x]);
    }
  }

  return clusters.map(
    (c) => c.reduce((sum, val) => sum + val, 0) / c.length
  );
}

function formatTableLinesAsMarkdown(lines: VisualLine[]): string {
  const colCenters = clusterColumnPositions(lines);
  const colCount = colCenters.length;

  const grid = lines.map((line) => {
    const row = Array<string>(colCount).fill('');
    for (const cell of line.cells) {
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < colCenters.length; i++) {
        const dist = Math.abs(cell.x - colCenters[i]);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
      const clean = cell.text.replace(/\|/g, '\\|').trim();
      row[bestIdx] = row[bestIdx] ? `${row[bestIdx]} ${clean}` : clean;
    }
    return row;
  });

  // Drop columns that ended up completely empty
  const activeCols = colCenters
    .map((_, idx) => idx)
    .filter((idx) => grid.some((row) => row[idx].length > 0));

  const formatRow = (row: string[]) =>
    `| ${activeCols.map((idx) => row[idx]).join(' | ')} |`;

  const header = formatRow(grid[0]);
  const separator = `| ${activeCols.map(() => '---').join(' | ')} |`;
  const body = grid.slice(1).map(formatRow);

  return [header, separator, ...body].join('\n');
}

/**
 * Convert a page's visual lines into ordered text and Markdown-table blocks.
 */
export function extractPageBlocksFromTokens(
  tokens: PositionedToken[],
  pageNumber: number
): ExtractedBlock[] {
  const lines = buildVisualLines(tokens);
  if (lines.length === 0) return [];

  const blocks: ExtractedBlock[] = [];
  let textLines: string[] = [];
  let i = 0;

  const flushText = () => {
    const joined = textLines.join('\n').trim();
    if (joined.length > 0) {
      blocks.push({ page: pageNumber, type: 'text', content: joined });
    }
    textLines = [];
  };

  let prevTextY: number | null = null;
  // Estimate typical line spacing on this page so large vertical gaps insert paragraph breaks
  const yDeltas: number[] = [];
  for (let k = 1; k < lines.length; k++) {
    const d = Math.abs(lines[k - 1].y - lines[k].y);
    if (d > 4 && d < 40) yDeltas.push(d);
  }
  yDeltas.sort((a, b) => a - b);
  const typicalSpacing =
    yDeltas.length > 0 ? yDeltas[Math.floor(yDeltas.length / 2)] : 14;

  while (i < lines.length) {
    // A table run requires >= 2 consecutive multi-column lines
    if (
      lines[i].cells.length >= 2 &&
      i + 1 < lines.length &&
      lines[i + 1].cells.length >= 2
    ) {
      flushText();
      prevTextY = null;
      const tableRun: VisualLine[] = [lines[i], lines[i + 1]];
      i += 2;

      while (i < lines.length) {
        const line = lines[i];
        if (line.cells.length >= 2) {
          tableRun.push(line);
          i++;
          continue;
        }
        // Handle wrapped single-cell continuation inside a table if Y gap is tight
        const prevY = tableRun[tableRun.length - 1].y;
        const nextIsMultiCol =
          i + 1 < lines.length && lines[i + 1].cells.length >= 2;
        if (
          line.cells.length === 1 &&
          Math.abs(prevY - line.y) <= 18 &&
          nextIsMultiCol
        ) {
          tableRun.push(line);
          i++;
          continue;
        }
        break;
      }

      blocks.push({
        page: pageNumber,
        type: 'table',
        content: formatTableLinesAsMarkdown(tableRun),
      });
      continue;
    }

    const lineText = lines[i].cells.map((c) => c.text).join(' ').trim();
    const isHeadingOrBullet =
      /^(•|-|\*|\d+\.)\s/.test(lineText) ||
      (/^[A-Z][A-Z\s/&-]{3,40}:?$/.test(lineText) && lineText.length <= 45);
    const hasLargeVerticalGap =
      prevTextY !== null && Math.abs(prevTextY - lines[i].y) > typicalSpacing * 1.45;

    if (textLines.length > 0 && (hasLargeVerticalGap || isHeadingOrBullet)) {
      textLines.push('');
    }
    textLines.push(lineText);
    prevTextY = lines[i].y;
    i++;
  }

  flushText();
  return blocks;
}

export async function extractFromPdfBuffer(
  buffer: Buffer
): Promise<ExtractionResult> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    disableWorker: true,
    verbosity: 0,
  } as Parameters<typeof pdfjs.getDocument>[0]);

  let doc: Awaited<typeof loadingTask.promise>;
  try {
    doc = await loadingTask.promise;
  } catch (err) {
    const name =
      typeof err === 'object' && err !== null && 'name' in err
        ? String((err as { name: unknown }).name)
        : '';
    const msg =
      err instanceof Error ? err.message : 'Unable to parse PDF file';

    if (name === 'PasswordException' || /password/i.test(msg)) {
      throw new Error(
        'PDF is password-protected or encrypted. Please upload an unlocked PDF.'
      );
    }
    throw new Error(`Corrupt or unreadable PDF: ${msg}`);
  }

  try {
    const pageCount = doc.numPages;
    const blocks: ExtractedBlock[] = [];
    let totalChars = 0;

    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
      const page = await doc.getPage(pageNum);
      const textContent = await page.getTextContent();
      const tokens: PositionedToken[] = [];

      for (const item of textContent.items) {
        if ('str' in item && typeof item.str === 'string') {
          const transform = item.transform as number[];
          tokens.push({
            text: item.str,
            x: transform[4] ?? 0,
            y: transform[5] ?? 0,
            width: typeof item.width === 'number' ? item.width : 0,
            fontName:
              'fontName' in item && typeof item.fontName === 'string'
                ? item.fontName
                : undefined,
          });
          totalChars += item.str.trim().length;
        }
      }

      blocks.push(...extractPageBlocksFromTokens(tokens, pageNum));
      page.cleanup();
    }

    if (totalChars < 20 || blocks.length === 0) {
      throw new Error(
        'No extractable text found in PDF. Scanned or image-only PDFs require OCR, which is not supported in v1.'
      );
    }

    return { pageCount, blocks };
  } finally {
    await doc.destroy();
  }
}
