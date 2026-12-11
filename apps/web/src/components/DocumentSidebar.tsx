'use client';

import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileText,
  History,
  Loader2,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  deleteDocument,
  uploadDocument,
  type DocumentItem,
} from '@/lib/api';

interface DocumentSidebarProps {
  documents: DocumentItem[];
  onRefresh: () => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function DocumentSidebar({ documents, onRefresh }: DocumentSidebarProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const versionInputRef = useRef<HTMLInputElement>(null);

  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [versionTargetDocId, setVersionTargetDocId] = useState<string | null>(
    null
  );
  const [pendingCollision, setPendingCollision] = useState<{
    file: File;
    existingDoc: DocumentItem;
  } | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  async function doUpload(file: File, documentId?: string) {
    setError(null);
    setUploading(true);
    try {
      await uploadDocument(file, documentId);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  }

  function handlePrimaryFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const existing = documents.find(
      (d) => d.name.toLowerCase() === file.name.toLowerCase()
    );
    if (existing) {
      setPendingCollision({ file, existingDoc: existing });
      return;
    }

    void doUpload(file);
  }

  function handleVersionFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    const targetId = versionTargetDocId;
    setVersionTargetDocId(null);
    if (!file || !targetId) return;
    void doUpload(file, targetId);
  }

  async function handleDelete(doc: DocumentItem) {
    setError(null);
    setDeletingId(doc.id);
    try {
      await deleteDocument(doc.id);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <aside className="flex h-full w-full flex-col border-r border-slate-200 bg-white lg:w-80 xl:w-96 shrink-0">
      <div className="border-b border-slate-200 p-4">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Your Documents
            </h2>
            <p className="text-xs text-slate-500">
              Private to your account · PDF, DOCX, TXT, MD
            </p>
          </div>
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
            {documents.length}
          </span>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.docx,.txt,.md"
          onChange={handlePrimaryFileSelected}
          className="hidden"
        />
        <input
          ref={versionInputRef}
          type="file"
          accept=".pdf,.docx,.txt,.md"
          onChange={handleVersionFileSelected}
          className="hidden"
        />

        <button
          type="button"
          disabled={uploading}
          onClick={() => fileInputRef.current?.click()}
          className="flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white shadow-sm hover:bg-indigo-700 disabled:opacity-60 transition-colors"
        >
          {uploading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              Uploading...
            </>
          ) : (
            <>
              <Upload className="h-4 w-4" />
              Upload Document
            </>
          )}
        </button>

        {error && (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-700">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {pendingCollision && (
          <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
            <p className="font-medium mb-1">
              &ldquo;{pendingCollision.existingDoc.name}&rdquo; already exists
            </p>
            <p className="text-amber-800 mb-2">
              Upload as a new version (replaces old version in answers) or keep
              as a separate document?
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  const { file, existingDoc } = pendingCollision;
                  setPendingCollision(null);
                  void doUpload(file, existingDoc.id);
                }}
                className="flex-1 rounded bg-amber-600 px-2 py-1.5 font-medium text-white hover:bg-amber-700"
              >
                Upload New Version
              </button>
              <button
                type="button"
                onClick={() => {
                  const { file } = pendingCollision;
                  setPendingCollision(null);
                  void doUpload(file);
                }}
                className="rounded border border-amber-300 bg-white px-2 py-1.5 font-medium text-amber-900 hover:bg-amber-100"
              >
                Separate
              </button>
              <button
                type="button"
                onClick={() => setPendingCollision(null)}
                className="px-1.5 text-amber-700 hover:text-amber-900"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
        {documents.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
            <FileText className="mx-auto h-7 w-7 text-slate-400 mb-2" />
            <p className="font-medium text-slate-700 mb-1">No documents yet</p>
            <p>
              Upload contracts, policies, manuals, or reports to ask grounded
              questions.
            </p>
          </div>
        ) : (
          documents.map((doc) => {
            const latest = doc.latestVersion;
            const current = doc.currentVersion;
            const isProcessing = latest?.status === 'processing';
            const isFailed = latest?.status === 'failed';

            return (
              <div
                key={doc.id}
                className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 transition-colors hover:border-slate-300"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <FileText className="h-4 w-4 text-slate-500 shrink-0" />
                      <p
                        className="truncate text-sm font-medium text-slate-900"
                        title={doc.name}
                      >
                        {doc.name}
                      </p>
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                      {current && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 font-medium text-emerald-700 ring-1 ring-emerald-200">
                          <CheckCircle2 className="h-3 w-3" />
                          v{current.versionNumber} active
                          {current.pageCount
                            ? ` · ${current.pageCount}p`
                            : ''}
                          {` · ${current.chunkCount} chunks`}
                        </span>
                      )}

                      {isProcessing && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 font-medium text-indigo-700 ring-1 ring-indigo-200">
                          <Loader2 className="h-3 w-3 animate-spin" />
                          v{latest.versionNumber} processing
                        </span>
                      )}

                      {isFailed && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 font-medium text-red-700 ring-1 ring-red-200">
                          <AlertCircle className="h-3 w-3" />
                          v{latest.versionNumber} failed
                        </span>
                      )}

                      {latest && (
                        <span className="text-slate-400">
                          {formatBytes(latest.fileSize)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {isFailed && latest?.error && (
                  <p className="mt-2 rounded bg-red-50 px-2 py-1.5 text-[11px] text-red-700 border border-red-100">
                    {latest.error}
                  </p>
                )}

                <div className="mt-2.5 flex items-center justify-between border-t border-slate-200/80 pt-2">
                  <button
                    type="button"
                    disabled={uploading || isProcessing}
                    onClick={() => {
                      setVersionTargetDocId(doc.id);
                      versionInputRef.current?.click();
                    }}
                    className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-800 disabled:opacity-50"
                  >
                    <RefreshCw className="h-3 w-3" />
                    Upload new version
                  </button>

                  <div className="flex items-center gap-3">
                    {doc.versions.length > 1 && (
                      <span
                        className="inline-flex items-center gap-1 text-[11px] text-slate-500"
                        title={`${doc.versions.length} total versions`}
                      >
                        <History className="h-3 w-3" />
                        {doc.versions.length}v
                      </span>
                    )}
                    <button
                      type="button"
                      disabled={deletingId === doc.id}
                      onClick={() => handleDelete(doc)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-red-600 disabled:opacity-50"
                      title="Permanently delete document, versions, chunks, and stored file"
                    >
                      {deletingId === doc.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                      Delete
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-[11px] text-slate-500">
        Scanned/image-only PDFs without selectable text (OCR) are not supported
        in v1.
      </div>
    </aside>
  );
}
