'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  FileWarning,
  Loader2,
  MessageSquarePlus,
  Send,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  createConversation,
  deleteConversation,
  getConversation,
  streamQuestion,
  type ChatMessage,
  type Conversation,
  type DocumentItem,
  type VerifiedCitation,
} from '@/lib/api';
import { SafeMarkdown } from './SafeMarkdown';

interface ChatWorkspaceProps {
  documents: DocumentItem[];
  conversations: Conversation[];
  activeConversationId: string | null;
  onSelectConversation: (id: string) => void;
  onConversationsChanged: () => Promise<void>;
}

export function ChatWorkspace({
  documents,
  conversations,
  activeConversationId,
  onSelectConversation,
  onConversationsChanged,
}: ChatWorkspaceProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [question, setQuestion] = useState('');
  const [sending, setSending] = useState(false);
  const [statusStage, setStatusStage] = useState<string | null>(null);
  const [streamingText, setStreamingText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [selectedCitation, setSelectedCitation] =
    useState<VerifiedCitation | null>(null);

  const bottomRef = useRef<HTMLDivElement>(null);
  const skipNextLoadRef = useRef<string | null>(null);

  const readyDocsCount = documents.filter(
    (d) => d.currentVersion?.status === 'ready'
  ).length;

  useEffect(() => {
    if (!activeConversationId) {
      setMessages([]);
      return;
    }

    if (skipNextLoadRef.current === activeConversationId) {
      skipNextLoadRef.current = null;
      return;
    }

    let cancelled = false;
    setLoadingMessages(true);
    setError(null);
    getConversation(activeConversationId)
      .then((res) => {
        if (!cancelled) {
          setMessages(res.messages);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : 'Failed to load conversation'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingMessages(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeConversationId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingText, statusStage]);

  async function handleNewChat() {
    setError(null);
    const conv = await createConversation();
    skipNextLoadRef.current = conv.id;
    await onConversationsChanged();
    onSelectConversation(conv.id);
    setMessages([]);
    setSelectedCitation(null);
  }

  async function handleDeleteChat(id: string) {
    setError(null);
    await deleteConversation(id);
    await onConversationsChanged();
    if (activeConversationId === id) {
      setMessages([]);
      setSelectedCitation(null);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = question.trim();
    if (!trimmed || sending) return;

    setError(null);
    setSending(true);
    setStreamingText('');
    setStatusStage('retrieving');

    try {
      let convId = activeConversationId;
      if (!convId) {
        const created = await createConversation();
        convId = created.id;
        skipNextLoadRef.current = convId;
        await onConversationsChanged();
        onSelectConversation(convId);
      }

      const optimisticUserMsg: ChatMessage = {
        id: `temp-${Date.now()}`,
        role: 'user',
        content: trimmed,
        citations: [],
        refused: false,
        createdAt: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, optimisticUserMsg]);
      setQuestion('');

      await streamQuestion(convId, trimmed, {
        onStatus: (stage) => {
          setStatusStage(
            stage === 'retrieving'
              ? 'Searching your documents...'
              : 'Writing grounded answer...'
          );
        },
        onToken: (token) => {
          setStreamingText((prev) => prev + token);
        },
        onDone: (result) => {
          setMessages((prev) => [
            ...prev,
            {
              id: result.messageId,
              role: 'assistant',
              content: result.content,
              citations: result.citations,
              refused: result.refused,
              createdAt: new Date().toISOString(),
            },
          ]);
          setStreamingText('');
          setStatusStage(null);
          void onConversationsChanged();
        },
        onError: (msg) => {
          setError(msg);
          setStreamingText('');
          setStatusStage(null);
        },
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send question');
      setStreamingText('');
      setStatusStage(null);
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex flex-1 min-w-0 h-full overflow-hidden">
      {/* Main chat column */}
      <div className="flex flex-1 flex-col min-w-0 bg-slate-50">
        {/* Conversation bar */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-2.5">
          <div className="flex items-center gap-2 overflow-x-auto">
            <button
              type="button"
              onClick={handleNewChat}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 shrink-0"
            >
              <MessageSquarePlus className="h-3.5 w-3.5 text-indigo-600" />
              New Chat
            </button>

            {conversations.map((conv) => {
              const active = conv.id === activeConversationId;
              return (
                <div
                  key={conv.id}
                  className={`group inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium shrink-0 cursor-pointer ${
                    active
                      ? 'bg-indigo-50 text-indigo-800 ring-1 ring-indigo-200'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                  onClick={() => onSelectConversation(conv.id)}
                >
                  <span className="max-w-[160px] truncate">{conv.title}</span>
                  <button
                    type="button"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      void handleDeleteChat(conv.id);
                    }}
                    className="opacity-50 hover:opacity-100 hover:text-red-600"
                    title="Delete conversation"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>

          <div className="hidden sm:flex items-center gap-1.5 text-xs text-slate-500 shrink-0">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
            <span>{readyDocsCount} ready</span>
          </div>
        </div>

        {/* Message stream */}
        <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-6">
          <div className="mx-auto max-w-3xl space-y-5">
            {loadingMessages ? (
              <div className="flex items-center justify-center py-12 text-sm text-slate-500">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Loading conversation...
              </div>
            ) : messages.length === 0 && !streamingText ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
                <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                  <BookOpen className="h-5 w-5" />
                </div>
                <h3 className="text-base font-semibold text-slate-900">
                  Ask questions grounded in your documents
                </h3>
                <p className="mx-auto mt-1.5 max-w-md text-xs text-slate-500 leading-relaxed">
                  Every answer cites the exact document, version, page, and
                  passage. If your documents don&apos;t contain the answer, the
                  assistant refuses instead of guessing.
                </p>
              </div>
            ) : (
              messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex ${
                    msg.role === 'user' ? 'justify-end' : 'justify-start'
                  }`}
                >
                  {msg.role === 'user' ? (
                    <div className="max-w-[80%] rounded-2xl rounded-br-sm bg-indigo-600 px-4 py-2.5 text-sm text-white shadow-sm">
                      {msg.content}
                    </div>
                  ) : (
                    <div className="w-full max-w-[92%] rounded-2xl rounded-bl-sm border border-slate-200 bg-white p-4 shadow-sm">
                      {msg.refused && (
                        <div className="mb-2 inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-800 ring-1 ring-amber-200">
                          <FileWarning className="h-3 w-3" />
                          No grounded match found
                        </div>
                      )}

                      <SafeMarkdown
                        content={msg.content}
                        citations={msg.citations}
                        onSelectCitation={setSelectedCitation}
                      />

                      {msg.citations.length > 0 && (
                        <div className="mt-3 border-t border-slate-100 pt-2.5">
                          <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                            Verified Sources
                          </p>
                          <div className="flex flex-wrap gap-1.5">
                            {msg.citations.map((cit) => {
                              const pageLabel =
                                cit.pageStart === cit.pageEnd
                                  ? `p.${cit.pageStart}`
                                  : `p.${cit.pageStart}-${cit.pageEnd}`;
                              const active =
                                selectedCitation?.sourceId === cit.sourceId &&
                                selectedCitation?.snippet === cit.snippet;
                              return (
                                <button
                                  key={`${cit.sourceId}-${cit.documentId}-${cit.pageStart}`}
                                  type="button"
                                  onClick={() => setSelectedCitation(cit)}
                                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                                    active
                                      ? 'bg-indigo-600 text-white'
                                      : cit.deleted
                                        ? 'bg-slate-100 text-slate-500 ring-1 ring-slate-200'
                                        : 'bg-slate-100 text-slate-700 hover:bg-indigo-50 hover:text-indigo-700'
                                  }`}
                                >
                                  <span className="font-semibold">
                                    [{cit.sourceId}]
                                  </span>
                                  <span className="max-w-[160px] truncate">
                                    {cit.documentName}
                                  </span>
                                  {!cit.deleted && (
                                    <span className="opacity-75">
                                      v{cit.versionNumber} · {pageLabel}
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))
            )}

            {(statusStage || streamingText) && (
              <div className="flex justify-start">
                <div className="w-full max-w-[92%] rounded-2xl rounded-bl-sm border border-indigo-200 bg-white p-4 shadow-sm">
                  {statusStage && !streamingText && (
                    <div className="flex items-center gap-2 text-xs font-medium text-indigo-600">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      {statusStage}
                    </div>
                  )}
                  {streamingText && <SafeMarkdown content={streamingText} />}
                </div>
              </div>
            )}

            {error && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
                {error}
              </div>
            )}

            <div ref={bottomRef} />
          </div>
        </div>

        {/* Question input */}
        <form
          onSubmit={handleSubmit}
          className="border-t border-slate-200 bg-white p-3 sm:p-4"
        >
          <div className="mx-auto flex max-w-3xl items-end gap-2">
            <textarea
              rows={1}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSubmit(e);
                }
              }}
              placeholder={
                readyDocsCount > 0
                  ? 'Ask a question about your uploaded documents...'
                  : 'Upload a document on the left to start asking questions...'
              }
              className="flex-1 resize-none rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
            <button
              type="submit"
              disabled={sending || !question.trim()}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-indigo-600 px-4 text-sm font-medium text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50 transition-colors"
            >
              {sending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Send className="h-4 w-4" />
              )}
              <span className="hidden sm:inline">Ask</span>
            </button>
          </div>
        </form>
      </div>

      {/* Right-hand Citation Source Drawer */}
      {selectedCitation && (
        <aside className="w-80 xl:w-96 border-l border-slate-200 bg-white flex flex-col shrink-0">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
            <div>
              <span className="inline-block rounded bg-indigo-50 px-1.5 py-0.5 text-xs font-semibold text-indigo-700 mr-1.5">
                [{selectedCitation.sourceId}]
              </span>
              <span className="text-sm font-semibold text-slate-900">
                Source Passage
              </span>
            </div>
            <button
              type="button"
              onClick={() => setSelectedCitation(null)}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="p-4 space-y-3 overflow-y-auto flex-1">
            <div className="rounded-lg bg-slate-50 p-3 text-xs space-y-1 border border-slate-200">
              <p className="font-semibold text-slate-900 break-words">
                {selectedCitation.documentName}
              </p>
              {!selectedCitation.deleted && (
                <p className="text-slate-600">
                  Version {selectedCitation.versionNumber} · Page{' '}
                  {selectedCitation.pageStart === selectedCitation.pageEnd
                    ? selectedCitation.pageStart
                    : `${selectedCitation.pageStart}–${selectedCitation.pageEnd}`}
                </p>
              )}
            </div>

            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-1.5">
                Extracted Excerpt
              </p>
              <pre className="whitespace-pre-wrap rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-800 font-mono leading-relaxed">
                {selectedCitation.snippet}
              </pre>
            </div>
          </div>
        </aside>
      )}
    </div>
  );
}
