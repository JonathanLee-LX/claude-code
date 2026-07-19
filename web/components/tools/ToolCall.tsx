"use client";

import { ToolBash } from "./ToolBash";
import { ToolFileRead } from "./ToolFileRead";
import { ToolFileEdit } from "./ToolFileEdit";
import { ToolFileWrite } from "./ToolFileWrite";
import { ToolGlob } from "./ToolGlob";
import { ToolGrep } from "./ToolGrep";
import { ToolWebFetch } from "./ToolWebFetch";
import { ToolUseBlock } from "./ToolUseBlock";

export interface ToolCallProps {
  name: string;
  input: Record<string, unknown>;
  result?: string;
  isError?: boolean;
  isRunning?: boolean;
}

/**
 * Renders a tool invocation using the same per-tool components the TUI uses,
 * with a generic JSON fallback for tools without a dedicated component.
 */
export function ToolCall({ name, input, result, isError, isRunning }: ToolCallProps) {
  const lower = name.toLowerCase();

  switch (lower) {
    case "bash":
      return <ToolBash input={input as never} result={result} isError={isError} isRunning={isRunning} />;
    case "read":
      return <ToolFileRead input={input as never} result={result} isError={isError} isRunning={isRunning} />;
    case "edit":
      return <ToolFileEdit input={input as never} result={result} isError={isError} isRunning={isRunning} />;
    case "write":
      return <ToolFileWrite input={input as never} result={result} isError={isError} isRunning={isRunning} />;
    case "glob":
      return <ToolGlob input={input as never} result={result} isError={isError} isRunning={isRunning} />;
    case "grep":
      return <ToolGrep input={input as never} result={result} isError={isError} isRunning={isRunning} />;
    case "webfetch":
      return <ToolWebFetch input={input as never} result={result} isError={isError} isRunning={isRunning} />;
    default:
      return (
        <ToolUseBlock
          toolName={name}
          toolInput={input}
          toolResult={result ?? null}
          isError={isError}
          isRunning={isRunning}
        >
          <div className="p-3 space-y-2 font-mono text-xs">
            <pre className="whitespace-pre-wrap break-words text-surface-300">
              {JSON.stringify(input, null, 2)}
            </pre>
            {result !== undefined && (
              <pre className="whitespace-pre-wrap break-words text-surface-400 border-t border-surface-700 pt-2">
                {result}
              </pre>
            )}
          </div>
        </ToolUseBlock>
      );
  }
}
