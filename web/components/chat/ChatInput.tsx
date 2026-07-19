"use client";

import { useState, useRef, useCallback } from "react";
import { Send, Square, Paperclip } from "lucide-react";
import { useChatStore } from "@/lib/store";
import { streamClaudeCode, abortSession } from "@/lib/api";
import type { ContentBlock } from "@/lib/types";
import { cn } from "@/lib/utils";
import { MAX_MESSAGE_LENGTH } from "@/lib/constants";

interface ChatInputProps {
  conversationId: string;
}

export function ChatInput({ conversationId }: ChatInputProps) {
  const [input, setInput] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const { conversations, settings, addMessage, updateMessage } = useChatStore();
  const conversation = conversations.find((c) => c.id === conversationId);

  const handleSubmit = useCallback(async () => {
    const text = input.trim();
    if (!text || isStreaming) return;

    setInput("");
    setIsStreaming(true);

    // Add user message
    addMessage(conversationId, {
      role: "user",
      content: text,
      status: "complete",
    });

    // Add placeholder assistant message. Content is built up as a list of
    // content blocks (text + tool_use + tool_result) to mirror the TUI.
    const assistantId = addMessage(conversationId, {
      role: "assistant",
      content: [] as ContentBlock[],
      status: "streaming",
    });

    const controller = new AbortController();
    abortRef.current = controller;

    // Live text buffer for the current streaming assistant turn.
    let liveText = "";
    // Accumulated content blocks for the final assistant message.
    let blocks: ContentBlock[] = [];
    // Map of tool_use_id -> index in blocks, so tool_result can attach.
    const toolIndex = new Map<string, number>();

    const flushText = (text: string) => {
      // Replace the trailing text block (or append a new one) with live text.
      const last = blocks[blocks.length - 1];
      if (last && last.type === "text") {
        blocks[blocks.length - 1] = { type: "text", text };
      } else {
        blocks = [...blocks, { type: "text", text }];
      }
      updateMessage(conversationId, assistantId, {
        content: [...blocks],
        status: "streaming",
      });
    };

    try {
      for await (const ev of streamClaudeCode(conversationId, text, controller.signal)) {
        if (ev.type === "text") {
          liveText += ev.text;
          flushText(liveText);
        } else if (ev.type === "tool_use") {
          const idx = blocks.length;
          blocks = [
            ...blocks,
            {
              type: "tool_use",
              id: ev.id,
              name: ev.name,
              input: ev.input ?? {},
              is_running: true,
            } as ContentBlock,
          ];
          toolIndex.set(ev.id, idx);
          liveText = "";
          updateMessage(conversationId, assistantId, {
            content: [...blocks],
            status: "streaming",
          });
        } else if (ev.type === "tool_result") {
          const idx = toolIndex.get(ev.id);
          if (idx !== undefined) {
            const block = blocks[idx] as Extract<ContentBlock, { type: "tool_use" }>;
            blocks = blocks.map((b, i) =>
              i === idx
                ? ({
                    ...block,
                    result: ev.result,
                    is_error: ev.is_error,
                    is_running: false,
                  } as unknown as ContentBlock)
                : b,
            );
            updateMessage(conversationId, assistantId, {
              content: [...blocks],
              status: "streaming",
            });
          }
        } else if (ev.type === "done") {
          break;
        } else if (ev.type === "error") {
          updateMessage(conversationId, assistantId, {
            content: ev.error ?? "An error occurred",
            status: "error",
          });
          return;
        }
      }

      updateMessage(conversationId, assistantId, { status: "complete" });
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        updateMessage(conversationId, assistantId, {
          content: "Request failed. Please try again.",
          status: "error",
        });
      } else {
        updateMessage(conversationId, assistantId, { status: "complete" });
      }
    } finally {
      setIsStreaming(false);
      abortRef.current = null;
    }
  }, [input, isStreaming, conversationId, conversation, settings.model, addMessage, updateMessage]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
    void abortSession(conversationId);
  };

  const adjustHeight = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  };

  return (
    <div className="border-t border-surface-800 bg-surface-900/50 backdrop-blur-sm px-4 py-3">
      <div className="max-w-3xl mx-auto">
        <div
          className={cn(
            "flex items-end gap-2 rounded-xl border bg-surface-800 px-3 py-2",
            "border-surface-700 focus-within:border-brand-500 transition-colors"
          )}
        >
          <button
            className="p-1 text-surface-500 hover:text-surface-300 transition-colors flex-shrink-0 mb-0.5"
            aria-label="Attach file"
          >
            <Paperclip className="w-4 h-4" aria-hidden="true" />
          </button>

          <label htmlFor="chat-input" className="sr-only">
            Message
          </label>
          <textarea
            id="chat-input"
            ref={textareaRef}
            value={input}
            onChange={(e) => {
              setInput(e.target.value.slice(0, MAX_MESSAGE_LENGTH));
              adjustHeight();
            }}
            onKeyDown={handleKeyDown}
            placeholder="Message Claude Code..."
            rows={1}
            aria-label="Message"
            className={cn(
              "flex-1 resize-none bg-transparent text-sm text-surface-100",
              "placeholder:text-surface-500 focus:outline-none",
              "min-h-[24px] max-h-[200px] py-0.5"
            )}
          />

          {isStreaming ? (
            <button
              onClick={handleStop}
              aria-label="Stop generation"
              className="p-1.5 rounded-lg bg-surface-700 text-surface-300 hover:bg-surface-600 transition-colors flex-shrink-0"
            >
              <Square className="w-4 h-4" aria-hidden="true" />
            </button>
          ) : (
            <button
              onClick={handleSubmit}
              disabled={!input.trim()}
              aria-label="Send message"
              aria-disabled={!input.trim()}
              className={cn(
                "p-1.5 rounded-lg transition-colors flex-shrink-0",
                input.trim()
                  ? "bg-brand-600 text-white hover:bg-brand-700"
                  : "bg-surface-700 text-surface-500 cursor-not-allowed"
              )}
            >
              <Send className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
        </div>

        <p className="text-xs text-surface-600 text-center mt-2">
          Claude can make mistakes. Verify important information.
        </p>
      </div>
    </div>
  );
}
