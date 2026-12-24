import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  Cloud,
  Cpu,
  Edit2,
  ExternalLink,
  Loader2,
  MessageSquarePlus,
  Send,
  Trash2,
} from 'lucide-react';
import { cn } from '@/lib/cn';
import { isSafeHttpUrl } from '@/lib/url-guard';
import { useRewindStore } from '@/state/useRewindStore';

const EXAMPLE_QUESTIONS = [
  'What job opportunities did I look at this week?',
  'Which tutorials did I read about Docker storage?',
  'What was the internship stipend I checked recently?',
];

function renderSafeInlineBold(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*\n]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const AskAiView: React.FC = () => {
  const {
    settings,
    collections,
    conversations,
    activeConversationId,
    askCollectionId,
    messages,
    isAsking,
    askError,
    askAi,
    selectConversation,
    setAskCollectionId,
    renameConversation,
    deleteConversation,
  } = useRewindStore();

  const [question, setQuestion] = useState('');
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameTitle, setRenameTitle] = useState('');

  const isCloudReady = Boolean(
    settings?.aiMode === 'cloud_gemini' &&
      settings?.cloudOptInConfirmed &&
      settings?.hasGeminiApiKey,
  );

  const openUrl = (url: string) => {
    if (!isSafeHttpUrl(url)) return;
    if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
      void chrome.tabs.create({ url });
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = question.trim();
    if (!trimmed || isAsking) return;
    setQuestion('');
    await askAi(trimmed);
  };

  return (
    <div className="flex flex-col h-full min-w-0">
      <div className="px-2.5 sm:px-3 py-2 border-b border-[var(--rw-border)] bg-[var(--rw-surface)] flex flex-wrap items-center justify-between gap-1.5 min-w-0">
        <div className="flex items-center gap-1.5 text-xs min-w-0 flex-wrap">
          {isCloudReady ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 font-medium whitespace-nowrap">
              <Cloud className="w-3 h-3 shrink-0" />
              Cloud Gemini
            </span>
          ) : (
            <span
              title="Extractive synthesis from local memories (no generative LLM)"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--rw-surface-muted)] text-[var(--rw-text)] border border-[var(--rw-border)] font-medium whitespace-nowrap"
            >
              <Cpu className="w-3 h-3 shrink-0" />
              {settings?.aiMode === 'local_generative' ? 'Local Built-in / Extractive' : 'Local Extractive'}
            </span>
          )}
          {askCollectionId && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--rw-surface-muted)] border border-[var(--rw-border)] text-[10px] truncate max-w-[115px] min-[420px]:max-w-[140px]">
              Topic:{' '}
              {collections.find((c) => c.id === askCollectionId)?.name ?? 'Collection'}
              <button
                type="button"
                onClick={() => setAskCollectionId(null)}
                aria-label="Clear collection scope"
                className="text-[var(--rw-text-muted)] hover:text-[var(--rw-text)] cursor-pointer ml-0.5"
              >
                ×
              </button>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 min-w-0 shrink-0">
          {conversations.length > 0 && (
            <select
              aria-label="Select conversation"
              value={activeConversationId ?? ''}
              onChange={(e) => void selectConversation(e.target.value || null)}
              className="max-w-[110px] min-[420px]:max-w-[145px] text-xs px-1.5 py-1 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)] text-[var(--rw-text)] truncate"
            >
              <option value="">New chat</option>
              {conversations.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => void selectConversation(null)}
            title="New conversation"
            aria-label="New conversation"
            className="p-1.5 rounded border border-[var(--rw-border)] text-[var(--rw-text-muted)] hover:text-[var(--rw-text)] cursor-pointer"
          >
            <MessageSquarePlus className="w-3.5 h-3.5" />
          </button>
          {activeConversationId && !isRenaming && (
            <button
              type="button"
              onClick={() => {
                const active = conversations.find((c) => c.id === activeConversationId);
                setRenameTitle(active?.title ?? '');
                setIsRenaming(true);
              }}
              title="Rename conversation"
              aria-label="Rename conversation"
              className="p-1.5 rounded border border-[var(--rw-border)] text-[var(--rw-text-muted)] hover:text-[var(--rw-text)] cursor-pointer"
            >
              <Edit2 className="w-3.5 h-3.5" />
            </button>
          )}
          {activeConversationId && isRenaming && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (renameTitle.trim()) {
                  await renameConversation(activeConversationId, renameTitle.trim());
                }
                setIsRenaming(false);
              }}
              className="flex items-center gap-1"
            >
              <input
                type="text"
                value={renameTitle}
                onChange={(e) => setRenameTitle(e.target.value)}
                aria-label="Conversation title"
                className="w-28 px-1.5 py-0.5 text-xs rounded border border-[var(--rw-border)] bg-[var(--rw-bg)]"
              />
              <button type="submit" aria-label="Save conversation name" className="p-1 cursor-pointer">
                <Check className="w-3.5 h-3.5 text-emerald-600" />
              </button>
            </form>
          )}
          {activeConversationId && (
            <button
              type="button"
              onClick={() => void deleteConversation(activeConversationId)}
              title="Delete conversation"
              aria-label="Delete conversation"
              className="p-1.5 rounded border border-[var(--rw-border)] text-[var(--rw-text-muted)] hover:text-red-600 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {messages.length === 0 && (
          <div className="py-6 space-y-4">
            <div className="text-center space-y-1">
              <p className="text-sm font-medium">Ask your browsing memory</p>
              <p className="text-xs text-[var(--rw-text-muted)]">
                Answers are grounded strictly in retrieved pages with clickable citations.
              </p>
            </div>
            <div className="space-y-1.5">
              {EXAMPLE_QUESTIONS.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => void askAi(q)}
                  className="w-full text-left px-3 py-2 rounded-lg border border-[var(--rw-border)] bg-[var(--rw-surface)] text-xs text-[var(--rw-text)] hover:bg-[var(--rw-surface-muted)] transition-colors cursor-pointer"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg) => (
          <div
            key={msg.id}
            className={cn(
              'rounded-lg p-3 text-xs leading-relaxed',
              msg.role === 'user'
                ? 'bg-[var(--rw-accent)] text-[var(--rw-accent-fg)] ml-8'
                : 'bg-[var(--rw-surface)] border border-[var(--rw-border)] mr-2',
            )}
          >
            {msg.insufficientEvidence && (
              <div className="mb-2 flex items-center gap-1.5 text-[11px] text-amber-700 dark:text-amber-300 font-medium">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>Limited or insufficient memory evidence</span>
              </div>
            )}

            <div className="whitespace-pre-wrap break-words">{renderSafeInlineBold(msg.content)}</div>
            {msg.role === 'assistant' && msg.mode === 'local_extractive' && (
              <p className="mt-1.5 text-[10px] text-[var(--rw-text-muted)]">
                Extractive synthesis from local memories (no generative LLM).
              </p>
            )}

            {msg.citations.length > 0 && (
              <div className="mt-2.5 pt-2 border-t border-[var(--rw-border)] space-y-1.5">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--rw-text-muted)]">
                  Sources ({msg.citations.length})
                </p>
                {msg.citations.map((cit, i) => (
                  <button
                    key={`${msg.id}-${cit.documentId}-${i}`}
                    type="button"
                    onClick={() =>
                      openUrl(cit.pageNumber ? `${cit.url.split('#')[0]}#page=${cit.pageNumber}` : cit.url)
                    }
                    className="w-full text-left flex items-center justify-between gap-2 px-2 py-1.5 rounded bg-[var(--rw-surface-muted)] hover:opacity-85 transition-opacity cursor-pointer"
                  >
                    <div className="min-w-0">
                      <p className="text-[11px] font-medium truncate">
                        [{i + 1}] {cit.title}
                      </p>
                      <p className="text-[10px] text-[var(--rw-text-muted)] truncate">
                        {cit.domain}
                        {cit.pageNumber ? ` · p. ${cit.pageNumber}` : ''}
                      </p>
                    </div>
                    {isSafeHttpUrl(cit.url) && (
                      <ExternalLink className="w-3 h-3 shrink-0 text-[var(--rw-text-muted)]" />
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}

        {isAsking && (
          <div className="flex items-center gap-2 p-3 rounded-lg border border-[var(--rw-border)] bg-[var(--rw-surface)] text-xs text-[var(--rw-text-muted)]">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>Retrieving memories and synthesizing grounded answer…</span>
          </div>
        )}

        {askError && (
          <div className="p-2.5 rounded-lg border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
            {askError}
          </div>
        )}
      </div>

      <form
        onSubmit={handleSubmit}
        className="p-3 border-t border-[var(--rw-border)] bg-[var(--rw-surface)] flex items-center gap-2"
      >
        <input
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ask a question about pages you visited…"
          aria-label="Ask AI question"
          className="flex-1 px-3 py-2 text-xs rounded-lg border border-[var(--rw-border)] bg-[var(--rw-bg)] text-[var(--rw-text)] placeholder:text-[var(--rw-text-muted)] focus:outline-none focus:ring-2 focus:ring-zinc-400 dark:focus:ring-zinc-600"
        />
        <button
          type="submit"
          disabled={isAsking || !question.trim()}
          aria-label="Send question"
          className="p-2 rounded-lg bg-[var(--rw-accent)] text-[var(--rw-accent-fg)] disabled:opacity-40 cursor-pointer"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
    </div>
  );
};
