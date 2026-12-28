import { createHash } from 'node:crypto';
import { FILE_TOKEN_PREFIX, type AgentToolSpec } from '#domain/index.js';
import { ABSENT_FILE_VERSION } from './files.js';
import { WORKSPACE_EDIT_TOOL_SPECS } from './target.js';

/** Lines `from`..`to` (1-based; `to` < `from` = none) of a file version a read returned unshortened, and how many lines the file has. */
export interface WorkspaceReadView { readonly rel: string; readonly version: string; readonly from: number; readonly to: number; readonly total: number }

/** What a whole-file write must name to replace an existing file (REV-376 P1). Derived from the path and the content, never the content's own digest,
 * so no other tool prints it: only a result that showed the model the whole file, or its own whole write, does. Nothing is remembered. */
export const workspaceFileToken = (rel: string, version: string) =>
  `${FILE_TOKEN_PREFIX}${createHash('sha256').update(`workspace-file-token:1\0${rel}\0${version}`).digest('hex').slice(0, 16)}`;

/** Why a whole-file write of an existing file is refused (protocol text); it never carries the token. */
const REFUSED = Object.freeze({
  unnamed: 'the file exists and this call names no version; nothing was written. Read the whole file in one call and pass its version= value, or use edit_file (the only way for a file that does not fit in one read)',
  changed: 'the file does not have the version this call names (a delivery, a command or the person changed it, or the version is of another file); nothing was written. Read the whole file again, keep the new content and retry' });
export const workspaceFileTokenRefusal = (rel: string, version: string, named: unknown): string | null => version === ABSENT_FILE_VERSION && (named === undefined || named === '') ? null
  : named === undefined || named === '' ? REFUSED.unnamed : version !== ABSENT_FILE_VERSION && named === workspaceFileToken(rel, version) ? null : REFUSED.changed;

const WHOLE_READ = 'version=none (to replace the whole file read all of it in one call, or use edit_file)';
/** A `read_file` content view with the file's token on its first line, or with why there is none. `intact`: the model gets this text as it is. */
export const withWorkspaceFileToken = (text: string, view: WorkspaceReadView | null, intact: boolean): string => text.startsWith('[deckent] read_file: mode=range')
  ? text.replace(/^[^\n]*/u, line => `${line} ${view && intact && view.from <= 1 && view.to >= view.total ? `version=${workspaceFileToken(view.rel, view.version)}` : WHOLE_READ}`) : text;

/** The chat's edit tools: `write_file` replaces an existing file only by its token. */
export const CHAT_EDIT_TOOL_SPECS: readonly AgentToolSpec[] = Object.freeze(WORKSPACE_EDIT_TOOL_SPECS.map(spec => spec.name !== 'write_file' ? spec : { ...spec,
  description: `${spec.description} To replace an existing file pass the version= value of a read_file result that showed all of it, or of your last write_file.`,
  inputSchema: { ...spec.inputSchema, properties: { ...spec.inputSchema.properties, version: { type: 'string', description: 'version= of the file being replaced' } } } }));
