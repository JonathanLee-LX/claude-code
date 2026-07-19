"use client";

import { User, Bot, AlertCircle } from "lucide-react";
import { cn, extractTextContent } from "@/lib/utils";
import type { Message, ContentBlock } from "@/lib/types";
import { ToolCall } from "@/components/tools/ToolCall";
import { MarkdownContent } from "./MarkdownContent";

interface MessageBubbleProps {
  message: Message;
}

function renderBlock(block: ContentBlock, key: number) {
  if (block.type === "text") {
    return <MarkdownContent key={key} content={block.text} />;
  }
  if (block.type === "tool_use") {
    const tool = block as Extract<ContentBlock, { type: "tool_use" }> & {
      result?: string;
      is_error?: boolean;
      is_running?: boolean;
    };
    return (
      <ToolCall
        key={key}
        name={tool.name}
        input={tool.input as Record<string, unknown>}
        result={tool.result}
        isError={tool.is_error}
        isRunning={tool.is_running}
      />
    );
  }
  if (block.type === "tool_result") {
    const result = block as Extract<ContentBlock, { type: "tool_result" }>;
    const text =
      typeof result.content === "string"
        ? result.content
        : Array.isArray(result.content)
          ? result.content
              .map((c) => (typeof c === "object" && "text" in c ? (c as { text: string }).text : ""))
              .join("")
          : "";
    return (
      <ToolCall
        key={key}
        name="result"
        input={{}}
        result={text}
        isError={result.is_error}
      />
    );
  }
  return null;
}

export function MessageBubble({ message }: MessageBubbleProps) {
  const isUser = message.role === "user";
  const isError = message.status === "error";
  const isAssistant = message.role === "assistant";
  const blocks = Array.isArray(message.content) ? message.content : null;
  const text = extractTextContent(message.content);

  return (
    <article
      className={cn(
        "flex gap-3 animate-fade-in",
        isUser && "flex-row-reverse"
      )}
      aria-label={isUser ? "You" : isError ? "Error from Claude" : "Claude"}
    >
      {/* Avatar — purely decorative, role conveyed by article label */}
      <div
        aria-hidden="true"
        className={cn(
          "w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 mt-0.5",
          isUser
            ? "bg-brand-600 text-white"
            : isError
              ? "bg-red-900 text-red-300"
              : "bg-surface-700 text-surface-300"
        )}
      >
        {isUser ? (
          <User className="w-4 h-4" aria-hidden="true" />
        ) : isError ? (
          <AlertCircle className="w-4 h-4" aria-hidden="true" />
        ) : (
          <Bot className="w-4 h-4" aria-hidden="true" />
        )}
      </div>

      {/* Content */}
      <div
        className={cn(
          "flex-1 min-w-0 max-w-3xl",
          isUser && "flex justify-end"
        )}
      >
        <div
          className={cn(
            "rounded-2xl px-4 py-3 text-sm",
            isUser
              ? "bg-brand-600 text-white rounded-tr-sm"
              : isError
                ? "bg-red-950 border border-red-800 text-red-200 rounded-tl-sm"
                : "bg-surface-800 text-surface-100 rounded-tl-sm"
          )}
        >
          {blocks ? (
            <div className="space-y-3">
              {blocks.map((block, i) => renderBlock(block, i))}
            </div>
          ) : isUser ? (
            <p className="whitespace-pre-wrap break-words">{text}</p>
          ) : (
            <MarkdownContent content={text} />
          )}
          {message.status === "streaming" && (
            <span
              aria-hidden="true"
              className="inline-block w-1.5 h-4 bg-current ml-0.5 animate-pulse-soft"
            />
          )}
        </div>
      </div>
    </article>
  );
}
