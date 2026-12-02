import { useStdout } from 'ink';
import { useStreamSize, type TerminalSize } from '#surfaces/core/terminal-kit-ink/index.js';

/** The size of the terminal Ink renders to, followed through the stream's one shared `resize` listener. */
export function useTerminalSize(): TerminalSize { return useStreamSize(useStdout().stdout); }
