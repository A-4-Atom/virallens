import path from 'node:path';
import { HttpError } from '../middleware/error.js';

export type SupportedFileKind = 'pdf' | 'docx' | 'text';

export interface ValidatedFile {
  kind: SupportedFileKind;
  extension: string;
  mimeType: string;
}

const ALLOWED_EXTENSIONS = new Set(['.pdf', '.docx', '.txt', '.md']);

function isLikelyUtf8Text(buffer: Buffer): boolean {
  // Reject NUL bytes (binary files disguised as .txt/.md)
  if (buffer.includes(0x00)) {
    return false;
  }
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    decoder.decode(buffer);
    return true;
  } catch {
    return false;
  }
}

export function validateUploadedFile(
  originalName: string,
  buffer: Buffer
): ValidatedFile {
  if (!buffer || buffer.length === 0) {
    throw new HttpError(400, 'Uploaded file is empty');
  }

  const ext = path.extname(originalName).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new HttpError(
      400,
      'Unsupported file type. Allowed formats: PDF, DOCX, TXT, MD'
    );
  }

  if (ext === '.pdf') {
    const header = buffer.subarray(0, 5).toString('ascii');
    if (header !== '%PDF-') {
      throw new HttpError(
        400,
        'File does not have a valid PDF signature (%PDF-)'
      );
    }
    return { kind: 'pdf', extension: '.pdf', mimeType: 'application/pdf' };
  }

  if (ext === '.docx') {
    const isZip =
      buffer.length >= 4 &&
      buffer[0] === 0x50 &&
      buffer[1] === 0x4b &&
      buffer[2] === 0x03 &&
      buffer[3] === 0x04;
    if (!isZip) {
      throw new HttpError(
        400,
        'File does not have a valid DOCX (ZIP) signature'
      );
    }
    return {
      kind: 'docx',
      extension: '.docx',
      mimeType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
  }

  if (!isLikelyUtf8Text(buffer)) {
    throw new HttpError(400, 'Text/Markdown file must be valid UTF-8 text');
  }

  return {
    kind: 'text',
    extension: ext,
    mimeType: ext === '.md' ? 'text/markdown' : 'text/plain',
  };
}
