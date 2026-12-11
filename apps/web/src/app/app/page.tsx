'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FileSearch, Loader2, LogOut } from 'lucide-react';
import { ChatWorkspace } from '@/components/ChatWorkspace';
import { DocumentSidebar } from '@/components/DocumentSidebar';
import {
  getMe,
  listConversations,
  listDocuments,
  logout,
  type Conversation,
  type DocumentItem,
  type User,
} from '@/lib/api';

export default function AppWorkspacePage() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<
    string | null
  >(null);
  const [mobileTab, setMobileTab] = useState<'chat' | 'docs'>('chat');

  const refreshDocuments = useCallback(async () => {
    const docs = await listDocuments();
    setDocuments(docs);
  }, []);

  const refreshConversations = useCallback(async () => {
    const convs = await listConversations();
    setConversations(convs);
    setActiveConversationId((prev) => {
      if (prev && convs.some((c) => c.id === prev)) return prev;
      return convs[0]?.id ?? null;
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      const me = await getMe();
      if (!me) {
        router.replace('/login');
        return;
      }
      if (cancelled) return;
      setUser(me);
      await Promise.all([refreshDocuments(), refreshConversations()]);
      if (!cancelled) setLoading(false);
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, [refreshConversations, refreshDocuments, router]);

  // Poll documents only while any version is actively processing
  const hasProcessing = documents.some(
    (d) => d.latestVersion?.status === 'processing'
  );
  useEffect(() => {
    if (!hasProcessing) return;
    const timer = setInterval(() => {
      void refreshDocuments();
    }, 2000);
    return () => clearInterval(timer);
  }, [hasProcessing, refreshDocuments]);

  async function handleLogout() {
    await logout();
    router.replace('/login');
  }

  if (loading || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        Loading your documents...
      </div>
    );
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-slate-50">
      {/* Top header */}
      <header className="flex h-13 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-white">
            <FileSearch className="h-4 w-4" />
          </div>
          <span className="text-sm font-bold text-slate-900">
            ViralLens Docs
          </span>
        </div>

        <div className="flex items-center gap-2 lg:hidden">
          <button
            type="button"
            onClick={() => setMobileTab('chat')}
            className={`rounded-md px-2.5 py-1 text-xs font-medium ${
              mobileTab === 'chat'
                ? 'bg-indigo-50 text-indigo-700'
                : 'text-slate-600'
            }`}
          >
            Chat
          </button>
          <button
            type="button"
            onClick={() => setMobileTab('docs')}
            className={`rounded-md px-2.5 py-1 text-xs font-medium ${
              mobileTab === 'docs'
                ? 'bg-indigo-50 text-indigo-700'
                : 'text-slate-600'
            }`}
          >
            Docs ({documents.length})
          </button>
        </div>

        <div className="flex items-center gap-3">
          <span className="hidden sm:inline text-xs text-slate-500">
            {user.email}
          </span>
          <button
            type="button"
            onClick={handleLogout}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign out
          </button>
        </div>
      </header>

      {/* Main split workspace */}
      <main className="flex flex-1 min-h-0 overflow-hidden">
        <div
          className={`${
            mobileTab === 'docs' ? 'flex w-full' : 'hidden'
          } lg:flex lg:w-auto h-full`}
        >
          <DocumentSidebar
            documents={documents}
            onRefresh={refreshDocuments}
          />
        </div>

        <div
          className={`${
            mobileTab === 'chat' ? 'flex' : 'hidden'
          } lg:flex flex-1 min-w-0 h-full`}
        >
          <ChatWorkspace
            documents={documents}
            conversations={conversations}
            activeConversationId={activeConversationId}
            onSelectConversation={setActiveConversationId}
            onConversationsChanged={refreshConversations}
          />
        </div>
      </main>
    </div>
  );
}
