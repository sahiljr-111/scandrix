'use client';

import { useEffect, useRef, useState } from 'react';
import { MessageSquare, Send, Sparkles, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  createAiConversation,
  getAiConversation,
  listAiConversations,
  streamAiMessage,
  type AiConversationDetail,
  type AiConversationSummary,
} from '@/lib/api-client';

/**
 * Floating DBA-assistant button + chat drawer. Pinned to the bottom-right.
 * Renders a conversation scoped to the current scan; remembers it across
 * navigations via localStorage of the conversation id.
 */
export function DbaAssistantPanel({ scanId }: { scanId: string }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button
        onClick={() => setOpen(true)}
        className="fixed bottom-6 right-6 z-40 h-12 w-12 rounded-full shadow-lg p-0"
        title="Ask the Scandrix DBA assistant"
      >
        <Sparkles className="h-5 w-5" />
      </Button>
      {open && <Drawer scanId={scanId} onClose={() => setOpen(false)} />}
    </>
  );
}

function Drawer({ scanId, onClose }: { scanId: string; onClose: () => void }) {
  const [conversation, setConversation] = useState<AiConversationDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bootstrap();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanId]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [conversation?.messages.length, streamingText]);

  async function bootstrap() {
    setLoading(true);
    setError(null);
    try {
      // Reuse the most recent conversation for this scan if it exists.
      const list = await listAiConversations(scanId);
      let summary: AiConversationSummary | undefined = list.items[0];
      if (!summary) {
        summary = await createAiConversation({ scanId, title: 'DBA assistant' });
      }
      const detail = await getAiConversation(summary.id);
      setConversation(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load assistant.');
    } finally {
      setLoading(false);
    }
  }

  async function send() {
    const content = input.trim();
    if (!content || !conversation || streaming) return;
    setInput('');
    setStreaming(true);
    setStreamingText('');
    setError(null);

    // Optimistic: append the user message to the on-screen list immediately.
    const optimistic: AiConversationDetail = {
      ...conversation,
      messages: [
        ...conversation.messages,
        {
          id: `temp-${Date.now()}`,
          role: 'user',
          content,
          inputTokens: 0,
          outputTokens: 0,
          errorMessage: null,
          createdAt: new Date().toISOString(),
        },
      ],
    };
    setConversation(optimistic);

    let acc = '';
    try {
      for await (const chunk of streamAiMessage(conversation.id, content)) {
        if (chunk.event === 'delta') {
          acc += chunk.data;
          setStreamingText(acc);
        } else if (chunk.event === 'error') {
          setError(chunk.data);
        }
        // 'done' falls through and exits the loop
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Stream failed.');
    }

    // Reload the canonical conversation so message IDs/usage are up to date.
    try {
      const refreshed = await getAiConversation(conversation.id);
      setConversation(refreshed);
    } catch {
      // ignore — at worst the optimistic state stays
    }
    setStreamingText('');
    setStreaming(false);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  }

  return (
    <div className="fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col border-l bg-background shadow-2xl">
      <div className="flex items-center justify-between border-b px-4 py-3">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4" />
          <span className="font-semibold">DBA assistant</span>
          {conversation && (
            <Badge variant="outline" className="text-[10px]">
              {conversation.provider} · {conversation.model}
            </Badge>
          )}
        </div>
        <Button variant="ghost" size="icon" onClick={onClose}>
          <X className="h-4 w-4" />
        </Button>
      </div>

      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
        {loading && <div className="text-sm text-muted-foreground">Loading…</div>}

        {!loading && conversation && conversation.messages.length === 0 && !streaming && (
          <div className="rounded-md border border-dashed bg-muted/30 px-3 py-4 text-sm text-muted-foreground">
            Ask anything about this scan&apos;s findings, migration strategies, index trade-offs, or
            safer query rewrites. Advice is review-only — Scandrix never auto-executes anything.
          </div>
        )}

        {conversation?.messages.map((m) => (
          <ChatBubble key={m.id} role={m.role} content={m.content} />
        ))}

        {streaming && <ChatBubble role="assistant" content={streamingText} streaming />}

        {error && (
          <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error}
          </div>
        )}
      </div>

      <div className="border-t px-3 py-2">
        <div className="flex items-end gap-2">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Ask about a finding, a migration plan, an index design..."
            rows={2}
            disabled={loading || streaming || !conversation}
            className="flex-1 resize-none rounded-md border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
          />
          <Button onClick={send} disabled={!input.trim() || streaming || !conversation} size="icon">
            <Send className="h-4 w-4" />
          </Button>
        </div>
        <div className="mt-1 text-[10px] text-muted-foreground">
          Enter to send · Shift+Enter for newline · AI is advisory, review before applying anything
        </div>
      </div>
    </div>
  );
}

function ChatBubble({
  role,
  content,
  streaming,
}: {
  role: 'user' | 'assistant' | 'system';
  content: string;
  streaming?: boolean;
}) {
  if (role === 'system') return null;
  const isUser = role === 'user';
  return (
    <div className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
      <div
        className={`max-w-[85%] rounded-lg px-3 py-2 text-sm whitespace-pre-wrap ${
          isUser
            ? 'bg-primary text-primary-foreground'
            : 'border bg-card text-card-foreground'
        }`}
      >
        {content || (streaming ? '…' : '')}
        {streaming && content && (
          <span className="inline-block w-1 h-3 ml-0.5 bg-current animate-pulse" />
        )}
      </div>
    </div>
  );
}
