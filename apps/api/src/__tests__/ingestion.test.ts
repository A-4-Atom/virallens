import { describe, expect, it } from 'vitest';
import { chunkExtractedBlocks } from '../ingestion/chunker.js';
import { validateUploadedFile } from '../ingestion/fileCheck.js';
import { extractPageBlocksFromTokens } from '../ingestion/pdfExtractor.js';
import { extractFromTextBuffer } from '../ingestion/textExtractor.js';

describe('validateUploadedFile', () => {
  it('rejects empty files', () => {
    expect(() =>
      validateUploadedFile('empty.txt', Buffer.alloc(0))
    ).toThrow(/empty/i);
  });

  it('rejects unsupported extensions', () => {
    expect(() =>
      validateUploadedFile('script.sh', Buffer.from('echo hi'))
    ).toThrow(/unsupported file type/i);
  });

  it('rejects fake PDFs missing %PDF- magic bytes', () => {
    expect(() =>
      validateUploadedFile('fake.pdf', Buffer.from('NOT A PDF'))
    ).toThrow(/signature/i);
  });

  it('rejects binary NUL bytes disguised as .txt', () => {
    expect(() =>
      validateUploadedFile('binary.txt', Buffer.from([0x41, 0x00, 0x42]))
    ).toThrow(/utf-8/i);
  });

  it('accepts valid PDF magic bytes and UTF-8 markdown', () => {
    expect(
      validateUploadedFile('doc.pdf', Buffer.from('%PDF-1.7\n...'))
    ).toMatchObject({ kind: 'pdf', extension: '.pdf' });

    expect(
      validateUploadedFile('notes.md', Buffer.from('# Policy\nDetails'))
    ).toMatchObject({ kind: 'text', extension: '.md' });
  });
});

describe('coordinate-based PDF table reconstruction', () => {
  it('reconstructs aligned columns into a Markdown table separate from prose', () => {
    const tokens = [
      // Prose paragraph at top (y = 740)
      { text: 'Annual Pricing Schedule', x: 50, y: 740, width: 120 },

      // Table header row (y = 700)
      { text: 'Plan', x: 50, y: 700, width: 30 },
      { text: 'Monthly', x: 200, y: 700, width: 45 },
      { text: 'Annual', x: 340, y: 700, width: 40 },

      // Row 1 (y = 682)
      { text: 'Starter', x: 50, y: 682, width: 40 },
      { text: '$29', x: 200, y: 682, width: 24 },
      { text: '$290', x: 340, y: 682, width: 30 },

      // Row 2 (y = 664)
      { text: 'Enterprise', x: 50, y: 664, width: 55 },
      { text: '$199', x: 200, y: 664, width: 30 },
      { text: '$1,990', x: 340, y: 664, width: 42 },

      // Prose paragraph below (y = 620)
      { text: 'All plans include 99.9% uptime SLA.', x: 50, y: 620, width: 180 },
    ];

    const blocks = extractPageBlocksFromTokens(tokens, 3);
    expect(blocks).toHaveLength(3);

    expect(blocks[0]).toEqual({
      page: 3,
      type: 'text',
      content: 'Annual Pricing Schedule',
    });

    expect(blocks[1].type).toBe('table');
    expect(blocks[1].page).toBe(3);
    expect(blocks[1].content).toContain('| Plan | Monthly | Annual |');
    expect(blocks[1].content).toContain('| --- | --- | --- |');
    expect(blocks[1].content).toContain('| Starter | $29 | $290 |');
    expect(blocks[1].content).toContain('| Enterprise | $199 | $1,990 |');

    expect(blocks[2]).toEqual({
      page: 3,
      type: 'text',
      content: 'All plans include 99.9% uptime SLA.',
    });
  });
});

describe('table-aware chunker', () => {
  it('repeats header rows when splitting an oversized table', () => {
    const header = '| ID | Clause | Penalty |\n| --- | --- | --- |';
    const rows = Array.from({ length: 120 }, (_, i) => {
      return `| C-${i + 1} | Mandatory compliance check item number ${i + 1} with extra text | $${(i + 1) * 100} |`;
    });
    const bigTable = `${header}\n${rows.join('\n')}`;

    const chunks = chunkExtractedBlocks([
      { page: 4, type: 'table', content: bigTable },
    ]);

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.chunkType).toBe('table');
      expect(chunk.pageStart).toBe(4);
      expect(chunk.content.startsWith(header)).toBe(true);
    }
  });

  it('extracts markdown tables from text files as distinct table blocks', () => {
    const md = `# Overview\n\nIntro line.\n\n| Region | Tax |\n| --- | --- |\n| US | 8% |\n| EU | 20% |\n\nFooter note.`;
    const res = extractFromTextBuffer(Buffer.from(md));
    expect(res.blocks.some((b) => b.type === 'table')).toBe(true);
  });
});
