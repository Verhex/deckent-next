import { createElement, type ReactNode } from 'react';
import { useStdout, useWindowSize } from 'ink';
import { TerminalSizeContext, useStreamSize, type TerminalSize } from '#surfaces/core/terminal-kit-ink/index.js';

/** An Ink root measures the terminal once, with Ink's own rule (a stream without a size falls back as Ink does), for every view below it. */
export function TerminalSizeProvider({ children }: { readonly children?: ReactNode }) {
  return createElement(TerminalSizeContext.Provider, { value: useWindowSize() }, children);
}
/** The size of the terminal Ink renders to: the root's measurement, else the stream's one shared `resize` listener. */
export function useTerminalSize(): TerminalSize { return useStreamSize(useStdout().stdout); }
