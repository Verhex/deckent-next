// Standalone Node bootstrap mounted read-only. No host package imports at runtime.
import { get, request as httpRequest, createServer as createHttpServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { createServer, connect, type Socket } from 'node:net';
import { lstat, mkdir, open, readdir, readFile, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';

// Worker Event Contract v1 (domain/core/worker-event) produced here, inside the container: this file cannot import host packages,
// so the shapes are mirrored and the host re-validates every event. Redaction happens before any byte leaves the container.
/** Mirrors WORKER_TOOL_RESULT_REASON_SCHEMA_VERSION (REVISE 4019 e): a tool result with a reason is v5; every other event stays v1. */
const eventVersion = (kind: string, body: Record<string, unknown>) => kind === 'tool.result' && body['reason'] !== undefined ? 5 : 1;
type BridgeEvent = Record<string, unknown> & { kind: string };
// B7 GENERATED REDACTOR BEGIN
// Canonical source+table sha256: bfe5055fdfadf5228b446e864e1b4e359ee11b73ccc748f142f9ceff6bb55b4d; scripts/sync-worker-redactor.mjs --check
const REDACTION_TABLE = {"knownLabel":{"prefix":"‹secret:","suffix":"›","anonymous":"[REDACTED]"},"patterns":[{"id":"provider-token","locale":"sk-[A-Z]{2}(?![\\w-])","work":"(?:\\b|(?<=\\\\[nrt]))(?:sk-(?:ant-)?[\\w-]{32,}|ghs_[A-Za-z0-9]+_eyJ[\\w-]+\\.[\\w-]+\\.[\\w-]+|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{82,}|AKIA(?!IOSFODNN7EXAMPLE)[A-Z0-9]{16}|xox[abp]-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{36,}|AIza[A-Za-z0-9_-]{35})(?!\\w)","gate":true,"source":"\\b(?:sk-(?:ant-)?[\\w-]+|ghs_[A-Za-z0-9]+_eyJ[\\w-]+\\.[\\w-]+\\.[\\w-]+|gh[pousr]_[\\w]+|github_pat_[\\w]+|AKIA[A-Z0-9]{16}|xox[abp]-[A-Za-z0-9_-]{8,}|npm_[A-Za-z0-9]+|AIza[A-Za-z0-9_-]+)\\b","flags":"g","replacement":"[REDACTED]","streamPreviewSource":"\\b(?:sk-(?:ant-)?[\\w-]*|ghs_[A-Za-z0-9]+_eyJ[\\w.-]*|gh[pousr]_\\w*|github_pat_\\w*|AKIA[A-Z0-9]*|xox[abp]-[A-Za-z0-9_-]*|npm_[A-Za-z0-9]*|AIza[A-Za-z0-9_-]*)$"},{"id":"provider-access-token","work":true,"gate":true,"source":"(?:(?<![\\w-])|(?<=\\\\[nrt]))(?:hf_[A-Za-z0-9]{34}|glsa_[A-Za-z0-9]{32}_[0-9a-f]{8}|glc_eyJvIjoi[A-Za-z0-9+/]{80,220}={0,2}(?![+/=])|GR1348941[\\w-]{20}|t[1-3]_(?![a-z0-9_-]{20}|[A-Z0-9_-]{20}|(?:[a-z]{2,19}[_-]?)?(?:[A-Z][a-z]{2,19}[_-]?){1,7}(?![\\w-]))[1-9a-km-zA-HJ-NP-Z_-]{20}|(?:[A-Za-z0-9]{1,20}-)?(?:(?:gl(?:dt|rtr?|agent|wt)-[\\w-]{27,300}|gl(?:rct|hcat)-[\\w-]{23,300})\\.[0-9a-z]{2}\\.[0-9a-z]{9}|glft-[0-9a-f]{64}-[0-9]{1,20}|gl(?:cbt|jsrt|sat|iamat)-eyJ[\\w-]{10,1000}\\.eyJ[\\w-]{10,1000}\\.[\\w-]{20,1000}|gliam(?:rt|ac)-[\\w-]{43}\\.[\\w-]{43}|glptt-[\\w-]{40}|(?:gl(?:dt|ptt|rct|ffct|soat|ft)-|glrtr?-(?:t[1-3]_)?(?![a-z0-9_-]{20}|[A-Z0-9_-]{20}|(?:[a-z]{2,19}[_-]?)?(?:[A-Z][a-z]{2,19}[_-]?){1,7}(?![\\w-])))[\\w-]{20}|glcbt-[A-Za-z0-9]{1,5}_[\\w-]{20}|gloas-[\\w-]{64}|glagent-[\\w-]{50}|glimt-[0-9a-z]{20,25}))(?!\\w)","flags":"g","replacement":"[REDACTED]","streamPreviewSource":"(?:(?<![\\w-])|(?<=\\\\[nrt]))(?:hf_[A-Za-z0-9]{1,33}|glsa_[A-Za-z0-9]{0,32}(?:_[0-9a-f]{0,7})?|glc_[A-Za-z0-9+/]{1,228}={0,2}|GR1348941[\\w-]{1,19}|t[1-3]_[1-9a-km-zA-HJ-NP-Z_-]{1,19}|(?:[A-Za-z0-9]{1,20}-)?gl(?:dt|rtr?|agent|wt|rct|hcat|ptt|ffct|soat|ft|oas|imt|iamrt|iamac|cbt|jsrt|sat|iamat)-[\\w-]{1,1003}(?:\\.[\\w-]{0,1003}){0,2})$","liveOnly":true},{"id":"gitlab-access-token","work":true,"gate":false,"note":"The broader gitlab-token gate already covers these values. Keep its finding id and report it once.","source":"(?:(?<![\\w-])|(?<=\\\\[nrt]))(?:[A-Za-z0-9](?!(?<=\\\\[nrt])[A-Za-z0-9])[\\w-]{0,19}[-_])?(?!(?<=_)glpat-(?:[a-z_-]{20}|[A-Z_-]{20})(?!\\w))glpat-(?:[\\w-]{27,300}\\.(?:[0-9a-z]{2}\\.)?[0-9a-z]{9}|[\\w-]{20})(?!\\w)","flags":"g","replacement":"[REDACTED]","streamPreviewSource":"(?:(?<![\\w-])|(?<=\\\\[nrt]))(?:[A-Za-z0-9](?!(?<=\\\\[nrt])[A-Za-z0-9])[\\w-]{0,19}[-_])?glpat-[\\w-]{1,300}(?:\\.[0-9a-z]{0,9}(?:\\.[0-9a-z]{0,8})?)?$","liveOnly":true},{"id":"bearer-token","work":true,"gate":true,"source":"(Bearer\\s+)[A-Za-z0-9._~+/=-]{16,}","recordSource":"(Bearer\\s+)\\S+","flags":"gi","replacement":"$1[REDACTED]","streamSource":"\\bBearer\\s*$"},{"id":"url-userinfo","work":"(\\b[a-z][a-z0-9+.-]{0,31}://[^\\s/@:|\\x60\\x22<>?#]+:)(?!(?:password|passwd|change[_-]?(?:me|it)|example|dummy|placeholder|your[_-]?password(?:[_-]?here)?|secret|redacted|\\[REDACTED\\]|x{3,}|\\*+|\\$\\{[\\w.-]+\\}|\\$[a-z_]\\w*)@)[^\\s/@|\\x60\\x22<>?#]+(@)","gate":true,"source":"(\\b[a-z][a-z0-9+.-]{0,31}://[^\\s/@:|\\x60\\x22<>?#]+:)[^\\s/@|\\x60\\x22<>?#]+(@)","flags":"gi","replacement":"$1[REDACTED]$2","streamPreviewSource":"(\\b[a-z][a-z0-9+.-]{0,31}://[^\\s/@:|\\x60\\x22<>?#]+:)[^\\s/@|\\x60\\x22<>?#]*(@?)$"},{"id":"key-value","work":false,"gate":false,"source":"((?<![\\w-])(?:[\\w-]*(?:password|passwd|token|secret|api[_-]?key|private[_-]?key)|authorization|cookie)\\s*=\\s*)[^\\s;|&$()\\x60\\x27\\x22<>]+","flags":"gi","replacement":"$1[REDACTED]","streamSource":"(?<![\\w-])(?:[\\w-]*(?:password|passwd|token|secret|api[_-]?key|private[_-]?key)|authorization|cookie)\\s*(?:=\\s*)?$"},{"id":"jwt","work":true,"gate":true,"note":"Check for both dots before walking the prefix. Long base64 images otherwise exhaust the regex stack.","source":"((?<![\\w-])(?=[\\w-]*\\.[\\w-]+\\.)(?:(?!\\beyJ)[\\w-])*)\\beyJ[\\w-]+\\.[\\w-]+\\.[\\w-]+\\b","flags":"g","replacement":"$1[REDACTED]","streamPreviewSource":"((?<![\\w-])(?:(?!\\beyJ)[\\w-])*)\\beyJ[\\w-]*(?:\\.[\\w-]*){0,2}$"}],"wrappedValue":{"source":"\\r?\\n[ \\t]*(?=[^\\s,:;\"'\\x60<>}\\]\\\\]+\\r?(?:\\n|$)|[A-Za-z0-9+/_=-]*[0-9+/=]|[A-Z]?[a-z]+[A-Z]|[A-Z]{2}|[A-Za-z]{1,2}(?=\\s|$))[^\\s,:;\"'\\x60<>}\\]\\\\]+(?=$|[\\s,;])","pending":"^(?:\\r|\\r?\\n[ \\t]*)$","continuation":"^(?:[A-Za-z]{1,3}$|.*[+/=]|\\D*\\d\\D*\\d|.*[a-z][A-Z])"},"assignment":{"key":"(?:db[_-]?password|password|passwd|token|api[_-]?key)","literal":"^(?:readonly|str|string|number|boolean|bool|int|float|void|unknown|any|never|object|symbol|bigint|Buffer|null|undefined|true|false|example|placeholder|changeme|your[-_]password(?:[-_]here)?|\\.\\.\\.|\\$[A-Z_][A-Z_0-9]*|\\$\\{[\\w.-]+(?::?-)?\\}|<[^<>]*>)(?:\\[\\])?[;,:}\\])|]*$","expression":"^(?:[\\[{]|(?:await|new)$|(?!.*\\d{4})[a-z_$][\\w$]*(?:\\??\\.[a-z_$][\\w$]*)*(?:\\??\\.?(?:\\(|\\[))|(?!.*\\d{4})[a-z_$][\\w$]*(?:\\??\\.[a-z_$][\\w$]*)+[,;)}\\]]*$)","yamlBlock":"^[|>](?:[+-]?[1-9]?|[1-9][+-])$"},"pem":{"line":"(?:[ \\t]*(?:\\r?\\n|\\\\r\\\\n|\\\\n))[ \\t]*(?:(?:(?:\\d{1,10}(?:[ \\t]{0,8}[|:]|\\t)|[+>#*-]|//|/\\*|\\[[^\\]\\r\\n]{1,80}\\]|\\d{4}-\\d\\d-\\d\\d[T ]\\d\\d:\\d\\d:\\d\\d[.0-9Z:+-]{0,16}|\\d\\d:\\d\\d:\\d\\d[.0-9]{0,9}|(?:TRACE|DEBUG|INFO|WARN|ERROR|FATAL)(?=[ \\t]))(?:[ \\t]{0,16})){0,3}(?:-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----|(?:Proc-Type|DEK-Info|Version|Comment|Hash):[^\\r\\n\\\\]*|[A-Za-z0-9+/]+=*|=[A-Za-z0-9+/]{4})(?:[ \\t]*))?(?=\\r?$|\\r?\\n|\\\\[rn])","longLine":"(?:\\r?\\n|\\\\r\\\\n|\\\\n)[^\\r\\n]*[A-Za-z0-9+/]{32}=*[ \\t]*(?=\\r?$|\\r?\\n|\\\\[rn])","lookahead":16384},"recordPatterns":[{"id":"basic-header","source":"((?<![\\w-])(?:Proxy-)?Authorization[ \\t]*:\\s*Basic\\s+)(?!base64\\b|example\\b)[A-Za-z0-9+/_=-]+","flags":"gi","replacement":"$1[REDACTED]","streamSource":"\\bAuthorization[ \\t]*(?::\\s*(?:B(?:a(?:s(?:ic?)?)?)?\\s*)?)?$","distribution":true,"wrapped":true},{"id":"basic-token","source":"(\\bBasic\\s+)[A-Za-z0-9+/]+={0,2}","flags":"gi","replacement":"$1[REDACTED]","streamSource":"\\b[Bb]asic(?:\\s+[A-Za-z0-9+/=]*)?$","streamPreviewSource":"(\\b[Bb]asic\\s+)[A-Za-z0-9+/]+$","liveOnly":true,"distribution":true},{"id":"private-key-block","source":"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----","flags":"g","replacement":"[REDACTED]","streamSource":"-----BEGIN [A-Z0-9 \\t-]*\\r?$"},{"id":"password","source":"((?<![\\w.-])(?:db[_-]?password|password|passwd|token|api[_-]?key)[\"']?[ \\t]*:[ \\t]*(?:\\r?\\n[ \\t]*(?![a-z]+[ \\t]))?)(?![\\[{\"'\\x60]|[\\w-]+:(?:\\s|$)|#[ \\t]|[&*][\\w-]+(?=\\\\n|\\r?\\n|$)|\\\\[rn])[^\\s\"'\\x60\\\\]+","flags":"gi","replacement":"$1[REDACTED]","streamSource":"(?<![\\w.-])[\"']?(?:db[_-]?password|password|passwd|token|api[_-]?key)[\"']?[ \\t]*(?::[ \\t]*(?:\\r|\\r?\\n[ \\t]*)?(?:[\"']|[^\\s\"']+(?:[ \\t]+\\S*|\\r?\\n[ \\t]*\\*[ \\t]*\\S*)?)?)?$","distribution":true,"wrapped":true},{"id":"password-double-quoted","source":"((?<![\\w.-])(?:db[_-]?password|password|passwd|token|api[_-]?key)[\"']?[ \\t]*:[ \\t]*(?:\\r?\\n[ \\t]*)?\")(?!(?:\\$\\{[\\w.-]+\\}|<[^<>\\r\\n]*>|\\{\\{[ \\t]*[\\w.-]+[ \\t]*\\}\\}|[ \\t]*|example|\\.\\.\\.|placeholder)\")(?:[^\"\\\\\\r\\n]|\\\\(?:[^\\r\\n]|(?=\\r|\\n|$)))+","flags":"gi","replacement":"$1[REDACTED]","distribution":true,"streamSource":"((?<![\\w.-])(?:db[_-]?password|password|passwd|token|api[_-]?key)[\"']?[ \\t]*:[ \\t]*(?:\\r?\\n[ \\t]*)?\")(?:[^\"\\\\\\r\\n]|\\\\[^\\r\\n])*\"$"},{"id":"password-single-quoted","source":"((?<![\\w.-])(?:db[_-]?password|password|passwd|token|api[_-]?key)[\"']?[ \\t]*:[ \\t]*(?:\\r?\\n[ \\t]*)?')(?!(?:\\$\\{[\\w.-]+\\}|<[^<>\\r\\n]*>|\\{\\{[ \\t]*[\\w.-]+[ \\t]*\\}\\}|[ \\t]*|example|\\.\\.\\.|placeholder)')(?:[^'\\\\\\r\\n]|\\\\(?:[^\\r\\n]|(?=\\r|\\n|$)))+","flags":"gi","replacement":"$1[REDACTED]","distribution":true,"streamSource":"((?<![\\w.-])(?:db[_-]?password|password|passwd|token|api[_-]?key)[\"']?[ \\t]*:[ \\t]*(?:\\r?\\n[ \\t]*)?')(?:[^'\\\\\\r\\n]|\\\\[^\\r\\n])*'$"}],"gatePatterns":[{"id":"private-key-block","work":"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----(?=([ \\t]*(?:(?:\\r?\\n|\\\\r\\\\n|\\\\n)[ \\t]*)?(?:(?:Proc-Type|DEK-Info|Version|Comment|Hash):[^\\r\\n\\\\]*(?:\\r?\\n|\\\\r\\\\n|\\\\n)[ \\t]*)*(?:\\r?\\n|\\\\r\\\\n|\\\\n)?[A-Za-z0-9+/]{16,}))","source":"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----","distributionSource":"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[ \\t\\r\\n]+(?:[A-Za-z0-9-]+:[^\\r\\n]*[\\r\\n]+)*(?:[A-Za-z0-9+/][ \\t\\r\\n]*){32}","flags":""},{"id":"gitlab-token","work":false,"source":"(?:\\b|(?<=_|\\\\[nrt]))(?!(?<=_)glpat-(?:[a-z_-]{20}|[A-Z_-]{20})(?!\\w))glpat-[\\w-]{20,}","flags":""},{"id":"aws-temporary-key","work":true,"source":"\\bASIA[A-Z0-9]{16}\\b","flags":""},{"id":"aws-secret-key","work":true,"source":"aws_?secret_?access_?key[\"']?\\s*[:=]\\s*[\"']?[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])","flags":"i"},{"id":"stripe-key","work":true,"source":"\\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}","flags":""},{"id":"slack-token","work":"\\b(?:xox[a-z]|xapp)-[A-Za-z0-9-]{20,}","source":"\\b(?:xox[a-z]|xapp)-[A-Za-z0-9-]{8,}","flags":""},{"id":"pypi-token","work":true,"source":"\\bpypi-[A-Za-z0-9_-]{50,}","flags":""},{"id":"azure-account-key","work":true,"source":"\\b(?:AccountKey|SharedAccessKey)=[A-Za-z0-9+/]{20,}={0,2}","flags":"i"}],"diagnosticPatterns":[{"id":"basic-bearer","source":"\\b(?:Basic|Bearer)\\s+\\S+","flags":"giu","replacement":"[REDACTED]"},{"id":"private-key-block","source":"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[^\\r\\n]*","flags":"gu","replacement":"[REDACTED]"},{"id":"key-value","source":"(?<![\\w-])((?:[\"']?[\\w-]*(?:password|passwd|pwd|token|secret|api[_-]?key|private[_-]?key|credentials?)[\"']?|[\"']?(?:authorization|cookie)[\"']?)\\s*[:=]\\s*)(?:\"(?:[^\"\\\\\\r\\n]|\\\\.?)*(?:\"|$)|'(?:[^'\\\\\\r\\n]|\\\\.?)*(?:'|$)|[^\\s,;}]+)","flags":"gimu","replacement":"$1[REDACTED]"},{"id":"url","source":"\\b[a-z][a-z0-9+.-]*:\\/\\/[^\\s<>\"'`]+","flags":"giu","parts":[{"source":"(\\/\\/)[^/?#]*@","flags":"u","replacement":"$1[REDACTED]@"},{"source":"[?#].*$","flags":"u","replacement":"?[REDACTED]"}]},{"id":"email","source":"(?<![\\p{L}\\p{N}.!#$%&'*+/=?^_`{|}~-])[\\p{L}\\p{N}.!#$%&'*+/=?^_`{|}~-]+@[\\p{L}\\p{N}.-]+","flags":"giu","replacement":"[REDACTED]"},{"id":"long-run","source":"[A-Za-z0-9_+/.=-]{24,}","flags":"gu","replacement":"[REDACTED]"}],"configSecret":{"id":"config-secret","note":"S6 pre-dispatch gate only (redaction ignores it): the key-value vocabulary narrowed to config-like files and non-placeholder literal values. key-value itself stays gate:false (it matches ordinary code).","files":[".env",".env.*","*.json","*.yaml","*.yml","*.toml","*.ini","*.properties","*.conf","*.cfg","*.xml","docker-compose*","*.config"],"keys":["password","passwd","pwd","secret","token","api[_-]?key","private[_-]?key","access[_-]?key","account[_-]?key","shared[_-]?access[_-]?key","credentials?","connection[_-]?string","authorization","cookie"],"assignmentSource":"(?<![\\w.-])[\"']?([\\w.-]*(?:{keys}))[\"']?[ \\t]*[:=](?:[ \\t]*|\\s*(?=[\"']))(?:\"([^\"\\r\\n]*)\"|'([^'\\r\\n]*)'|(\\$\\{\\{[^}\\r\\n]*\\}\\}(?=(?:[ \\t]+#[^\\r\\n]*)?[ \\t]*(?:\\r\\n|\\r|\\n|$))|\\$\\{[^}\\r\\n]*\\}|<[^>\\r\\n]*>|[^\\s\"',;#}\\]<]+))","elementSource":"<(?:[\\w.-]+:)?([\\w.-]*(?:{keys}))(?:\\s[^<>]*)?>([^<\\r\\n]*)</","flags":"gi","placeholders":["^\\$\\{[A-Za-z_][A-Za-z0-9_]*(?::?\\?[^}]*)?\\}$","^\\$\\(?[A-Za-z_][A-Za-z0-9_]*\\)?$","^%[A-Za-z_][A-Za-z0-9_]*%$","^<[^<>]*>$","^\\{\\{[^'\"{}]*\\}\\}$","^\\$\\{\\{[ \\t]*(?:github|secrets|env|vars|inputs|steps|needs|matrix|runner|job|strategy)\\.[A-Za-z0-9_.\\-]+[ \\t]*\\}\\}$","^\\*+$","^[xX]+$","^(?:changeme|change[_-]?me|change[_-]?it|example|dummy|redacted|placeholder|null|none|nil|true|false|todo|tbd|fixme|secret|password|your[_-][\\w-]*|xxx[\\w-]*|\\.\\.\\.)$"],"minValueLength":6,"envDefaultSource":"^\\$\\{[A-Za-z_][A-Za-z0-9_]*:?[-=](.*)\\}$"}};

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface NamedKnownSecret { readonly name: string | null; readonly value: string }
export interface RedactionMatch { readonly kind: string; readonly count: number }
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface RedactionResult { readonly text: string; readonly knownMatches: number; readonly patternMatches: readonly RedactionMatch[] }
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). Opaque, per-operation snapshot of values already resolved by an authorized producer. JSON never exposes the values. */
export interface KnownSecretSpan { readonly start: number; readonly end: number; readonly label: string }
export interface KnownSecretSnapshot {
  readonly spans: (text: string) => readonly KnownSecretSpan[];
  /** Earliest suffix that can still grow into an exact known value; never exposes the values. */
  readonly pendingStart: (text: string) => number;
  /** Unmatched units of an oversized registered prefix, without copying its value into stream state. */
  readonly remaining?: (prefix: string) => number;
  /** Record attribution only; raw known values take priority over this snapshot's own label lookalikes. */
  readonly recordSpans: (text: string) => readonly KnownSecretSpan[];
  readonly apply: (text: string, redactRest: (text: string) => string) => { readonly text: string; readonly matches: number };
}
const label = (name: string | null) => name === null ? REDACTION_TABLE.knownLabel.anonymous : REDACTION_TABLE.knownLabel.prefix + name + REDACTION_TABLE.knownLabel.suffix;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const invisibleSeparator = /[\u200B-\u200D\u2060\uFEFF\u202A-\u202E\u2066-\u2069]/u;
const separators = new RegExp(invisibleSeparator.source, 'gu');
/** Every exact UTF-16 start is covered; longest value wins at the same start, duplicate values use the first canonical name. */
export function snapshotKnownSecrets(input: readonly NamedKnownSecret[]): KnownSecretSnapshot {
  if (input.some(entry => entry.name !== null && !/^[A-Z_][A-Z0-9_]{0,127}$/.test(entry.name))) throw new Error('REDACTION_KNOWN_NAME_INVALID');
  const entries = input.filter(entry => entry.value.length >= 6)
    .map(entry => ({ ...entry })).sort((a, b) => b.value.length - a.value.length || ((a.name ?? '') < (b.name ?? '') ? -1 : (a.name ?? '') > (b.name ?? '') ? 1 : 0));
  const names = new Map<string, string | null>();
  for (const entry of entries) if (!names.has(entry.value)) names.set(entry.value, entry.name);
  const source = [...names.keys()].map(escape).join('|'), sourcePattern = new RegExp(`(?=(${source}))`, 'g');
  const exactSpans = (text: string): readonly KnownSecretSpan[] => Object.freeze(source ? [...text.matchAll(sourcePattern)]
    .map(match => Object.freeze({ start: match.index, end: match.index + match[1]!.length, label: label(names.get(match[1]!) ?? null) })) : []);
  // Search a folded copy only. Project matches back to the original UTF-16 range, including all interior separators.
  const fold = (text: string, lines: boolean) => {
    const offsets: number[] = [];
    for (let at = 0; at < text.length; at++) {
      if (lines ? text[at] === '\n' || text[at] === '\r' && text[at + 1] === '\n' : invisibleSeparator.test(text[at]!)) continue;
      offsets.push(at);
    }
    return { text: text.replace(lines ? /\r?\n/g : separators, ''), offsets };
  };
  const foldedSpans = (text: string, lines: boolean): readonly KnownSecretSpan[] => {
    const flat = fold(text, lines);
    return (lines ? spans : exactSpans)(flat.text).flatMap(span => {
      const start = flat.offsets[span.start]!, end = flat.offsets[span.end - 1]! + 1;
      return end - start > span.end - span.start ? [Object.freeze({ ...span, start, end })] : [];
    });
  };
  const order = (a: KnownSecretSpan, b: KnownSecretSpan) => a.start - b.start || b.end - a.end;
  const spans = (text: string): readonly KnownSecretSpan[] => !source || !invisibleSeparator.test(text) ? exactSpans(text)
    : Object.freeze([...exactSpans(text), ...foldedSpans(text, false)].sort(order));
  const recordSource = [...new Set([...names.values()].filter(name => name !== null).map(label))].map(escape).join('|'), recordPattern = new RegExp(`(?=(${recordSource}))`, 'g');
  const recordSpans = (text: string): readonly KnownSecretSpan[] => {
    const raw = [...spans(text), ...(source && text.includes('\n') ? foldedSpans(text, true) : [])].sort(order), records: KnownSecretSpan[] = [];
    let rawIndex = 0, rawEnd = 0;
    if (recordSource) for (const match of text.matchAll(recordPattern)) {
      const start = match.index, end = start + match[1]!.length;
      while (rawIndex < raw.length && raw[rawIndex]!.start < end) { rawEnd = Math.max(rawEnd, raw[rawIndex]!.end); rawIndex++; }
      // A literal label containing an actual registered value is still raw secret text, never a masking exemption.
      if (rawEnd <= start) records.push(Object.freeze({ start, end, label: match[1]! }));
    }
    return Object.freeze([...raw, ...records]);
  };
  const suffixStart = (text: string): number => {
    let start = text.length;
    for (const value of names.keys()) for (let length = Math.min(text.length, value.length - 1); length > text.length - start; length--) {
      if (value.startsWith(text.slice(-length))) { start = text.length - length; break; }
    }
    return start;
  };
  const pendingStart = (text: string): number => {
    if (!source) return text.length;
    let exact = suffixStart(text);
    if (invisibleSeparator.test(text)) {
      const flat = fold(text, false), start = pendingStart(flat.text);
      if (start < flat.text.length) exact = Math.min(exact, flat.offsets[start]!);
    }
    // A trailing CR may be the first byte of a CRLF split across deltas; it cannot release a known prefix.
    if (text.endsWith('\r')) {
      const candidate = text.replace(/\r+$/g, ''), before = pendingStart(candidate);
      return Math.min(exact, before < candidate.length ? before : text.length);
    }
    if (!text.includes('\n')) return exact;
    const flat = fold(text, true), start = suffixStart(flat.text);
    return Math.min(exact, start < flat.text.length ? flat.offsets[start]! : text.length);
  };
  const remaining = (prefix: string) => {
    const flat = prefix.replace(separators, '').replace(/\r?\n|\r+$/g, '');
    for (const value of names.keys()) if (value.startsWith(prefix) || flat && value.startsWith(flat)) {
      return value.replace(separators, '').replace(/\r?\n/g, '').length - flat.length;
    }
    return 0;
  };
  return Object.freeze({ spans, recordSpans, pendingStart, remaining, apply(text: string, redactRest: (text: string) => string) {
    const matches = spans(text), merged: { start: number; end: number; labels: string[] }[] = [];
    for (const match of matches) {
      const previous = merged.at(-1);
      if (previous && match.start < previous.end) { previous.end = Math.max(previous.end, match.end); previous.labels.push(match.label); }
      else merged.push({ start: match.start, end: match.end, labels: [match.label] });
    }
    let cursor = 0, out = '';
    for (const match of merged) {
      out += redactRest(text.slice(cursor, match.start)) + [...new Set(match.labels)].join('');
      cursor = match.end;
    }
    return { text: out + redactRest(text.slice(cursor)), matches: matches.length };
  } });
}
export const EMPTY_KNOWN_SECRETS = snapshotKnownSecrets([]);
/** One canonical versioned table; the standalone worker mirror is generated from this table and implementation. */
export const REDACTION_PATTERNS = Object.freeze(REDACTION_TABLE.patterns.map(row => Object.freeze({ ...row })));
// RECORD-only rules never change standing approvals, decision counters or worker tree admission.
const RECORD_PATTERNS = Object.freeze([...REDACTION_PATTERNS, ...REDACTION_TABLE.recordPatterns.map(row => Object.freeze({ ...row }))]);
const wrappedValue = new RegExp(REDACTION_TABLE.wrappedValue.source, 'y');
const continuation = new RegExp(REDACTION_TABLE.wrappedValue.continuation);
/** A live preview protects an undecided final word. Never extend that uncertainty over completed lines. */
function recordEnd(text: string, end: number, wrapped: boolean, value: string, live: boolean): number {
  while (wrapped && (text[end] === '\n' || text[end] === '\r')) {
    wrappedValue.lastIndex = end;
    const line = wrappedValue.exec(text);
    if (!line || value.length > 1 && !(live && wrappedValue.lastIndex === text.length) && !continuation.test(line[0].trim())) break;
    end = wrappedValue.lastIndex;
  }
  return end;
}
/** S6 gate-only row of the same table: the key-value vocabulary narrowed to config-like files and non-placeholder values (redaction ignores it). */
export const REDACTION_CONFIG_SECRET = Object.freeze(REDACTION_TABLE.configSecret);
/** S6 gate-only rows of the same table (credential families the record redactor does not mask yet; redaction ignores them). */
export const REDACTION_GATE_PATTERNS = Object.freeze(REDACTION_TABLE.gatePatterns.map(row => Object.freeze({ ...row })));
/** Compiled once per table (KG8 P11); matchAll and a global replace work on their own copy, `.test` uses the non-global one (a global regex keeps lastIndex). */
const COMPILED = REDACTION_PATTERNS.map(row => Object.freeze({ row, source: new RegExp(row.source, row.flags), test: new RegExp(row.source, row.flags.replace('g', '')) }));
export const RECORD = Object.freeze(RECORD_PATTERNS.map(row => Object.freeze({ row, wrapped: 'wrapped' in row && !!row.wrapped,
  record: new RegExp('recordSource' in row ? row.recordSource ?? row.source : row.source, row.flags) })));
const patterns = (text: string) => Object.freeze(COMPILED.map(row => ({ kind: row.row.id, count: [...text.matchAll(row.source)].length })).filter(row => row.count > 0).map(row => Object.freeze(row)));
const { assignment, pem } = REDACTION_TABLE;
const fieldKey = new RegExp('^' + assignment.key + '$', 'i'), literal = new RegExp(assignment.literal, 'i');
const expression = new RegExp(assignment.expression, 'i'), yamlBlock = new RegExp(assignment.yamlBlock);
const pemLine = new RegExp(pem.line, 'y'), longLine = new RegExp(pem.longLine, 'y');
const at = (pattern: RegExp, text: string, offset: number) => {
  pattern.lastIndex = offset;
  return pattern.exec(text)?.[0].length ?? 0;
};
const inlineBody = /[A-Za-z0-9+/]+=*/y;
const workDisplay = Symbol('accepted work');
type RecordMode = boolean | 'diagnostic' | typeof workDisplay;
const localeCode = new RegExp(REDACTION_PATTERNS.find(row => row.locale)!.locale!, 'y');
/** Human work display only. Preserve all other record coverage, including overlapping known values. */
export function displayWorkText(text: string, known: KnownSecretSnapshot = EMPTY_KNOWN_SECRETS): string {
  return hasSecret(text, known, 'work') ? REDACTION_TABLE.knownLabel.anonymous : redactForRecord(text, known, workDisplay);
}
export function privateKeyEnd(text: string, start: number, marker: string, mode: RecordMode | 'body') {
  let end = start + marker.length;
  const close = marker.replace('BEGIN', 'END');
  // A diff or log may decorate every line differently. Never detach an undecided block in a live preview.
  const limit = start + pem.lookahead;
  const offset = mode === 'body' ? -1 : text.slice(end, limit).indexOf(close);
  if (offset >= 0) return end + offset + close.length;
  if (mode === 'diagnostic' || mode === true && text.length < limit) return text.length;
  if (!/^(?:[ \t]*(?:\r?\n|\\[rn])|[A-Za-z0-9+/])/u.test(text.slice(end))) return start;
  end += at(inlineBody, text, end);
  for (;;) {
    const line = at(pemLine, text, end) || at(longLine, text, end);
    if (!line || end + line === text.length && !text.slice(end).trim() && !text.endsWith('-----', end)) return end;
    end += line;
    if (mode === 'body' || end >= limit - close.length) {
      const next = /^(?:\r?\n|\\r\\n|\\n)[ \t]*/u.exec(text.slice(end));
      if (next && text.startsWith(close, end + next[0].length)) return end + next[0].length + close.length;
    }
  }
}
const blockLine = /\r?\n([ \t]*)([^\r\n]*)/y;
function blockEnd(text: string, start: number, end: number) {
  if (text[end] !== '\n' && text[end] !== '\r') return end;
  const parent = /^[ \t]*/u.exec(text.slice(text.lastIndexOf('\n', start) + 1, start))![0].length;
  let indent = 0;
  for (;;) {
    blockLine.lastIndex = end;
    const line = blockLine.exec(text);
    if (!line || !line[2] && blockLine.lastIndex === text.length) return end;
    if (line[2]) {
      const spaces = line[1]!.length;
      if (spaces <= parent || spaces < indent) return end;
      indent ||= spaces;
    }
    end += line[0].length;
  }
}
function ordinaryAssignment(text: string, value: string, end: number, token: boolean) {
  if (literal.test(value) || expression.test(value) || value.startsWith('=')) return true;
  if (/^[a-z_$][\w$]*$/iu.test(value) && text[end] === '(') return true;
  if (!token) return false;
  if (/^(?:[A-Z][a-z]+|[a-z]+\.)$/u.test(value)) return true;
  // A token can also be a word in prose, a schema binding or a callback in an object literal.
  return /^[a-z]+$/iu.test(value) && /^(?:[ \t]+[\p{L}{]|\r?\n[ \t]*\*[ \t])/u.test(text.slice(end))
    || /^[a-z_$][\w$]*[},]?$/iu.test(value) && /[a-z][A-Z]/u.test(value) && (/[},]$/u.test(value) || /^[ \t]*[},]/u.test(text.slice(end)))
    || /^[a-z_$][\w$]*,$/iu.test(value) && /^[ \t]+[a-z_$][\w$]*\s*:/iu.test(text.slice(end))
    || value === 'async' && /^[ \t]+\(/u.test(text.slice(end))
    || /^\$\{[\w$.]+\([^{}]*\)\}$/u.test(value) || value === '()';
}
function codeAssignment(text: string, index: number, prefix: string, value: string, end: number) {
  if (!/[ \t]=/u.test(prefix)) return false;
  if (/^={1,2}$/u.test(value) && /\s/u.test(text[end] ?? '')) return true; // Spaced equality comparison.
  if (!/=[ \t]/u.test(prefix)) return false;
  if (/^[a-z_$][\w$]*(?:\??\.[a-z_$][\w$]*)*(?:\??\.?[([])/iu.test(value + (text[end] ?? ''))) return true;
  if (/password[ \t]+=/iu.test(prefix) && !literal.test(value)) return false;
  const before = text.slice(Math.max(0, index - 256), index);
  return /\b(?:const|let|var|type)[ \t]+(?:[^;\r\n]*,[ \t]*)?$/u.test(before) && (expression.test(value) || literal.test(value))
    || /^(?:await|new)$/u.test(value) && /^[ \t]+[\w$.]+\(/u.test(text.slice(end))
    || /^(?:true|false)$/u.test(value) && /^;[ \t]+\w+\.\w+\(/u.test(text.slice(end));
}
function basicPair(value: string) {
  try { return /^[^:\r\n]+:[^\r\n]+$/u.test(atob(value)); } catch { return false; }
}
/** Keep raw candidates until the stream can decide whether a partial expression is a credential. */
export function* recordMatches(text: string, rule: typeof RECORD[number], mode: RecordMode = false) {
  const { row, record, wrapped } = rule;
  let through = 0;
  for (const match of text.matchAll(record)) {
    if (match.index < through) continue;
    const prefix = row.replacement.startsWith('$1') ? match[1]!.length : 0;
    const start = match.index + prefix, value = match[0].slice(prefix);
    let end = match.index + match[0].length, mask = true;
    if (mode === workDisplay && (row.id === 'provider-token' && at(localeCode, text, start) === value.length
      || row.id === 'key-value' && /^secret[ \t]*=[ \t]*(?:true|false|null)$/iu.test(match[0]))) continue;
    if (row.id === 'private-key-block') {
      const stop = privateKeyEnd(text, start, value, mode);
      mask = stop > start;
      if (mask) end = through = stop;
    } else if (row.id === 'bearer-token') {
      const delimiter = /"(?=\s*[,}\]])/u.exec(value);
      if (delimiter) end = start + delimiter.index;
    } else if (row.id === 'basic-token') mask = basicPair(value);
    else if (row.id === 'password' && yamlBlock.test(value)) {
      end = through = blockEnd(text, start, end);
    } else {
      if (row.id === 'key-value') mask = !codeAssignment(text, match.index, match[1]!, value, end);
      else if (row.id === 'password') {
        const scalar = match[1]!.includes('"') && /^(-?\d[.\deE+-]*|true|false|null)(?=[,}\]])/u.exec(value);
        if (scalar) { end = start + scalar[0].length; mask = /^-?\d/u.test(scalar[0]); }
        else {
          // A directory named "token:" between slashes is not a field. Known values still cover the entire path.
          const directory = text[match.index - 1] === '/' && /^token:\//iu.test(match[0]);
          mask = !directory && (/\n\s*\n/u.test(match[1]!) || !ordinaryAssignment(text, value, end, /^token\b/iu.test(match[0])));
        }
      }
      end = recordEnd(text, end, wrapped, value, mode === true);
    }
    if (row.id.startsWith('password-') && text[match.index - 1] === match[1]!.at(-1) && !/["']\s*:/u.test(match[1]!)) mask = false;
    // The fallback in a conditional such as keep(token) ? token : 'none' is not an assignment.
    if (row.id.startsWith('password-') && value === 'none' && /^token[ \t]*:/iu.test(match[0])
      && /\?[ \t]*$/u.test(text.slice(0, match.index)) && text[end] === match[1]!.at(-1)) mask = false;
    // Translation catalogs use dotted paths ending in the field's name.
    if (row.id.startsWith('password-') && /^token[ \t]*:/iu.test(match[0]) && /^[a-z]+(?:\.[a-z]+)+\.token$/u.test(value) && text[end + 1] === ',') mask = false;
    const index = row.id.startsWith('password') && /["']/u.test(text[match.index - 1] ?? '') ? match.index - 1 : match.index;
    yield { index, start, end, mask, suffix: row.replacement.endsWith('$2') ? match[2]!.length : 0 };
  }
}
export function hasDistributionAssignment(text: string): boolean {
  for (const rule of RECORD) if ('distribution' in rule.row && rule.row.distribution) {
    for (const match of recordMatches(text, rule)) if (match.mask) return true;
  }
  return false;
}
const placeholder = /^(?:\s*|example|placeholder|\.\.\.|\$\{[\w.-]+\}|<[^<>\r\n]*>|\{\{\s*[\w.-]+\s*\}\})$/iu;
const maskField = (key: string, value: string, project: (text: string) => string) =>
  fieldKey.test(key) && !placeholder.test(value) ? REDACTION_TABLE.knownLabel.anonymous : project(value);
function maskPrimitive(key: string, input: number | boolean, project: (text: string) => string) {
  const raw = String(input), safe = project(raw);
  if (safe === raw) return typeof input === 'number' && fieldKey.test(key) ? REDACTION_TABLE.knownLabel.anonymous : input;
  // A record projector quotes a masked top-level JSON number. The enclosing serializer adds its own quotes.
  return safe.startsWith('"') && safe.endsWith('"') ? JSON.parse(safe) as string : safe;
}
/** Project keys and scalar values before encoding. JSON delimiters never enter a field's match. */
export function redactJsonFields(input: unknown, project: (text: string) => string, key = ''): unknown {
  if (typeof input === 'string') return maskField(key, input, project);
  if (typeof input === 'number' || typeof input === 'boolean') return maskPrimitive(key, input, project);
  if (Array.isArray(input)) return input.map(value => redactJsonFields(value, project, key));
  if (input && typeof input === 'object') return Object.fromEntries(Object.entries(input)
    .map(([name, value]) => [project(name), redactJsonFields(value, project, name)]));
  return input;
}
/** Already validated JSON. Walk string delimiters without a regex backtracking frame per character or escape. */
function* jsonTokens(text: string) {
  const token = /["{}[\]]|[-+.\w]+/gu, delimiter = /["\\]/gu;
  for (let match; (match = token.exec(text));) {
    if (match[0] === '"') {
      delimiter.lastIndex = token.lastIndex;
      while (delimiter.test(text) && text[delimiter.lastIndex - 1] === '\\') delimiter.lastIndex++;
      token.lastIndex = delimiter.lastIndex;
    }
    yield { lexeme: text.slice(match.index, token.lastIndex), offset: match.index };
  }
}
/** Project JSON string values in place. Preserve whitespace, keys, duplicate members and all unchanged evidence bytes. */
export function projectJsonStrings(text: string, project: (value: string, field: string, parent: string) => string): string {
  const arrays: string[] = [], parents: string[] = [];
  let field = '', output = '', cursor = 0;
  for (const { lexeme, offset } of jsonTokens(text)) {
    if (lexeme === '[' || lexeme === '{') { parents.push(field); arrays.push(lexeme === '[' ? field : ''); }
    else if (lexeme === ']' || lexeme === '}') { parents.pop(); arrays.pop(); }
    else if (lexeme.startsWith('"')) {
      const value = JSON.parse(lexeme) as string;
      if (/^\s*:/u.test(text.slice(offset + lexeme.length))) { field = value; continue; }
      const safe = project(value, field, parents.at(-1) ?? '');
      if (safe !== value) {
        output += text.slice(cursor, offset) + JSON.stringify(safe);
        cursor = offset + lexeme.length;
      }
    }
    field = arrays.at(-1) ?? '';
  }
  return output + text.slice(cursor);
}
/** Raw scanning already sees unescaped strings. Decode the others individually, including keys and duplicate fields, without recursion. */
export function* escapedJsonFields(text: string): Generator<string> {
  if (!text.includes('\\') || !/^\s*[[{"]/u.test(text)) return;
  try { JSON.parse(text); } catch { return; }
  for (const { lexeme } of jsonTokens(text)) if (lexeme.includes('\\')) yield JSON.parse(lexeme) as string;
}
/** A file or tool text may itself be JSON. Keep formatting, escapes and duplicate keys outside changed scalars. */
export function redactForRecord(text: string, known: KnownSecretSnapshot = EMPTY_KNOWN_SECRETS, mode: RecordMode = false): string {
  if (/^\s*[[{"]/u.test(text) && /[\]}"]\s*$/u.test(text)) {
    try { JSON.parse(text); } catch { return redactPlain(text, known, mode); }
    const whole = known.spans(text).find(span => span.start === 0 && span.end === text.length);
    if (whole) return JSON.stringify(whole.label);
    const arrays: string[] = [];
    let field = '';
    const project = (part: string) => redactForRecord(part, known, mode);
    const replace = (token: string, offset: number) => {
      if (token === '[' || token === '{') {
        arrays.push(token === '[' ? field : '');
        field = arrays.at(-1)!;
        return token;
      }
      if (token === ']' || token === '}') {
        arrays.pop();
        field = arrays.at(-1) ?? '';
        return token;
      }
      if (!token.startsWith('"')) {
        const scalar = JSON.parse(token) as number | boolean | null;
        const safe = scalar === null ? null : maskPrimitive(field, scalar, project);
        field = arrays.at(-1) ?? '';
        if (typeof safe === 'string') return JSON.stringify(safe);
        return known.spans(token).length ? JSON.stringify(redactPlain(token, known, mode)) : token;
      }
      const value = JSON.parse(token) as string;
      const key = /^\s*:/u.test(text.slice(offset + token.length));
      const safe = key ? project(value) : maskField(field, value, project);
      field = key ? value : arrays.at(-1) ?? '';
      return safe === value ? token : JSON.stringify(safe);
    };
    let output = '', cursor = 0;
    for (const { lexeme, offset } of jsonTokens(text)) {
      const safe = replace(lexeme, offset);
      if (safe === lexeme) continue;
      output += text.slice(cursor, offset) + safe;
      cursor = offset + lexeme.length;
    }
    return output + text.slice(cursor);
  }
  const result = redactPlain(text, known, mode);
  return result !== text && /^\s*-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?\s*$/u.test(text) ? JSON.stringify(result) : result;
}
/** Derived record text only: recordSource keeps legacy record coverage (Bearer); counters/standing use source (jwt's is linear, SEC-6/6b F39).
 * Merge original-text coverage before replacing. This snapshot's generated labels retain attribution without
 * exempting any pattern coverage or raw known value, including literal marker lookalikes. */
export function redactPlain(text: string, known: KnownSecretSnapshot, mode: RecordMode = false, elements?: readonly KnownSecretSpan[]): string {
  const spans: { start: number; end: number; labels: string[] }[] = known.recordSpans(text).map(match => ({ start: match.start, end: match.end, labels: [match.label] }));
  for (const { start, end } of elements ?? []) spans.push({ start, end, labels: [] });
  for (const rule of RECORD) for (const { start, end, mask, suffix } of recordMatches(text, rule, mode)) {
    if (mask) spans.push({ start, end: end - suffix, labels: [] });
  }
  return replaceSpans(text, spans, elements);
}
function replaceSpans(text: string, spans: { start: number; end: number; labels: string[] }[], elements?: readonly KnownSecretSpan[]) {
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: typeof spans = [];
  for (const span of spans) {
    const previous = merged.at(-1);
    if (previous && span.start < previous.end) { previous.end = Math.max(previous.end, span.end); previous.labels.push(...span.labels); }
    else merged.push({ ...span, labels: [...span.labels] });
  }
  let cursor = 0, out = '';
  for (const span of merged) {
    const replacement = span.labels.length ? [...new Set(span.labels)].join('') : REDACTION_TABLE.knownLabel.anonymous;
    const raw = text.slice(span.start, span.end);
    const quoted = /^-?\d[\d.eE+-]*$/u.test(raw) && (span.start === 0 || /[:[,\s]/u.test(text[span.start - 1]!))
      && /^(?:[,}\]\s]|$)/u.test(text.slice(span.end))
      && (elements?.length || elements && span.labels.length || /"\s*:\s*$/u.test(text.slice(cursor, span.start)));
    out += text.slice(cursor, span.start) + (quoted ? JSON.stringify(replacement) : replacement);
    cursor = span.end;
  }
  return out + text.slice(cursor);
}
/** Unknown credential-shaped text stays byte-for-byte visible in decision mode; counts contain no values. */
export function redactForDecision(text: string, known: KnownSecretSnapshot = EMPTY_KNOWN_SECRETS): RedactionResult {
  const result = known.apply(text, part => part);
  return Object.freeze({ text: result.text, knownMatches: result.matches, patternMatches: patterns(text) });
}
/** Work uses only opted-in rows. A string narrows that row without changing record, Hub or file checks. */
export const WORK_TEXT_PATTERNS = Object.freeze([...REDACTION_PATTERNS, ...REDACTION_GATE_PATTERNS].filter(row => row.work)
  .map(row => Object.freeze({ id: row.id, source: typeof row.work === 'string' ? row.work : row.source, flags: row.flags.replace('g', ''),
    replacement: 'replacement' in row ? row.replacement : REDACTION_TABLE.knownLabel.anonymous })));
const WORK = WORK_TEXT_PATTERNS.map(row => ({ ...row, test: new RegExp(row.source, row.flags), matches: new RegExp(row.source, row.flags + 'g') }));
/** Mask text a model wrote before it is stored or handed on: known values first (never naming a configuration entry), then the whole record mask,
 * so an assignment hides its complete value, then the longer work rows. A stored note is never masked less than any other record. */
export function redactWorkText(raw: string, known: KnownSecretSnapshot = EMPTY_KNOWN_SECRETS): string {
  const text = redactForRecord(replaceSpans(raw, known.recordSpans(raw).map(({ start, end }) => ({ start, end, labels: [] }))), known);
  const spans: { start: number; end: number; labels: string[] }[] = [];
  for (const rule of WORK) for (const match of text.matchAll(rule.matches)) {
    const start = match.index + (rule.replacement.startsWith('$1') ? match[1]!.length : 0);
    const end = rule.id === 'private-key-block' ? Math.max(privateKeyEnd(text, start, match[0], false), start + match[0].length + match[1]!.length)
      : match.index + match[0].length - (rule.replacement.endsWith('$2') ? match[2]!.length : 0);
    spans.push({ start, end, labels: [] });
  }
  if (text.includes('\\') && /^\s*[[{"]/u.test(text)) {
    try { JSON.parse(text); } catch { return replaceSpans(text, spans); }
    for (const { lexeme, offset } of jsonTokens(text)) if (lexeme.includes('\\') && hasSecret(JSON.parse(lexeme) as string, known, 'work')) {
      spans.push({ start: offset + 1, end: offset + lexeme.length - 1, labels: [] });
    }
  }
  return replaceSpans(text, spans);
}
const GATES = REDACTION_GATE_PATTERNS.map(row => new RegExp(row.source, row.flags.replace('g', '')));
// Only a stable rule id crosses the refusal boundary, never the matching text or configuration name.
export function secretRule(text: string, known: KnownSecretSnapshot = EMPTY_KNOWN_SECRETS, mode?: 'gate' | 'work'): string | null {
  const match = (part: string) => {
    if (known.apply(part, value => value).matches) return 'known-secret';
    if (mode === 'work') {
      const hit = WORK.find(rule => rule.test.test(part));
      return hit ? 'pattern:' + hit.id : null;
    }
    const row = COMPILED.find(entry => entry.test.test(part));
    if (row) return 'pattern:' + row.row.id;
    const gate = mode === 'gate' ? GATES.findIndex(pattern => pattern.test(part)) : -1;
    return gate < 0 ? null : 'pattern:' + REDACTION_GATE_PATTERNS[gate]!.id;
  };
  const direct = match(text);
  if (direct) return direct;
  for (const field of escapedJsonFields(text)) {
    const rule = match(field);
    if (rule) return rule;
  }
  return null;
}
export function hasSecret(text: string, known?: KnownSecretSnapshot, mode?: 'gate' | 'work'): boolean {
  return secretRule(text, known, mode) !== null;
}
// B7 GENERATED REDACTOR END
/** Compatibility worker display: same record producer, then legacy control stripping and length bound. */
export function redactText(value: string, secrets: readonly string[], max: number): string {
  return boundedText(redactForRecord(value, snapshotKnownSecrets(secrets.map(value => ({ name: null, value })))), max);
}
function boundedText(out: string, max: number) {
  // eslint-disable-next-line no-control-regex
  out = out.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ');
  return out.length > max ? out.slice(0, max - 1) + '…' : out;
}
/** Every string leaf of a credential object is a secret value to scrub from worker-reported text. */
export function secretValues(value: unknown, into: string[] = []): string[] {
  if (typeof value === 'string') into.push(value);
  else if (value && typeof value === 'object') for (const entry of Object.values(value)) secretValues(entry, into);
  return into;
}
/** B09-2: bounded claims, never acceptance. Mirrored by the pure domain report schema; no host imports in this mounted file. */
interface ReportLimits { reportBytes: number; summaryChars: number; changedFiles: number; changedFileChars: number; checks: number;
  checkCommandChars: number; checkIdChars: number; openIssues: number; openIssueChars: number; handoffTaskIdChars: number; handoffSummaryChars: number;
  handoffArtifacts: number; handoffArtifactNameChars: number; handoffOpenQuestions: number; handoffOpenQuestionChars: number; sharedNotes: number; sharedNoteChars: number; lessons: number; lessonTitleChars: number; lessonBodyChars: number; lessonFieldChars: number; promptBytes: number }
const reportText = (maxLength: number) => ({ type: 'string', maxLength });
const reportObject = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, required, properties });
/** S4B-2: one lesson claim. Under a strict (OpenAI) schema every property is required, so cause/correction become nullable; the validator is the floor. */
const lessonSchema = (l: ReportLimits, strictSchema: boolean) => {
  const field = { ...reportText(l.lessonFieldChars), minLength: 1 }, nullable = { type: ['string', 'null'], minLength: 1, maxLength: l.lessonFieldChars };
  return reportObject({ kind: { type: 'string', enum: LESSON_KINDS }, title: { ...reportText(l.lessonTitleChars), minLength: 1 }, body: { ...reportText(l.lessonBodyChars), minLength: 1 },
    cause: strictSchema ? nullable : field, correction: strictSchema ? nullable : field }, strictSchema ? ['kind', 'title', 'body', 'cause', 'correction'] : ['kind', 'title', 'body']);
};
export function createFinalReportJsonSchema(l: ReportLimits, strictSchema: boolean, reviewing = false) {
  const texts = (maxItems: number, chars: number) => ({ type: 'array', maxItems, items: reportText(chars) });
  const schema = reportObject({ schemaVersion: { type: 'integer', const: 1 }, summary: reportText(l.summaryChars), changedFiles: texts(l.changedFiles, l.changedFileChars),
    // Owner D5a typed check: an `acceptance` check whose last outcome is not `passed` refuses the task; untyped/exploratory checks stay claims.
    checks: { type: 'array', maxItems: l.checks, items: reportObject({ command: reportText(l.checkCommandChars), outcome: { type: 'string', enum: ['passed', 'failed', 'not-run', 'unknown'] },
      checkId: { ...reportText(l.checkIdChars), minLength: 1 }, role: { type: 'string', enum: CHECK_ROLES } }, ['command', 'outcome']) },
    openIssues: texts(l.openIssues, l.openIssueChars), handoff: reportObject({ toTask: reportText(l.handoffTaskIdChars), summary: reportText(l.handoffSummaryChars),
      artifacts: { type: 'array', maxItems: l.handoffArtifacts, items: reportObject({ name: reportText(l.handoffArtifactNameChars), digest: { type: 'string', pattern: '^[a-f0-9]{64}$' } }) },
      openQuestions: texts(l.handoffOpenQuestions, l.handoffOpenQuestionChars) }, ['summary', 'artifacts', 'openQuestions']), sharedNotes: texts(l.sharedNotes, l.sharedNoteChars),
    exit: reportObject({ schemaVersion: { type: 'integer', const: 1 }, kind: { type: 'string', const: 'needs-input' },
      question: { ...reportText(l.handoffOpenQuestionChars), minLength: 1 } }),
    review: reportObject({ verdict: { type: 'string', enum: ['accept', 'revise', 'cannot-judge'] }, outputDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
      patchDigest: { type: strictSchema ? ['string', 'null'] : 'string', pattern: '^[a-f0-9]{64}$' }, reason: { type: strictSchema ? ['string', 'null'] : 'string', maxLength: l.openIssueChars } },
      strictSchema ? undefined : ['verdict', 'outputDigest']),
    lessons: { type: 'array', maxItems: l.lessons, items: lessonSchema(l, strictSchema) },
  }, ['schemaVersion', 'summary', 'changedFiles', 'checks', 'openIssues']);
  if (!reviewing) delete schema.properties.review;
  if (strictSchema) {
    // OpenAI strict schemas require all properties. Null is transport-only and becomes absence before sealing.
    const handoff = schema.properties.handoff as ReturnType<typeof reportObject>;
    handoff.required = Object.keys(handoff.properties); handoff.properties.toTask = { type: ['string', 'null'], maxLength: l.handoffTaskIdChars };
    schema.properties.handoff = { anyOf: [handoff, { type: 'null' }] }; schema.required = Object.keys(schema.properties);
    if (reviewing) schema.properties.review = { anyOf: [schema.properties.review, { type: 'null' }] };
    schema.properties.exit = { anyOf: [schema.properties.exit, { type: 'null' }] };
    schema.properties.lessons = { anyOf: [schema.properties.lessons, { type: 'null' }] };
    const check = (schema.properties.checks as { items: ReturnType<typeof reportObject> }).items;
    check.required = Object.keys(check.properties); check.properties.checkId = { type: ['string', 'null'], minLength: 1, maxLength: l.checkIdChars };
    check.properties.role = { type: ['string', 'null'], enum: [...CHECK_ROLES, null] };
  }
  return schema;
}
interface HandoffNote { toTask?: string; summary: string; artifacts: { name: string; digest: string }[]; openQuestions: string[] }
const CHECK_ROLES = ['acceptance', 'exploratory'], LESSON_KINDS = ['fact', 'lesson'];
type Lesson = { kind: 'fact'; title: string; body: string } | { kind: 'lesson'; title: string; body: string; cause: string; correction: string }
interface FinalReport { schemaVersion: 1; summary: string; changedFiles: string[]; openIssues: string[];
  checks: { command: string; outcome: 'passed' | 'failed' | 'not-run' | 'unknown'; checkId?: string; role?: 'acceptance' | 'exploratory' }[];
  review?: { verdict: 'accept' | 'revise' | 'cannot-judge'; outputDigest: string; patchDigest?: string; reason?: string };
  handoff?: HandoffNote; sharedNotes?: string[]; lessons?: Lesson[]; exit?: { schemaVersion: 1; kind: 'needs-input'; question: string } }
type FinalReportResult = { status: 'reported'; report: FinalReport; lessons?: 'invalid' } | { status: 'unavailable'; reason: 'invalid' | 'oversized' | 'missing' | 'unsupported' };
export function validateFinalReport(value: unknown, secrets: readonly string[], l: ReportLimits): FinalReportResult {
  if (Buffer.byteLength(JSON.stringify(value) ?? '') > l.reportBytes) return { status: 'unavailable', reason: 'oversized' };
  const object = (v: unknown, keys: string[], optional: string[] = []): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
    && Object.keys(v).every(k => keys.includes(k) || optional.includes(k)) && keys.every(k => Object.hasOwn(v, k));
  const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
  const texts = (v: unknown, count: number, max: number): v is string[] => Array.isArray(v) && v.length <= count && v.every(x => text(x, max));
  const handoff = (v: unknown) => object(v, ['summary', 'artifacts', 'openQuestions'], ['toTask'])
    && (!Object.hasOwn(v, 'toTask') || (text(v.toTask, l.handoffTaskIdChars) && v.toTask.length > 0)) && text(v.summary, l.handoffSummaryChars)
    && texts(v.openQuestions, l.handoffOpenQuestions, l.handoffOpenQuestionChars) && Array.isArray(v.artifacts) && v.artifacts.length <= l.handoffArtifacts
    && v.artifacts.every(a => object(a, ['name', 'digest']) && text(a.name, l.handoffArtifactNameChars) && a.name.length > 0 && typeof a.digest === 'string' && /^[a-f0-9]{64}$/.test(a.digest));
  // S4B-2: a lesson needs a non-empty title and body; a `lesson` also its cause and correction, a `fact` carries neither (never coerced).
  const lessonText = (v: unknown, max: number): v is string => text(v, max) && v.trim().length > 0;
  const lessonOk = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v) && (v as Record<string, unknown>).kind === 'lesson'
    ? object(v, ['kind', 'title', 'body', 'cause', 'correction']) && lessonText(v.title, l.lessonTitleChars) && lessonText(v.body, l.lessonBodyChars)
      && lessonText(v.cause, l.lessonFieldChars) && lessonText(v.correction, l.lessonFieldChars)
    : object(v, ['kind', 'title', 'body']) && v.kind === 'fact' && lessonText(v.title, l.lessonTitleChars) && lessonText(v.body, l.lessonBodyChars);
  const lessonsOk = (v: unknown) => Array.isArray(v) && v.length <= l.lessons && v.every(lessonOk);
  const needsInput = (v: unknown) => object(v, ['schemaVersion', 'kind', 'question']) && v.schemaVersion === 1 && v.kind === 'needs-input'
    && text(v.question, l.handoffOpenQuestionChars) && v.question.trim().length > 0;
  const digest = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
  const review = (v: unknown) => object(v, ['verdict', 'outputDigest'], ['patchDigest', 'reason']) && typeof v.verdict === 'string'
    && ['accept', 'revise', 'cannot-judge'].includes(v.verdict) && digest(v.outputDigest) && (!Object.hasOwn(v, 'patchDigest') || digest(v.patchDigest))
    && (!Object.hasOwn(v, 'reason') || text(v.reason, l.openIssueChars));
  if (!object(value, ['schemaVersion', 'summary', 'changedFiles', 'checks', 'openIssues'], ['handoff', 'sharedNotes', 'exit', 'lessons', 'review'])
    || (Object.hasOwn(value, 'review') && !review(value.review)) || value.schemaVersion !== 1
    || !text(value.summary, l.summaryChars) || !texts(value.changedFiles, l.changedFiles, l.changedFileChars) || !texts(value.openIssues, l.openIssues, l.openIssueChars)
    || (Object.hasOwn(value, 'handoff') && !handoff(value.handoff)) || (Object.hasOwn(value, 'sharedNotes') && !texts(value.sharedNotes, l.sharedNotes, l.sharedNoteChars))
    || (Object.hasOwn(value, 'exit') && !needsInput(value.exit))
    || !Array.isArray(value.checks) || value.checks.length > l.checks || !value.checks.every(c => object(c, ['command', 'outcome'], ['checkId', 'role'])
      && (!Object.hasOwn(c, 'checkId') || (text(c.checkId, l.checkIdChars) && c.checkId.length > 0)) && (!Object.hasOwn(c, 'role') || CHECK_ROLES.includes(c.role as string))
      && text(c.command, l.checkCommandChars) && typeof c.outcome === 'string' && ['passed', 'failed', 'not-run', 'unknown'].includes(c.outcome))) return { status: 'unavailable', reason: 'invalid' };
  // S4B-2: a malformed optional `lessons` claim is dropped and marked; it never rejects the report (the claim is not work).
  const lessonsBad = Object.hasOwn(value, 'lessons') && !lessonsOk(value.lessons);
  const input = (lessonsBad ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'lessons')) : value) as unknown as FinalReport, red = (text: string, max: number) => redactText(text, secrets, max);
  const known = snapshotKnownSecrets(secrets.map(value => ({ name: null, value })));
  const work = (text: string, max: number) => boundedText(redactWorkText(text, known), max);
  const report: FinalReport = { schemaVersion: 1, summary: red(input.summary, l.summaryChars), changedFiles: input.changedFiles.map(x => red(x, l.changedFileChars)),
    checks: input.checks.map(x => ({ command: red(x.command, l.checkCommandChars), outcome: x.outcome,
      ...(x.checkId === undefined ? {} : { checkId: red(x.checkId, l.checkIdChars) }), ...(x.role === undefined ? {} : { role: x.role }) })), openIssues: input.openIssues.map(x => red(x, l.openIssueChars)),
    ...(input.handoff ? { handoff: { ...(input.handoff.toTask === undefined ? {} : { toTask: red(input.handoff.toTask, l.handoffTaskIdChars) }),
      summary: work(input.handoff.summary, l.handoffSummaryChars), artifacts: input.handoff.artifacts.map(a => ({ name: red(a.name, l.handoffArtifactNameChars), digest: red(a.digest, a.digest.length) })),
      openQuestions: input.handoff.openQuestions.map(x => work(x, l.handoffOpenQuestionChars)) } } : {}),
    ...(input.review ? { review: { ...input.review, ...(input.review.reason === undefined ? {} : { reason: work(input.review.reason, l.openIssueChars) }) } } : {}),
    ...(input.sharedNotes ? { sharedNotes: input.sharedNotes.map(x => work(x, l.sharedNoteChars)) } : {}),
    ...(input.lessons ? { lessons: input.lessons.map(x => ({ kind: x.kind, title: red(x.title, l.lessonTitleChars), body: red(x.body, l.lessonBodyChars),
      ...(x.kind === 'lesson' ? { cause: red(x.cause, l.lessonFieldChars), correction: red(x.correction, l.lessonFieldChars) } : {}) } as Lesson)) } : {}),
    ...(input.exit ? { exit: { schemaVersion: 1, kind: 'needs-input', question: work(input.exit.question.trim(), l.handoffOpenQuestionChars) } } : {}) };
  if (report.handoff && !handoff(report.handoff)) return { status: 'unavailable', reason: 'invalid' };
  return Buffer.byteLength(JSON.stringify(report)) > l.reportBytes ? { status: 'unavailable', reason: 'oversized' } : { status: 'reported', report, ...(lessonsBad ? { lessons: 'invalid' as const } : {}) };
}
/** Strict-schema transport nulls (OpenAI strict schemas require every property) become absence before validation. */
export function dropTransportNulls(value: unknown): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const report = value as Record<string, unknown>;
  if (report.review === null) delete report.review;
  else if (report.review && typeof report.review === 'object') for (const key of ['patchDigest', 'reason']) {
    const review = report.review as Record<string, unknown>;
    if (review[key] === null) delete review[key];
  }
  if (report.exit === null) delete report.exit;
  if (Array.isArray(report.checks)) for (const check of report.checks as Record<string, unknown>[]) if (check && typeof check === 'object') for (const key of ['checkId', 'role']) if (check[key] === null) delete check[key];
  if (report.lessons === null) delete report.lessons;
  else if (Array.isArray(report.lessons)) for (const lesson of report.lessons as Record<string, unknown>[]) if (lesson && typeof lesson === 'object') for (const key of ['cause', 'correction']) if (lesson[key] === null) delete lesson[key];
  if (report.handoff === null) delete report.handoff;
  else if (report.handoff && typeof report.handoff === 'object' && !Array.isArray(report.handoff) && (report.handoff as Record<string, unknown>).toTask === null) delete (report.handoff as Record<string, unknown>).toTask;
}
/**
 * `final-text-json` channel: the report is the whole final answer text of a successful terminal `result` record. One fenced block that
 * is the entire text (```json … ```) is unwrapped, because models often fence JSON despite the instruction; JSON is never searched for
 * inside prose (no guessing which object is the report). A failed or empty result carries no report (`missing`); other text is `invalid`.
 */
/** Reject ambiguous keys before JSON.parse can silently replace a review verdict. */
export function parseFinalReportText(text: string): unknown {
  const value: unknown = JSON.parse(text);
  if (value && typeof value === 'object' && 'review' in value) {
    const count = (line: string) => {
      let quoted = false, n = 0;
      for (let i = 0; i < line.length; i++) {
        if (line[i] === '\\') i++;
        else if (line[i] === '"') quoted = !quoted;
        else if (!quoted && line[i] === ':') n++;
      }
      return n;
    };
    if (count(text) !== count(JSON.stringify(value))) return null;
  }
  return value;
}
function finalTextReport(data: Record<string, unknown>, secrets: readonly string[], limits: ReportLimits): FinalReportResult {
  if (data.subtype !== 'success' || data.is_error === true || typeof data.result !== 'string' || !data.result.trim()) return { status: 'unavailable', reason: 'missing' };
  const text = data.result.trim(), fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```$/.exec(text);
  let value: unknown;
  try { value = parseFinalReportText(fenced ? fenced[1]! : text); } catch { return { status: 'unavailable', reason: 'invalid' }; }
  dropTransportNulls(value);
  return validateFinalReport(value, secrets, limits);
}
/**
 * The report channel (registry capability) decides how the report is read; flag channels keep their native stream readers.
 * `final-text-json` terminal rule (REVISE 2730 R2): exactly one terminal `result` record, and it is the last record of the stream. No record of
 * any type is permitted after it (every real capture in tests/fixtures/native-cursor ends with its single `result`); blank lines are not records.
 * A second `result` (duplicate or contradictory, either order) or any later record makes the report `invalid`, sticky to EOF: an earlier
 * failure is never erased and an earlier report is never kept across later activity.
 */
export function finalReportCollector(provider: string, secrets: readonly string[], limits: ReportLimits, channel?: string) {
  let result: FinalReportResult = { status: 'unavailable', reason: 'missing' };
  const finalText = channel === 'final-text-json'; let terminal = false;
  return {
    observe(line: string) {
      if (finalText && terminal) { if (line.trim()) result = { status: 'unavailable', reason: 'invalid' }; return; }
      let data; try { data = JSON.parse(line) as Record<string, unknown>; } catch { return; }
      if (!data || typeof data !== 'object') return;
      if (finalText) { if (data.type === 'result') { terminal = true; result = finalTextReport(data, secrets, limits); } return; }
      if (provider === 'claude' && data.type === 'result') result = data.structured_output === undefined
        ? { status: 'unavailable', reason: 'missing' } : validateFinalReport(data.structured_output, secrets, limits);
      if (provider === 'codex' && data.type === 'item.completed') {
        const item = data.item as Record<string, unknown> | undefined;
        if (item?.type !== 'agent_message') return;
        try {
          const value = parseFinalReportText(String(item.text));
          dropTransportNulls(value);
          result = validateFinalReport(value, secrets, limits);
        }
        catch { result = { status: 'unavailable', reason: 'invalid' }; }
      }
    },
    oversized() { result = { status: 'unavailable', reason: finalText && terminal ? 'invalid' : 'oversized' }; },
    finish: () => result,
  };
}
export function nativeCodingExitLine(result: { code: number | null; signal: string | null }, outputBytes: number, failure: string | null) {
  return JSON.stringify({ schemaVersion: 1, kind: 'native-coding-exit', ...result, outputBytes, failure }) + '\n';
}
const CLAUDE_TOOLS: Readonly<Record<string, string>> = { Read: 'read', NotebookRead: 'read', Edit: 'edit', MultiEdit: 'edit', NotebookEdit: 'edit',
  Write: 'write', Bash: 'shell', BashOutput: 'shell', KillShell: 'shell', KillBash: 'shell', Grep: 'search', Glob: 'search', LS: 'search',
  WebFetch: 'network', WebSearch: 'network', Task: 'agent', Agent: 'agent' };
const IGNORED_SYSTEM = new Set(['thinking_tokens', 'hook_started', 'hook_response', 'hook_progress', 'compact_boundary', 'informational', 'status']);
// B2 GENERATED QUOTA BEGIN
// Canonical: capabilities/native-agent-execution/internal/quota-rule.ts; scripts/sync-worker-quota.mjs --check
export type ClaudeQuotaPolicy = Readonly<{ claudeRejectedStatuses: readonly string[]; claudeAllowedStatuses: readonly string[] }>;
export type ClaudeRateLimit = Readonly<{ kind: 'allowed' | 'overage' | 'quota' | 'credits-required' | 'unknown'; status: string; window: string; resetsAtMs: number | null }>;
/** Only bounded identifier values leave the CLI boundary; controls, whitespace and terminal escapes cannot reach records or rendering. */
const identifier = (value: unknown, max: number) => typeof value === 'string' && value.length ? value.slice(0, max).replace(/[^A-Za-z0-9_.:-]/gu, '_') : '?';
const TIMESTAMP_SCALE = 1000; // CLI Unix seconds become the receipt's milliseconds.
/** Shared classification; callers keep their own unknown-status and notice policies. */
export function classifyClaudeRateLimit(info: Readonly<Record<string, unknown>>, policy: ClaudeQuotaPolicy, creditsErrors: readonly string[], paidExtraUsage: 'continue' | 'stop-at-limit'): ClaudeRateLimit {
  const status = typeof info.status === 'string' ? info.status : null, seconds = info.resetsAt;
  const resetsAtMs = typeof seconds === 'number' && seconds >= 0 && Number.isSafeInteger(Math.round(seconds * TIMESTAMP_SCALE))
    && Number.isFinite(new Date(Math.round(seconds * TIMESTAMP_SCALE)).getTime()) ? Math.round(seconds * TIMESTAMP_SCALE) : null;
  const rejected = status !== null && policy.claudeRejectedStatuses.includes(status);
  const allowed = status !== null && policy.claudeAllowedStatuses.includes(status);
  const overage = info.isUsingOverage === true || info.overageInUse === true
    || rejected && typeof info.overageStatus === 'string' && policy.claudeAllowedStatuses.includes(info.overageStatus);
  const kind = typeof info.errorCode === 'string' && creditsErrors.includes(info.errorCode) ? 'credits-required'
    : !rejected && !allowed ? 'unknown'
      : overage ? paidExtraUsage === 'stop-at-limit' ? 'quota' : 'overage'
        : rejected ? 'quota'
          : 'allowed';
  return { kind, status: identifier(status, 16), window: identifier(info.rateLimitType, 24), resetsAtMs };
}
/** The CLI's own notice in place of an answer (signed out, limit, provider error): its stream marks it with this name, never a model's id. */
export const isClaudeNotice = (model: unknown) => model === '<synthetic>';
// B2 GENERATED QUOTA END
const NATIVE_TIMESTAMP_SCALE = 1000; // Native protocol reset timestamps are Unix seconds; contract uses milliseconds.
export interface QuotaPolicy { readonly claudeRejectedStatuses: readonly string[]; readonly claudeAllowedStatuses: readonly string[]; readonly codexPatterns: readonly string[] }
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). `bridgeTools` (F2-7): the class of each Deckent tool the worker reaches through the tool bridge, keyed by its Claude wire name
 * (`mcp__<server>__<tool>`); without it every MCP tool reads as `network` (a fetch with no target). */
export interface NormalizerState { modelFallback?: true; cliNotice?: true; readonly quotaPolicy?: QuotaPolicy; sequence: number; readonly startMs: number; cwd: string; readonly usageIds: Set<string>; readonly unmapped: Map<string, number>; readonly secrets: readonly string[];
  projectError?: (value: string) => string; readonly bridgeTools?: ReadonlyMap<string, string> }
export function createNormalizerState(secrets: readonly string[], startMs = Date.now(), quotaPolicy?: QuotaPolicy, bridgeTools?: ReadonlyMap<string, string>): NormalizerState {
  return { ...(quotaPolicy ? { quotaPolicy } : {}), ...(bridgeTools ? { bridgeTools } : {}), sequence: 0, startMs, cwd: '/workspace', usageIds: new Set(), unmapped: new Map(), secrets };
}
/** Unmapped native type names are worker text too: redacted and bounded before they become counts (Astra 2066 R1). */
function countUnmapped(state: NormalizerState, raw: string, count = 1): void {
  const key = redactText(raw, state.secrets, 64) || 'empty';
  state.unmapped.set(key, (state.unmapped.get(key) ?? 0) + count);
}
const num = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
function relative(path: unknown, cwd: string): string | null {
  if (typeof path !== 'string' || !path) return null;
  const root = cwd.endsWith('/') ? cwd : cwd + '/';
  if (path.startsWith(root)) return path.slice(root.length).slice(0, 256);
  if (!path.startsWith('/')) return path.slice(0, 256);
  return '(outside-workspace)/' + (path.split('/').pop() ?? '').slice(0, 200);
}
type Json = Record<string, unknown>;
const record = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const text = (value: unknown) => typeof value === 'string' ? value : null;
/** One Claude Code stream-json line as typed fields: the one parser of this wire, shared by the worker normalizer and the headless model port
 * (S3-1). Pure and total: fields keep their wire values (callers bound, redact and convert); a missing or mistyped field is null. */
export type ClaudeStreamLine = { readonly kind: 'invalid'; readonly reason: 'non-json' | 'non-object' | 'blank' }
  | { readonly kind: 'init'; readonly data: Json; readonly cwd: string | null; readonly model: string | null; readonly cliVersion: string | null;
    readonly apiKeySource: string | null; readonly permissionMode: string | null; readonly tools: unknown; readonly mcpServers: unknown; readonly skills: unknown;
    readonly plugins: unknown; readonly pluginErrors: unknown }
  | { readonly kind: 'system'; readonly data: Json; readonly subtype: string; readonly modelFallback?: true }
  | { readonly kind: 'assistant'; readonly data: Json; readonly message: Json; readonly blocks: readonly Json[] }
  | { readonly kind: 'user'; readonly data: Json; readonly message: Json; readonly blocks: readonly Json[] }
  | { readonly kind: 'rate-limit'; readonly data: Json; readonly info: Json; readonly status: string | null; readonly resetsAt: unknown; readonly window: string | null;
    readonly errorCode: string | null; readonly windows: readonly (readonly [string, Json])[] }
  | { readonly kind: 'result'; readonly data: Json; readonly subtype: string; readonly isError: boolean; readonly usage: Json; readonly modelUsage: Readonly<Record<string, Json>> | null;
    readonly stopReason: string | null; readonly result: string | null; readonly apiErrorStatus: number | null; readonly errors: readonly string[] }
  | { readonly kind: 'other'; readonly data: Json; readonly type: string };
export function parseClaudeStreamLine(line: string): ClaudeStreamLine {
  let parsed: unknown;
  try { parsed = JSON.parse(line); } catch { return { kind: 'invalid', reason: line.trim() ? 'non-json' : 'blank' }; }
  const data = record(parsed);
  if (!data) return { kind: 'invalid', reason: 'non-object' };
  const type = typeof data.type === 'string' ? data.type : 'untyped', subtype = typeof data.subtype === 'string' ? data.subtype : '';
  if (type === 'system' && subtype === 'init') return { kind: 'init', data, cwd: text(data.cwd), model: text(data.model), cliVersion: text(data.claude_code_version),
    apiKeySource: text(data.apiKeySource), permissionMode: text(data.permissionMode), tools: data.tools, mcpServers: data.mcp_servers, skills: data.skills,
    plugins: data.plugins, pluginErrors: data.plugin_errors };
  if (type === 'system') return { kind: 'system', data, subtype,
    ...(/^(?:model_fallback|model_refusal_fallback|model_consent_fallback)$/u.test(subtype) ? { modelFallback: true as const } : {}) };
  if (type === 'assistant' || type === 'user') {
    const message = record(data.message) ?? {}, blocks = Array.isArray(message.content) ? message.content.map(block => record(block) ?? {}) : [];
    return type === 'assistant' ? { kind: type, data, message, blocks } : { kind: type, data, message, blocks };
  }
  if (type === 'rate_limit_event') {
    const info = record(data.rate_limit_info) ?? {};
    return { kind: 'rate-limit', data, info, status: text(info.status), resetsAt: info.resetsAt, window: text(info.rateLimitType), errorCode: text(info.errorCode),
      windows: Object.entries(record(info.unifiedWindows) ?? {}).map(([key, value]) => [key, record(value) ?? {}] as const) };
  }
  if (type === 'result') {
    const usage = record(data.modelUsage);
    return { kind: 'result', data, subtype, isError: data.is_error === true, usage: record(data.usage) ?? {},
      modelUsage: usage ? Object.fromEntries(Object.entries(usage).map(([key, value]) => [key, record(value) ?? {}])) : null,
      stopReason: text(data.stop_reason), result: text(data.result), apiErrorStatus: typeof data.api_error_status === 'number' ? data.api_error_status : null,
      errors: Array.isArray(data.errors) ? data.errors.filter((entry): entry is string => typeof entry === 'string') : [] };
  }
  return { kind: 'other', data, type };
}
/** Maps one line of Claude Code stream-json onto zero or more contract events. Thinking text and tool output content are never kept. */
export function normalizeClaudeLine(line: string, state: NormalizerState, now = Date.now(), onQuotaExhausted?: () => void): BridgeEvent[] {
  const events: BridgeEvent[] = [];
  const emit = (kind: string, body: Record<string, unknown>) => events.push({ schemaVersion: eventVersion(kind, body), sequence: ++state.sequence, atMs: Math.max(0, now - state.startMs), kind, ...body });
  const miss = (type: string) => countUnmapped(state, type);
  const red = (value: unknown, max: number) => redactText(typeof value === 'string' ? value : '', state.secrets, max);
  const parsed = parseClaudeStreamLine(line), data = parsed.kind === 'invalid' ? {} : parsed.data;
  if (parsed.kind === 'invalid') { if (parsed.reason !== 'blank') miss(parsed.reason); return events; }
  if (parsed.kind === 'init') {
    if (parsed.cwd !== null) state.cwd = parsed.cwd;
    emit('session.started', { provider: 'claude', model: parsed.model?.slice(0, 128) ?? null, cliVersion: parsed.cliVersion?.slice(0, 64) ?? null });
  } else if (parsed.kind === 'system' && parsed.modelFallback) state.modelFallback = true;
  else if (parsed.kind === 'system') { if (!IGNORED_SYSTEM.has(parsed.subtype)) miss(`system:${parsed.subtype}`); }
  else if (parsed.kind === 'assistant' && isClaudeNotice(parsed.message.model)) {
    state.cliNotice = true;
    emit('cli.error', { reason: red(parsed.blocks.map(block => text(block.text) ?? '').join(' '), 200).replace(/[\p{Cc}]+/gu, ' ').trim() || 'unknown' });
  } else if (parsed.kind === 'assistant') {
    const message = parsed.message;
    const id = typeof message.id === 'string' ? message.id : null, usage = (message.usage ?? null) as Record<string, unknown> | null;
    // All messages of one API response share its id; count their usage once.
    if (id && usage && !state.usageIds.has(id)) {
      state.usageIds.add(id);
      emit('usage', { tokens: { input: num(usage.input_tokens), output: num(usage.output_tokens), cacheRead: num(usage.cache_read_input_tokens),
        cacheWrite: num(usage.cache_creation_input_tokens), thinking: null } });
    }
    for (const block of parsed.blocks) {
      if (block.type === 'text') emit('message', { role: 'assistant', textBytes: Buffer.byteLength(String(block.text ?? '')), thinking: false, excerpt: red(block.text, 240) });
      else if (block.type === 'thinking' || block.type === 'redacted_thinking') emit('message', { role: 'assistant', textBytes: Buffer.byteLength(String(block.thinking ?? '')), thinking: true, excerpt: '' });
      else if (block.type === 'tool_use') {
        const name = typeof block.name === 'string' ? red(block.name, 64) || 'unknown' : 'unknown', input = (block.input ?? {}) as Record<string, unknown>;
        const toolClass = CLAUDE_TOOLS[name] ?? state.bridgeTools?.get(name) ?? (name.startsWith('mcp__') ? 'network' : 'other');
        const path = relative(input.file_path ?? input.notebook_path ?? input.path, state.cwd);
        const target = path === null ? null : red(path, 256) || null;
        const detail = toolClass === 'shell' ? red(input.description ?? input.command, 240) : toolClass === 'search' ? red(input.pattern, 240)
          : toolClass === 'network' ? red(typeof input.url === 'string' ? (() => { try { return new URL(input.url).host; } catch { return ''; } })() : input.query, 240)
          : toolClass === 'agent' ? red(input.description, 240) : null;
        emit('tool.call', { toolId: red(block.id, 96), name, toolClass, target, detail: detail || null });
      } else miss(`assistant:${String(block.type ?? 'unknown')}`);
    }
  } else if (parsed.kind === 'user') {
    for (const block of parsed.blocks) {
      if (block.type !== 'tool_result') continue;
      const reason = block.is_error === true ? failureReason(block.content, red) : null;
      emit('tool.result', { toolId: String(block.tool_use_id ?? '').slice(0, 96), status: block.is_error === true ? 'error' : 'ok',
        bytes: Buffer.byteLength(typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? '')), ...(reason ? { reason } : {}) });
    }
  } else if (parsed.kind === 'rate-limit') {
    const info = parsed.info, limit = state.quotaPolicy ? classifyClaudeRateLimit(info, state.quotaPolicy, [], 'stop-at-limit') : null;
    // Workers have no live person-notice sink in beta.2: never continue on paid usage.
    if (limit?.kind === 'quota') {
      emit('quota-exhausted', { source: 'claude-rate-limit', resetsAtMs: limit.resetsAtMs, window: red(limit.window, 32) });
      onQuotaExhausted?.();
    }
    for (const [window, value] of parsed.windows) {
      const utilization = typeof value.utilization === 'number' ? Math.min(1, Math.max(0, value.utilization)) : null;
      if (utilization !== null) emit('quota', { window: window.slice(0, 32), utilization, resetsAtMs: typeof value.resetsAt === 'number' ? Math.round(value.resetsAt * NATIVE_TIMESTAMP_SCALE) : null,
        status: String(info.status ?? 'unknown').slice(0, 32) });
    }
  } else if (parsed.kind === 'result') {
    const subtype = parsed.subtype, limit = { error_max_turns: 'max-turns', error_max_budget_usd: 'budget', error_max_structured_output_retries: 'structured-output' }[subtype];
    if (limit) emit('limit', { limit, detail: subtype });
    const usage = parsed.usage, details = record(usage.output_tokens_details) ?? {};
    const usage_ = parsed.modelUsage, models = Object.values(usage_ ?? {});
    emit('session.ended', { outcome: subtype === 'success' && !parsed.isError && !state.modelFallback && !state.cliNotice ? 'success' : limit ? 'limit' : 'error', turns: num(data.num_turns),
      durationMs: num(data.duration_ms), apiDurationMs: typeof data.duration_api_ms === 'number' ? num(data.duration_api_ms) : null,
      costUsd: typeof data.total_cost_usd === 'number' && Number.isFinite(data.total_cost_usd) && data.total_cost_usd >= 0 ? data.total_cost_usd : null,
      costBasis: typeof models[0]?.costBasis === 'string' ? String(models[0].costBasis).slice(0, 32) : null,
      tokens: { input: num(usage.input_tokens), output: num(usage.output_tokens), cacheRead: num(usage.cache_read_input_tokens), cacheWrite: num(usage.cache_creation_input_tokens),
        thinking: typeof details.thinking_tokens === 'number' ? num(details.thinking_tokens) : null },
      permissionDenials: Array.isArray(data.permission_denials) ? data.permission_denials.length : 0,
      // Every model the session used (exact ids as keys), so the host can compare them with the admitted model (WORKER-CURRENCY-1).
      // A switch invalidates the final usage as evidence for the pin, even if the CLI reports the original id.
      ...(usage_ && !state.modelFallback ? { models: Object.keys(usage_).sort().slice(0, 16).map(key => key.slice(0, 128)) } : {}) });
  } else miss(parsed.type);
  return events;
}
const CODEX_KNOWN = new Set(['thread.started', 'turn.started', 'item.updated']);
const CODEX_CHANGE_KINDS: Readonly<Record<string, 'write' | 'edit'>> = { add: 'write', update: 'edit', delete: 'edit' };
/** Changes attributed per file_change item; the rest are counted as unmapped, never silently dropped (Astra 2066 R3). */
const CODEX_MAX_CHANGES = 512;
/** Codex state beyond the shared normalizer state: seen tool items (by native id) and running token totals for the summary. */
// Codex error items need not identify the call they describe. Keep a bounded turn-local set and
// suppress free text on overflow rather than forgetting values that may be echoed later.
function errorArguments() {
  const values = new Set<string>();
  let remaining = 16_384;
  return {
    add(input: unknown) {
      if (remaining < 0) return;
      try {
        for (const value of secretValues(input)) {
          if (value.length < 6 || values.has(value)) continue;
          remaining -= value.length;
          if (remaining < 0) break;
          values.add(value);
        }
      } catch { remaining = -1; }
    },
    mask(text: string) {
      return remaining < 0 ? '[REDACTED]' : redactForRecord(text, snapshotKnownSecrets([...values].map(value => ({ name: null, value }))));
    },
  };
}
interface CodexNormalizerState { readonly arguments: ReturnType<typeof errorArguments>; readonly calls: Set<string>; turns: number; measured: boolean; readonly tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; thinking: number | null };
  /** The first `thread.started.thread_id`, untrusted: the client-model reader validates it before it names a file. */
  threadId: string | null;
  /** Set by the host for the one line its turn refused: only then is a top-level error the failure, never a tolerated reconnect notice. */
  refused?: boolean }
export function createCodexState(): CodexNormalizerState { return { arguments: errorArguments(), calls: new Set(), turns: 0, measured: false, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: null }, threadId: null }; }
/**
 * Maps one line of `codex exec --json` onto contract events (B09-3). Shapes follow the pinned Codex 0.155.1 SDK item types
 * (openai/codex rust-v0.155.1 sdk/typescript/src/items.ts): command_execution, file_change, mcp_tool_call, web_search,
 * agent_message, reasoning, todo_list, error. Agent text is a redacted excerpt; reasoning and command output are never kept.
 * Unknown or malformed values are counted as unmapped and never become success; this function never throws (observation must
 * not change execution). `codex exec` runs one turn, so turn.completed/turn.failed end the session.
 */
export function normalizeCodexLine(line: string, state: NormalizerState, codex: CodexNormalizerState, now = Date.now()): BridgeEvent[] {
  const events: BridgeEvent[] = [];
  try { mapCodexLine(line, state, codex, now, events); }
  catch { countUnmapped(state, 'codex-invalid'); }
  return events;
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). One `codex exec --json` line as typed fields: the one parser of this wire, shared by the worker normalizer and the headless model port (Codex
 * headless 2026-10-31). Pure and total: `item` is the line's item object (item.* lines), `errorText` the failure text of turn.failed, error and an
 * error item; a missing or mistyped field is null. */
export type CodexExecLine = { readonly kind: 'invalid'; readonly reason: 'non-json' | 'non-object' | 'blank' }
  | { readonly kind: 'event'; readonly data: Json; readonly type: string; readonly item: Json | null; readonly errorText: string | null };
export function parseCodexExecLine(line: string): CodexExecLine {
  let parsed: unknown;
  try { parsed = JSON.parse(line); } catch { return { kind: 'invalid', reason: line.trim() ? 'non-json' : 'blank' }; }
  const data = record(parsed);
  if (!data) return { kind: 'invalid', reason: 'non-object' };
  const type = typeof data.type === 'string' ? data.type : 'untyped', item = type.startsWith('item.') ? record(data.item) : null;
  const errorText = type === 'turn.failed' ? record(data.error)?.message : type === 'error' ? data.message : type === 'item.completed' && item?.type === 'error' ? item.message : null;
  return { kind: 'event', data, type, item, errorText: typeof errorText === 'string' ? errorText : null };
}
/** B5 item 2: deckent's own bridged refusal line (`[deckent] <tool>: error=…`) from a failed call's text (a string, or MCP `content` text
 * parts), redacted and bounded; null otherwise. Raw tool output never leaves the container, so any other text keeps no reason. */
function failureReason(value: unknown, red: (value: unknown, max: number) => string, bridgeTool?: string): string | null {
  const parts = typeof value === 'string' ? [value] : Array.isArray(value) ? value : Array.isArray(record(value)?.content) ? record(value)!.content as unknown[] : [];
  let text = parts.map(part => typeof part === 'string' ? part : record(part)?.type === 'text' && typeof record(part)?.text === 'string' ? String(record(part)!.text) : '').find(Boolean);
  // Codex returns the bridge's serialized NativeAgentToolResult as MCP text. Never retain the envelope or arbitrary output.
  if (bridgeTool && text?.trimStart().startsWith('{')) {
    let envelope;
    try { envelope = record(JSON.parse(text)); } catch { return null; }
    const outcome = record(envelope?.outcome);
    if (envelope?.schemaVersion !== 1 || typeof envelope.deckentCallId !== 'string' || typeof envelope.turnId !== 'string'
      || !Number.isSafeInteger(envelope.generation) || outcome?.status !== 'error' || typeof outcome.text !== 'string'
      || !outcome.text.startsWith(`[deckent] ${bridgeTool}: error=`)) return null;
    text = outcome.text;
  }
  const line = text?.split('\n').map(row => row.trim()).find(Boolean);
  return line && /^\[deckent\] [a-z][a-z0-9_]{0,63}: error=/u.test(line) ? red(line.replace(/[\p{Cc}]+/gu, ' '), 200) || null : null;
}
function mapCodexLine(line: string, state: NormalizerState, codex: CodexNormalizerState, now: number, events: BridgeEvent[]): void {
  const emit = (kind: string, body: Record<string, unknown>) => events.push({ schemaVersion: eventVersion(kind, body), sequence: ++state.sequence, atMs: Math.max(0, now - state.startMs), kind, ...body });
  const miss = (type: string, count = 1) => countUnmapped(state, type, count);
  const red = (value: unknown, max: number) => redactText(typeof value === 'string' ? value : '', state.secrets, max);
  const parsed = parseCodexExecLine(line);
  if (parsed.kind === 'invalid') { if (parsed.reason !== 'blank') miss(parsed.reason); return; }
  const { data, type, errorText } = parsed;
  if (type === 'thread.started' && codex.threadId === null && typeof data.thread_id === 'string') codex.threadId = data.thread_id;
  if (errorText !== null && state.quotaPolicy?.codexPatterns.some(pattern => new RegExp(pattern, 'i').test(errorText))) {
    emit('quota-exhausted', { source: 'codex-text', resetsAtMs: null });
  }
  const cliError = () => {
    const masked = errorText && codex.arguments.mask(errorText);
    const reason = red(masked && state.projectError ? state.projectError(masked) : masked, 200).replace(/[\p{Cc}]+/gu, ' ').trim();
    if (reason) emit('cli.error', { reason });
    return reason !== '';
  };
  /** Stable, bounded, schema-valid tool id: a plain short native id as is, otherwise a digest (never the redacted text). */
  const toolId = (raw: string, suffix = '') => {
    const base = raw.length > 0 && raw.length <= 64 && /^[A-Za-z0-9_.:-]+$/.test(raw) && red(raw, 96) === raw ? raw : `h${createHash('sha256').update(raw).digest('hex').slice(0, 40)}`;
    return `${base}${suffix}`;
  };
  const call = (key: string, id: string, name: string, toolClass: string, target: string | null, detail: string | null) => {
    if (codex.calls.has(key)) return;
    codex.calls.add(key); emit('tool.call', { toolId: id, name, toolClass, target, detail: detail || null });
  };
  if (type === 'item.started' || type === 'item.completed') {
    const item = parsed.item;
    if (!item || typeof item.id !== 'string' || typeof item.type !== 'string') { miss('item-invalid'); return; }
    const rawId = item.id, id = toolId(rawId), done = type === 'item.completed', status = item.status;
    if (item.type === 'agent_message') { if (done) emit('message', { role: 'assistant', textBytes: Buffer.byteLength(typeof item.text === 'string' ? item.text : ''), thinking: false, excerpt: red(item.text, 240) }); }
    else if (item.type === 'reasoning') { if (done) emit('message', { role: 'assistant', textBytes: Buffer.byteLength(typeof item.text === 'string' ? item.text : ''), thinking: true, excerpt: '' }); }
    else if (item.type === 'command_execution') {
      call(rawId, id, 'shell', 'shell', null, red(item.command, 240));
      if (!done) return;
      if (status === 'completed' || status === 'failed') emit('tool.result', { toolId: id, status: status === 'completed' && item.exit_code === 0 ? 'ok' : 'error',
        bytes: Buffer.byteLength(typeof item.aggregated_output === 'string' ? item.aggregated_output : '') });
      else miss('command_execution.status');
    } else if (item.type === 'file_change') {
      // One apply_patch may touch several files: one call per path so every touched file is attributed, up to the cap.
      const changes = Array.isArray(item.changes) ? item.changes : [];
      changes.slice(0, CODEX_MAX_CHANGES).forEach((entry, index) => {
        const change = record(entry);
        if (!change || typeof change.path !== 'string') { miss('file_change.change-invalid'); return; }
        // Own keys only: '__proto__', 'constructor' and other inherited names are unknown kinds, not an allowed enum (Astra 2073).
        const kind = typeof change.kind === 'string' && Object.hasOwn(CODEX_CHANGE_KINDS, change.kind) ? CODEX_CHANGE_KINDS[change.kind] : undefined;
        if (!kind) miss('file_change.kind');
        const target = relative(change.path, state.cwd), changeId = toolId(rawId, `:${index}`);
        call(`${rawId}\u0000${index}`, changeId, 'apply_patch', kind ?? 'edit', target === null ? null : red(target, 256) || null, kind ? String(change.kind) : null);
        if (!done) return;
        if (status === 'completed' || status === 'failed') emit('tool.result', { toolId: changeId, status: status === 'completed' ? 'ok' : 'error', bytes: 0 });
        else miss('file_change.status');
      });
      if (changes.length > CODEX_MAX_CHANGES) miss('file_change.changes-over-cap', changes.length - CODEX_MAX_CHANGES);
    } else if (item.type === 'mcp_tool_call') {
      const bridged = state.bridgeTools?.get(`mcp__${String(item.server ?? '')}__${String(item.tool ?? '')}`), input = record(item.arguments) ?? {};
      codex.arguments.add(input);
      const path = bridged ? relative(input.path, state.cwd) : null;
      call(rawId, id, red(`mcp:${String(item.server ?? '')}/${String(item.tool ?? '')}`, 64) || 'mcp', bridged ?? 'network', path === null ? null : red(path, 256) || null, bridged === 'shell' ? red(input.command, 240) : null);
      if (!done) return;
      // An unknown or missing status never becomes success. B5 item 2: a failed call keeps the CLI's own reason (redacted, bounded).
      if (status === 'completed' || status === 'failed') { const reason = status === 'failed' ? failureReason(record(item.error)?.message ?? item.result, red,
        bridged && item.error == null && typeof item.tool === 'string' ? item.tool : undefined) : null;
        emit('tool.result', { toolId: id, status: status === 'completed' ? 'ok' : 'error', bytes: 0, ...(reason ? { reason } : {}) }); }
      else miss('mcp_tool_call.status');
    } else if (item.type === 'web_search') {
      call(rawId, id, 'web_search', 'network', null, red(item.query, 240));
      if (done) emit('tool.result', { toolId: id, status: 'ok', bytes: 0 });
    } else if (item.type === 'error') {
      if (done && !cliError()) miss('item:error'); }
    else if (item.type !== 'todo_list') miss(`item:${item.type}`);
  } else if (type === 'turn.completed' || type === 'turn.failed') {
    codex.turns++;
    if (codex.refused && type === 'turn.failed') cliError();
    // A missing or malformed usage record is unknown, never a measured zero (Astra 2073).
    const usage = record(data.usage);
    if (!usage) {
      if (data.usage !== undefined) miss('usage-invalid');
      emit('session.ended', { outcome: type === 'turn.completed' ? 'success' : 'error', turns: codex.turns, durationMs: Math.max(0, now - state.startMs),
        apiDurationMs: null, costUsd: null, costBasis: null, tokens: codex.measured ? { ...codex.tokens } : null, permissionDenials: 0 });
      return;
    }
    const cached = num(usage.cached_input_tokens), written = num(usage.cache_write_input_tokens);
    // OpenAI input totals include cache reads and cache writes (Codex rust-v0.163.0 `parses_cache_write_token_usage`: 100 = 40 + 60); the
    // contract counts both apart, like Claude's cache_read/cache_creation.
    const tokens = { input: Math.max(0, num(usage.input_tokens) - cached - written), output: num(usage.output_tokens), cacheRead: cached, cacheWrite: written,
      thinking: typeof usage.reasoning_output_tokens === 'number' ? num(usage.reasoning_output_tokens) : null };
    if (type === 'turn.completed') {
      emit('usage', { tokens }); codex.measured = true;
      codex.tokens.input += tokens.input; codex.tokens.output += tokens.output; codex.tokens.cacheRead += tokens.cacheRead; codex.tokens.cacheWrite += tokens.cacheWrite;
      if (tokens.thinking !== null) codex.tokens.thinking = (codex.tokens.thinking ?? 0) + tokens.thinking;
    }
    emit('session.ended', { outcome: type === 'turn.completed' ? 'success' : 'error', turns: codex.turns, durationMs: Math.max(0, now - state.startMs),
      apiDurationMs: null, costUsd: null, costBasis: null, tokens: { ...codex.tokens }, permissionDenials: 0 });
  } else if (!(type === 'error' && codex.refused && cliError()) && !CODEX_KNOWN.has(type)) miss(type);
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). Mirrored `providers.json` `limits.clientModelReport`: bounds for reading the model a client resolved from its own session log (owner Q4 2026-10-23). */
export interface ClientModelReportLimits { readonly pollMs: number; readonly waitMs: number; readonly maxFileBytes: number; readonly maxLineBytes: number; readonly maxEntries: number }
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type ClientModelRead = Readonly<{ status: 'found'; model: string; cliVersion: string | null; contexts: number }> | Readonly<{ status: 'absent' | 'unsafe' | 'oversized' | 'invalid' }>;
const CODEX_THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/**
 * The model the Codex client resolved for `threadId`: the first `turn_context.payload.model` of its rollout log
 * `<sessions>/YYYY/MM/DD/rollout-<time>-<thread_id>.jsonl` (Codex 0.163.0), plus `session_meta.payload.cli_version`; nothing else is kept.
 * The walk never follows a symbolic link and is bounded by entries; the read is bounded by bytes and per line; a partial last line is not read.
 * The worker runs as the same user and can rewrite this log, so the result is client-reported evidence, never verification.
 */
export async function readCodexRolloutModel(sessions: string, threadId: string, limits: ClientModelReportLimits): Promise<ClientModelRead> {
  if (!CODEX_THREAD_ID.test(threadId)) return { status: 'invalid' };
  try { const root = await lstat(sessions); if (!root.isDirectory()) return { status: 'unsafe' }; }
  catch (error) { return (error as { code?: unknown }).code === 'ENOENT' ? { status: 'absent' } : { status: 'unsafe' }; }
  const suffix = `-${threadId}.jsonl`, files: string[] = []; let entries = 0;
  const walk = async (dir: string, depth: number): Promise<ClientModelRead | null> => {
    const names = (await readdir(dir)).sort(); entries += names.length;
    if (entries > limits.maxEntries) return { status: 'oversized' };
    for (const name of names) {
      const path = join(dir, name), stat = await lstat(path);
      if (depth < 3) { const result = stat.isDirectory() ? await walk(path, depth + 1) : null; if (result) return result; }
      else if (name.startsWith('rollout-') && name.endsWith(suffix)) { if (!stat.isFile()) return { status: 'unsafe' }; files.push(path); }
    }
    return null;
  };
  const walked = await walk(sessions, 0);
  if (walked) return walked;
  if (files.length !== 1) return { status: files.length ? 'invalid' : 'absent' };
  const handle = await open(files[0]!, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await handle.stat()).isFile()) return { status: 'unsafe' };
    const buffer = Buffer.allocUnsafe(limits.maxFileBytes + 1); let length = 0;
    for (let read = -1; read !== 0 && length < buffer.length; length += read) read = (await handle.read(buffer, length, buffer.length - length, length)).bytesRead;
    const end = Math.min(length, limits.maxFileBytes);
    let model: string | null = null, cliVersion: string | null = null, contexts = 0;
    for (let start = 0, newline = buffer.indexOf(10, 0); newline >= 0 && newline < end; start = newline + 1, newline = buffer.indexOf(10, start)) {
      if (newline - start > limits.maxLineBytes) continue;
      let line: Record<string, unknown> | null = null;
      try { line = record(JSON.parse(buffer.toString('utf8', start, newline))); } catch { continue; }
      const payload = record(line?.payload);
      if (line?.type === 'session_meta' && cliVersion === null && typeof payload?.cli_version === 'string') cliVersion = payload.cli_version;
      else if (line?.type === 'turn_context' && ++contexts === 1) model = typeof payload?.model === 'string' && payload.model ? payload.model : null;
    }
    return model !== null ? { status: 'found', model, cliVersion, contexts } : { status: length > limits.maxFileBytes ? 'oversized' : contexts ? 'invalid' : 'absent' };
  } finally { await handle.close(); }
}
/** Client-model readers by the registry `eventStream` (data), each with the native label its unmapped causes carry; `clientHome` is the CLI's home. */
const CLIENT_MODEL_READERS: Readonly<Record<string, { readonly label: string; readonly read: (clientHome: string, codex: CodexNormalizerState, limits: ClientModelReportLimits) => Promise<ClientModelRead> | null }>> = {
  'codex-exec-json': { label: 'codex-rollout', read: (clientHome, codex, limits) => codex.threadId === null ? null : readCodexRolloutModel(join(clientHome, 'sessions'), codex.threadId, limits) },
};
const validLimits = (limits: ClientModelReportLimits | undefined): limits is ClientModelReportLimits => !!limits
  && [limits.pollMs, limits.waitMs, limits.maxFileBytes, limits.maxLineBytes, limits.maxEntries].every(value => Number.isSafeInteger(value) && value > 0);
/**
 * `client-reported` capability (owner Q4 2026-10-23): exactly one `session.started` per worker, carrying only the redacted model and client version.
 * The log is polled while the worker runs (bounded by `pollMs`/`waitMs`) so the name is read near turn start, then read once more at the end: a
 * missing, unsafe or oversized log yields a start without a model plus an unmapped cause; later turn contexts are counted unmapped, never a second start.
 */
export function createClientModelReport(stream: string, provider: string, clientHome: string, limits: ClientModelReportLimits | undefined, state: NormalizerState,
  codex: CodexNormalizerState, push: (events: BridgeEvent[]) => void) {
  const reader = Object.hasOwn(CLIENT_MODEL_READERS, stream) && validLimits(limits) ? CLIENT_MODEL_READERS[stream]! : null, startMs = Date.now();
  let emitted = false, inflight: Promise<void> | null = null;
  const emit = (model: string | null, cliVersion: string | null) => { emitted = true;
    push([{ schemaVersion: 1, sequence: ++state.sequence, atMs: Math.max(0, Date.now() - state.startMs), kind: 'session.started', provider, model, cliVersion }]); };
  const read = async (): Promise<ClientModelRead | null> => { try { return await reader!.read(clientHome, codex, limits!); } catch { return { status: 'unsafe' }; } };
  const accept = (result: ClientModelRead | null) => {
    const model = result?.status === 'found' ? redactText(result.model, state.secrets, 128) : '';
    if (model && result?.status === 'found') emit(model, result.cliVersion === null ? null : redactText(result.cliVersion, state.secrets, 64) || null);
    return emitted;
  };
  const timer = reader ? setInterval(() => {
    if (emitted || inflight) return;
    if (Date.now() - startMs > limits!.waitMs) { clearInterval(timer); return; }
    inflight = read().then(result => { if (accept(result)) clearInterval(timer); }).finally(() => { inflight = null; });
  }, limits!.pollMs) : undefined;
  timer?.unref();
  return {
    async finish() {
      clearInterval(timer); await inflight;
      if (!reader) { if (!emitted) { emit(null, null); countUnmapped(state, 'client-model-report:unsupported'); } return; }
      const result = await read();
      if (!emitted && !accept(result)) { emit(null, null); countUnmapped(state, `${reader.label}:${result === null ? 'thread' : result.status === 'found' ? 'invalid' : result.status}`); return; }
      if (result?.status === 'found' && result.contexts > 1) countUnmapped(state, `${reader.label}:turn_context`, result.contexts - 1);
    },
  };
}
/** Cursor `tool_call` keys (cursor-agent stream-json: documented readToolCall/writeToolCall/function, observed editToolCall). Unknown keys stay
 * visible as `other` calls and are also counted as unmapped, so a new native tool is never silently misclassified. */
const CURSOR_TOOLS: Readonly<Record<string, string>> = { readToolCall: 'read', editToolCall: 'edit', writeToolCall: 'write', function: 'other' };
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). Cursor state beyond the shared normalizer state: seen tool calls, derived turns, the byte size of the thinking segment in progress and whether the terminal `result` was seen. */
export interface CursorNormalizerState { readonly calls: Set<string>; turns: number; thinkingBytes: number; ended: boolean }
export function createCursorState(): CursorNormalizerState { return { calls: new Set(), turns: 0, thinkingBytes: 0, ended: false }; }
/** A Cursor usage counter is measured only as a safe non-negative integer (strict, Cursor-only: the shared `num` keeps Claude/Codex bytes unchanged). */
const cursorCounter = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
/**
 * Maps one line of `cursor-agent --print --output-format stream-json` onto contract events. Shapes follow the real cursor-agent
 * 2026.10.19-6bbf2c4 streams (tests/fixtures/native-cursor): system/init, user, thinking delta|completed, tool_call started|completed,
 * assistant, result. Cursor reports no turn count, cost or per-model usage: turns are derived (assistant message events), cost is null.
 * Thinking text and tool output are never kept; this function never throws (observation must not change execution).
 */
export function normalizeCursorLine(line: string, state: NormalizerState, cursor: CursorNormalizerState, now = Date.now()): BridgeEvent[] {
  const events: BridgeEvent[] = [];
  try { mapCursorLine(line, state, cursor, now, events); }
  catch { countUnmapped(state, 'cursor-invalid'); }
  return events;
}
function mapCursorLine(line: string, state: NormalizerState, cursor: CursorNormalizerState, now: number, events: BridgeEvent[]): void {
  const emit = (kind: string, body: Record<string, unknown>) => events.push({ schemaVersion: eventVersion(kind, body), sequence: ++state.sequence, atMs: Math.max(0, now - state.startMs), kind, ...body });
  const miss = (type: string) => countUnmapped(state, type);
  const red = (value: unknown, max: number) => redactText(typeof value === 'string' ? value : '', state.secrets, max);
  let parsed: unknown;
  try { parsed = JSON.parse(line); } catch { if (line.trim()) miss('non-json'); return; }
  const data = record(parsed);
  if (!data) { miss('non-object'); return; }
  const type = typeof data.type === 'string' ? data.type : 'untyped', subtype = typeof data.subtype === 'string' ? data.subtype : '';
  if (type === 'system' && subtype === 'init') {
    if (typeof data.cwd === 'string') state.cwd = data.cwd;
    emit('session.started', { provider: 'cursor', model: typeof data.model === 'string' ? data.model.slice(0, 128) : null, cliVersion: null });
  } else if (type === 'system') miss(`system:${subtype}`);
  else if (type === 'user') return; // the echoed task prompt: known, never kept
  else if (type === 'thinking') {
    if (subtype === 'delta') cursor.thinkingBytes += Buffer.byteLength(typeof data.text === 'string' ? data.text : '');
    else if (subtype === 'completed') { emit('message', { role: 'assistant', textBytes: cursor.thinkingBytes, thinking: true, excerpt: '' }); cursor.thinkingBytes = 0; }
    else miss(`thinking:${subtype}`);
  } else if (type === 'assistant') {
    cursor.turns++;
    const message = record(data.message);
    for (const block of Array.isArray(message?.content) ? message.content as unknown[] : []) {
      const entry = record(block);
      if (entry?.type === 'text') emit('message', { role: 'assistant', textBytes: Buffer.byteLength(typeof entry.text === 'string' ? entry.text : ''), thinking: false, excerpt: red(entry.text, 240) });
      else miss(`assistant:${String(entry?.type ?? 'unknown')}`);
    }
  } else if (type === 'tool_call') {
    const call = record(data.tool_call), rawId = typeof data.call_id === 'string' ? data.call_id : '';
    // The tool is the one object-valued key; toolCallId, startedAtMs and hookAdditionalContexts are scalar or array metadata.
    const key = call ? Object.keys(call).find(name => record(call[name]) !== null) : undefined;
    if (!call || !rawId || key === undefined || (subtype !== 'started' && subtype !== 'completed')) { miss(`tool_call:${subtype || 'invalid'}`); return; }
    const entry = record(call[key])!, args = record(entry.args);
    const toolId = rawId.length <= 64 && /^[A-Za-z0-9_.:-]+$/.test(rawId) && red(rawId, 96) === rawId ? rawId : `h${createHash('sha256').update(rawId).digest('hex').slice(0, 40)}`;
    if (!cursor.calls.has(rawId)) {
      cursor.calls.add(rawId);
      const known = Object.hasOwn(CURSOR_TOOLS, key);
      if (!known) miss(`tool_call:${key}`);
      const fn = key === 'function' ? red(entry.name, 64) : '';
      const path = relative(args?.path, state.cwd);
      emit('tool.call', { toolId, name: fn || red(key, 64) || 'unknown', toolClass: known ? CURSOR_TOOLS[key] : 'other', target: path === null ? null : red(path, 256) || null, detail: null });
    }
    if (subtype === 'completed') {
      // A missing result is unknown, never success; any result without a `success` object is an error.
      const result = record(entry.result);
      if (!result) miss('tool_call:result-missing');
      else emit('tool.result', { toolId, status: Object.hasOwn(result, 'success') ? 'ok' : 'error', bytes: Buffer.byteLength(JSON.stringify(result)) });
    }
  } else if (type === 'result') {
    // One terminal result per session (REVISE 2730 R2): a later one is counted, never a second end that would override the first.
    if (cursor.ended) { miss('result:duplicate'); return; }
    cursor.ended = true;
    // A missing, malformed or incomplete usage record is unknown, never a measured zero (REVISE 2730 R1): all four counters or none.
    const usage = record(data.usage);
    const counts = usage ? [usage.inputTokens, usage.outputTokens, usage.cacheReadTokens, usage.cacheWriteTokens].map(cursorCounter) : null;
    const [input, output, cacheRead, cacheWrite] = counts ?? [];
    const measured = input != null && output != null && cacheRead != null && cacheWrite != null;
    if (!measured && data.usage !== undefined) miss('usage-invalid');
    emit('session.ended', { outcome: subtype === 'success' && data.is_error !== true ? 'success' : 'error', turns: cursor.turns,
      durationMs: num(data.duration_ms), apiDurationMs: typeof data.duration_api_ms === 'number' ? num(data.duration_api_ms) : null, costUsd: null, costBasis: null,
      tokens: measured ? { input, output, cacheRead, cacheWrite, thinking: null } : null,
      permissionDenials: 0 });
  } else miss(type);
}
/** Normalizers by the registry `eventStream` capability (data), so a new adapter id with a known stream format needs no code change. */
const STREAM_NORMALIZERS: Readonly<Record<string, (state: NormalizerState, codex: CodexNormalizerState, onQuotaExhausted?: () => void) => (line: string) => BridgeEvent[]>> = {
  'claude-code-stream-json': (state, _codex, onQuotaExhausted) => line => normalizeClaudeLine(line, state, Date.now(), onQuotaExhausted),
  'codex-exec-json': (state, codex) => line => normalizeCodexLine(line, state, codex),
  'cursor-agent-stream-json': state => { const cursor = createCursorState(); return line => normalizeCursorLine(line, state, cursor); },
};
/**
 * Splits a native stdout stream into contract events (normalizer chosen by registry `eventStream`). The optional quota gate stops execution:
 * a normalizer or delivery fault is counted as unmapped and never thrown into the child process listeners (Astra 2066 R2).
 */
export function createNativeLineObserver(stream: string, state: NormalizerState, codex: CodexNormalizerState, push: (events: BridgeEvent[]) => void, report?: ReturnType<typeof finalReportCollector>, onQuotaExhausted?: () => void) {
  let pending = ''; let skipping = false, stopped = false;
  const decoder = new TextDecoder();
  const normalize = Object.hasOwn(STREAM_NORMALIZERS, stream) ? STREAM_NORMALIZERS[stream]!(state, codex, onQuotaExhausted ? () => { stopped = true; onQuotaExhausted(); } : undefined) : null;
  const normalizeLine = (line: string) => {
    if (stopped) return;
    try {
      if (Buffer.byteLength(line) > 1_048_576) { report?.oversized(); countUnmapped(state, 'oversized-line'); return; }
      report?.observe(line);
      if (normalize) push(normalize(line));
      else if (line.trim()) countUnmapped(state, `${stream}-event`);
    } catch { countUnmapped(state, 'normalizer-error'); }
  };
  return {
    observe(part: Buffer) {
      for (const piece of decoder.decode(part, { stream: true }).split(/(?<=\n)/)) {
        const ended = piece.endsWith('\n');
        if (!skipping) pending += piece;
        if (Buffer.byteLength(pending) > 1_048_576) { report?.oversized(); countUnmapped(state, 'oversized-line'); pending = ''; skipping = true; }
        if (ended) { if (!skipping) normalizeLine(pending.trimEnd()); pending = ''; skipping = false; }
      }
    },
    flush() { pending += decoder.decode(); if (pending && !skipping) normalizeLine(pending); pending = ''; },
  };
}
/** Unmapped native event types are reported as counts, never silently dropped. */
export function flushUnmapped(state: NormalizerState, now = Date.now()): BridgeEvent[] {
  const events: BridgeEvent[] = [];
  for (const [nativeType, count] of state.unmapped) events.push({ schemaVersion: 1, sequence: ++state.sequence, atMs: Math.max(0, now - state.startMs), kind: 'unmapped', nativeType, count });
  state.unmapped.clear();
  return events;
}
/** Best-effort, bounded delivery of event batches to the attempt gateway. Observation never changes execution. */
function eventChannel(socketPath: string, capability: string, maxQueued = 4000, batch = 64) {
  const queue: BridgeEvent[] = []; let dropped = 0, sending: Promise<void> = Promise.resolve();
  const post = (events: BridgeEvent[]) => new Promise<void>(resolve => {
    const body = events.map(event => JSON.stringify(event)).join('\n') + '\n';
    const request = httpRequest({ socketPath, path: '/events', method: 'POST', timeout: 5000,
      headers: { authorization: capability, 'content-type': 'application/x-ndjson', 'content-length': Buffer.byteLength(body) } }, response => { response.resume(); response.on('end', resolve); response.on('error', () => resolve()); });
    request.on('error', () => resolve()); request.on('timeout', () => { request.destroy(); resolve(); }); request.end(body);
  });
  const flush = () => { sending = sending.then(async () => { while (queue.length) { const next = queue.splice(0, batch); await post(next); } }); return sending; };
  const timer = setInterval(() => { void flush(); }, 500); timer.unref();
  return {
    push(events: BridgeEvent[]) { for (const event of events) { if (queue.length >= maxQueued) dropped++; else queue.push(event); } if (queue.length >= batch) void flush(); },
    async close(state: NormalizerState) {
      clearInterval(timer);
      if (dropped) queue.push({ schemaVersion: 1, sequence: ++state.sequence, atMs: Math.max(0, Date.now() - state.startMs), kind: 'dropped', reason: 'event-cap', count: dropped });
      await flush();
    },
  };
}

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). Mirrored registry capability payload: the mounted bootstrap cannot import host packages. */
export interface NativeWorkerCapabilities {
  readonly maxTurns: { readonly flag: string; readonly hiddenHelpProbe: { readonly args: readonly string[]; readonly refusal: string } | null } | null;
  readonly settings: { readonly flag: string } | null;
  readonly discovery: { readonly requiredFlags: readonly string[]; readonly hiddenProbes: readonly { readonly args: readonly string[]; readonly refusal: string }[];
    readonly checkout: { readonly hiddenPaths: readonly string[] } | null } | null;
  readonly promptChannel: 'claude-system-prompt' | 'codex-instructions-file' | 'inline';
  readonly structuredReport: { readonly flag: string; readonly channel: 'inline-json' | 'schema-file' } | { readonly flag: null; readonly channel: 'final-text-json' } | null;
  readonly modelUsageEvidence: 'session-events' | 'session-start-name' | 'client-reported' | 'none';
  readonly eventStream: 'claude-code-stream-json' | 'codex-exec-json' | 'cursor-agent-stream-json';
}
/** Validates native prompt custody and returns the argv delivered to the CLI, selected only by capability. */
export function nativePromptArguments(input: readonly string[], core: string, task: string, capabilities: NativeWorkerCapabilities): string[] {
  const argv = [...input], channel = capabilities.promptChannel;
  if (argv.at(-2) !== '--' || argv.at(-1) !== '__DECKENT_TASK_PROMPT__') throw new Error();
  argv[argv.length - 1] = channel === 'inline' ? core + '\n\n' + task : task;
  if (channel === 'claude-system-prompt') {
    const index = argv.indexOf('--system-prompt');
    if (index < 0 || argv[index + 1] !== '__DECKENT_CORE_PROMPT__') throw new Error();
    argv[index + 1] = core;
  }
  if (channel === 'codex-instructions-file' && (!argv.includes('model_instructions_file="/tmp/deckent-prompt/core.txt"')
    || !argv.includes('project_doc_max_bytes=0'))) throw new Error();
  return argv;
}
/** A hidden-parser probe holds only when the CLI refuses its invalid value with exactly the registered refusal. */
const refuses = (run: (args: readonly string[]) => string, probe: { readonly args: readonly string[]; readonly refusal: string }) => {
  try { run(probe.args); return false; }
  catch (error) { return String((error as { stderr?: unknown }).stderr ?? '').includes(probe.refusal); }
};
/** Required flags and hidden-parser probes are registry data; the parser refusal must match exactly. Disabled discovery also runs every
 * registered discovery probe, so a CLI that would silently ignore an unknown suppression key fails here, before credentials exist. */
export function nativePreflightCapabilities(capabilities: NativeWorkerCapabilities,
  preflight: { schemaVersion: number; cliVersion: string; helpArgs: readonly string[]; requiredFlags: readonly string[]; discovery?: string }, run: (args: readonly string[]) => string): boolean {
  if (run(['--version']).trim() !== preflight.cliVersion) throw new Error('cli-version-mismatch');
  const help = run(preflight.helpArgs).split(/[\s,=]+/);
  if (preflight.schemaVersion !== 1 || preflight.requiredFlags.some(flag => {
    if (help.includes(flag)) return false;
    const probe = capabilities.maxTurns?.hiddenHelpProbe;
    return !(flag === capabilities.maxTurns?.flag && probe && refuses(run, probe));
  }) || (preflight.discovery === 'disabled' && (!capabilities.discovery || capabilities.discovery.hiddenProbes.some(probe => !refuses(run, probe))))) throw new Error();
  // A flagless channel (`final-text-json`) needs no help flag: the schema rides in the prompt.
  const report = capabilities.structuredReport;
  return report !== null && (report.flag === null || help.includes(report.flag));
}
export function nativeReportArguments(capabilities: NativeWorkerCapabilities, schema: string): string[] {
  const report = capabilities.structuredReport;
  return report && report.flag !== null ? [report.flag, report.channel === 'inline-json' ? schema : '/tmp/deckent-report-schema.json'] : [];
}
/** Text appended to the task prompt (the last argv element): the flagless channel's instruction and schema, and for every channel the person's
 * report language (D4); null when there is nothing to append. */
export function nativeReportInstruction(capabilities: NativeWorkerCapabilities, schema: string, language?: string): string | null {
  return capabilities.structuredReport?.channel === 'final-text-json' ? finalTextReportInstruction(schema, language) : language ? reportLanguageInstruction(language) : null;
}
export const finalTextReportInstruction = (schema: string, language?: string) => '### report:final-text-json@1\nWhen the task is finished, your final answer must be '
  + 'your final report: exactly one JSON object that matches the JSON Schema below, with no other text before or after it, no Markdown and no code fence.\n' + schema
  + (language ? '\n\n' + reportLanguageInstruction(language) : '');
/** D4 (owner 2026-11-06): the person's language for the report's prose. A goal for the model, not a guarantee; the schema and its keys are unchanged. */
export const reportLanguageInstruction = (language: string) => `### report:language@1\nWrite the report's text for the person (summary, openIssues, the handoff summary `
  + `and openQuestions, an exit question) in the language with ISO 639-1 code "${language}". JSON keys, enum values, file paths, commands and check ids stay exactly as they are.`;

const NATIVE_QUOTA_CLOSE_MS = 1000;
/** The standalone bootstrap owns this CLI group. Escaped pipe holders remain under the host container's deadline. */
export function createNativeChildCustody(child: ChildProcess) {
  let stopped = false, incomplete = false, settled = false, timer: NodeJS.Timeout | undefined;
  let finish!: (result: { code: number | null; signal: string | null }) => void;
  const result = new Promise<{ code: number | null; signal: string | null; failure: string | null }>(resolve => {
    finish = value => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      resolve({ ...value, failure: stopped ? incomplete ? 'capacity:quota-stop-incomplete' : 'capacity:quota-stop' : null });
    };
    child.once('error', () => finish({ code: null, signal: null }));
    child.once('close', (code, signal) => finish({ code, signal }));
  });
  return {
    result, stopped: () => stopped,
    stopAtQuota() {
      if (stopped || settled) return;
      stopped = true;
      try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') incomplete = true; }
      timer = setTimeout(() => {
        incomplete = true;
        child.stdout?.destroy(); child.stderr?.destroy();
        finish({ code: child.exitCode, signal: child.signalCode });
      }, NATIVE_QUOTA_CLOSE_MS);
    },
  };
}

async function main() {
  const socketPath = '/run/deckent-connection.sock';
  const capability = await readFile('/run/deckent-bootstrap.key', 'utf8');
  if (!/^[a-f0-9]{64}$/u.test(capability)) throw new Error();
  const payload = await new Promise<string>((resolve, reject) => {
    const request = get({ socketPath, path: '/bootstrap', headers: { authorization: capability }, timeout: 10000 }, response => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (part: string) => { text += part; if (Buffer.byteLength(text) > 131072) request.destroy(new Error()); });
      response.on('error', reject); response.on('end', () => response.statusCode === 200 ? resolve(text) : reject(new Error()));
    });
    request.on('error', reject); request.on('timeout', () => request.destroy(new Error()));
  });
  const setup = JSON.parse(payload) as { schemaVersion: number; provider: string; capabilities: NativeWorkerCapabilities; home: string; file: string;
    quotaPolicy?: QuotaPolicy; credential?: Record<string, unknown>; credentialEnvironment?: string; environment: Record<string, string>;
    relay?: { capability: string; placeholder: string; basePath: string; routes: { method: string; path: string; query: boolean }[]; config: Record<string, unknown> };
    limits: { connections: number; idleMs: number; clientModelReport?: ClientModelReportLimits };
    finalReport?: { schemaVersion: 1; limits: ReportLimits; reviewing?: boolean; language?: string };
    dependencyContext?: { text: string; sha256: string; maxBytes: number };
    preflight?: { schemaVersion: number; cliVersion: string; helpArgs: string[]; requiredFlags: string[]; discovery?: string };
    promptDelivery?: { schemaVersion: number; channel: string; core: string; task: string;
      segments: { kind: string; id: string; version: number; sha256: string }[]; sha256: string; argvSha256: string } };
  const home = '/tmp/deckent-home', base = (dir: string) => ({ PATH: process.env.PATH, HOME: dir, LANG: 'C.UTF-8' });
  if (setup.schemaVersion !== 1 || setup.home.includes('..') || setup.home.startsWith('/') || setup.file.includes('/')) throw new Error();
  const [executable, ...argv] = process.argv.slice(2); if (!executable) throw new Error();
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  const delivery = setup.promptDelivery, context = setup.dependencyContext;
  if (context && (!delivery || !Number.isSafeInteger(context.maxBytes) || context.maxBytes <= 0 || Buffer.byteLength(context.text) > context.maxBytes
    || hash(context.text) !== context.sha256)) throw new Error();
  const deliveredTask = delivery ? delivery.task + (context ? '\n\n' + context.text : '') : null;
  if (delivery) {
    // Validate custody before writing credentials or executing any native tools.
    const { sha256, argvSha256, ...body } = delivery;
    const channel = setup.capabilities.promptChannel;
    if (delivery.schemaVersion !== 1 || delivery.channel !== channel || !setup.preflight
      || hash(JSON.stringify(body)) !== sha256 || hash(JSON.stringify([executable, ...argv])) !== argvSha256
      || argv.at(-2) !== '--' || argv.at(-1) !== '__DECKENT_TASK_PROMPT__') throw new Error();
    const root = '/tmp/deckent-prompt'; await mkdir(root, { mode: 0o700 });
    await writeFile(join(root, 'core.txt'), delivery.core, { mode: 0o600, flag: 'wx' });
    argv.splice(0, argv.length, ...nativePromptArguments(argv, delivery.core, deliveredTask!, setup.capabilities));
  }
  let reportSupported = false;
  if (setup.preflight) {
    // Probe in a clean directory before credentials are written or task tools can run.
    const probe = '/tmp/deckent-preflight'; await mkdir(probe, { mode: 0o700 });
    try {
      const run = (args: readonly string[]) => execFileSync(executable, args, { cwd: probe, timeout: 10000,
        maxBuffer: 1048576, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...base(probe), DISABLE_AUTOUPDATER: '1' } });
      reportSupported = nativePreflightCapabilities(setup.capabilities, setup.preflight, run);
    } catch (error) {
      process.stdout.write(JSON.stringify({ schemaVersion: 1, kind: 'native-coding-exit', code: 78,
        ...(error instanceof Error && error.message === 'cli-version-mismatch' && { versionMismatch: true }),
        signal: null, outputBytes: 0, failure: 'preflight' }) + '\n');
      process.exitCode = 78; return;
    }
  }
  if (setup.finalReport && reportSupported) {
    const schema = JSON.stringify(createFinalReportJsonSchema(setup.finalReport.limits, setup.capabilities.structuredReport?.channel === 'schema-file', setup.finalReport.reviewing));
    const language = /^[a-z]{2}$/u.test(setup.finalReport.language ?? '') ? setup.finalReport.language : undefined;
    const extra = nativeReportArguments(setup.capabilities, schema), instruction = nativeReportInstruction(setup.capabilities, schema, language);
    if (setup.capabilities.structuredReport?.channel === 'schema-file') await writeFile('/tmp/deckent-report-schema.json', schema, { mode: 0o600, flag: 'wx' });
    const end = argv.lastIndexOf('--'); argv.splice(end < 0 ? argv.length : end, 0, ...extra);
    // The prompt is the argument after the end-of-options marker; without that shape the instruction cannot be delivered (no report).
    // A flag channel's report does not depend on the language line, so an undeliverable language line leaves that report in place.
    if (instruction !== null) { if (argv.at(-2) === '--') argv[argv.length - 1] += '\n\n' + instruction; else if (setup.capabilities.structuredReport?.channel === 'final-text-json') reportSupported = false; }
  }
  const authRoot = join(home, setup.home); await mkdir(authRoot, { recursive: true, mode: 0o700 });
  // A relayed CLI gets no login file: the host relay attaches the login per request (owner 2026-11-08).
  if (!setup.relay) await writeFile(join(authRoot, setup.file), JSON.stringify(setup.credential), { mode: 0o600, flag: 'wx' });
  if (setup.provider === 'claude') await writeFile(join(home, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true }), { mode: 0o600 });
  if (setup.provider === 'cursor') {
    await mkdir(join(home, '.cursor'), { mode: 0o700 });
    await writeFile(join(home, '.cursor/cli-config.json'), JSON.stringify({ version: 1, editor: { vimMode: false },
      permissions: { allow: [], deny: [] }, network: { useHttp1ForAgent: true } }), { mode: 0o600 });
  }
  const sockets = new Set<Socket>(), relayed = setup.relay;
  // Relayed: a loopback shim forwards only the registry routes carrying the placeholder bearer to the host relay, which takes this Attempt's
  // capability (held in this process only, never in a file, env or argv). No proxy is offered to the CLI.
  const shim = relayed ? createHttpServer((incoming, response) => {
    const [path, query] = (incoming.url ?? '').split(/\?(.*)/su);
    if (incoming.headers['authorization'] !== `Bearer ${relayed.placeholder}` || !relayed.routes.some(row => incoming.method === row.method && path === relayed.basePath + row.path && (row.query || query === undefined))) {
      incoming.resume(); response.writeHead(403).end(); return;
    }
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(incoming.headers)) if (typeof value === 'string' && key !== 'host' && key !== 'authorization') headers[key] = value;
    const forward = httpRequest({ socketPath, method: incoming.method, path: incoming.url, headers: { ...headers, authorization: `Bearer ${relayed.capability}` } });
    forward.on('response', answer => { response.writeHead(answer.statusCode ?? 502, Object.fromEntries(Object.entries(answer.headers).flatMap(([key, value]) => typeof value === 'string' ? [[key, value]] : []))); answer.pipe(response); });
    forward.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end(); });
    incoming.pipe(forward);
  }) : null;
  if (shim) {
    shim.maxConnections = setup.limits.connections; shim.headersTimeout = setup.limits.idleMs; shim.requestTimeout = 0;
    await new Promise<void>((resolve, reject) => { shim.once('error', reject); shim.listen(0, '127.0.0.1', resolve); });
    const address = shim.address(); if (!address || typeof address === 'string') throw new Error();
    const pairs = Object.entries(relayed!.config).flatMap(([key, value]) => ['-c', `${key}=${JSON.stringify(value).replaceAll('{shimPort}', String(address.port))}`]);
    const end = argv.lastIndexOf('--'); argv.splice(end < 0 ? argv.length : end, 0, ...pairs);
  }
  const relay = createServer(client => {
    const remote = connect(socketPath); sockets.add(client); sockets.add(remote);
    const close = () => { client.destroy(); remote.destroy(); sockets.delete(client); sockets.delete(remote); };
    client.on('error', close); remote.on('error', close); client.on('close', close); remote.on('close', close);
    client.setTimeout(setup.limits.idleMs, close); remote.setTimeout(setup.limits.idleMs, close);
    client.pipe(remote); remote.pipe(client);
  });
  relay.maxConnections = setup.limits.connections;
  if (!relayed) await new Promise<void>((resolve, reject) => { relay.once('error', reject); relay.listen(0, '127.0.0.1', resolve); });
  const address = relayed ? null : relay.address(); if (!relayed && (!address || typeof address === 'string')) throw new Error();
  const proxy = address && typeof address !== 'string' ? `http://127.0.0.1:${address.port}` : null;
  const child = spawn(executable, argv, { detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...base(home), ...setup.environment,
    ...(setup.credentialEnvironment && typeof setup.credential?.accessToken === 'string' ? { [setup.credentialEnvironment]: setup.credential.accessToken } : {}),
    ...(proxy ? { HTTP_PROXY: proxy, HTTPS_PROXY: proxy, http_proxy: proxy, https_proxy: proxy, NO_PROXY: '', no_proxy: '' } : {}) } });
  const custody = createNativeChildCustody(child);
  if (delivery) child.once('spawn', () => process.stdout.write(JSON.stringify({ schemaVersion: 1,
    kind: 'native-prompt-delivery', phase: 'spawned', channel: delivery.channel, sha256: delivery.sha256,
    argvSha256: hash(JSON.stringify([executable, ...argv])), coreSha256: hash(delivery.core), taskSha256: hash(deliveredTask!), ...(context ? { dependencyContextSha256: context.sha256 } : {}),
    segments: delivery.segments }) + '\n'));
  // Native events can contain tool output and request headers. Never forward raw events: only redacted contract events leave.
  let tail = ''; let bytes = 0;
  const state = createNormalizerState([...secretValues(setup.credential ?? {}), ...(proxy ? [proxy] : []), ...(relayed ? [relayed.capability] : [])], Date.now(), setup.quotaPolicy);
  const channel = eventChannel(socketPath, capability);
  const codex = createCodexState();
  if (setup.capabilities.modelUsageEvidence === 'none') channel.push([{ schemaVersion: 1, sequence: ++state.sequence, atMs: 0, kind: 'session.started', provider: setup.provider, model: null, cliVersion: null }]);
  const clientModel = setup.capabilities.modelUsageEvidence === 'client-reported' ? createClientModelReport(setup.capabilities.eventStream, setup.provider, authRoot,
    setup.limits.clientModelReport, state, codex, events => channel.push(events)) : null;
  const capture = (part: Buffer) => { if (!custody.stopped()) { bytes += part.length; tail = (tail + part.toString('utf8')).slice(-65536); } };
  const report = setup.finalReport && reportSupported ? finalReportCollector(setup.provider, state.secrets, setup.finalReport.limits, setup.capabilities.structuredReport?.channel) : undefined;
  const lineObserver = createNativeLineObserver(setup.capabilities.eventStream, state, codex, events => channel.push(events), report, () => custody.stopAtQuota());
  const observe = (part: Buffer) => { capture(part); lineObserver.observe(part); };
  child.stdout.on('data', observe); child.stderr.on('data', capture);
  child.stdout.once('end', () => lineObserver.flush()); // Include a final quota line without a newline before sealing the exit.
  const { failure: quotaFailure, ...result } = await custody.result;
  const failure = /unauthorized|authentication|log in|login|401|token.*expired/i.test(tail) ? 'authentication'
    : /quota|rate.limit|usage.limit|429/i.test(tail) ? 'capacity'
    : /model.*not.*(found|supported|available)|invalid.model/i.test(tail) ? 'model'
    : /connect|proxy|network|fetch failed|socket|ENOTFOUND|ECONN/i.test(tail) ? 'connection' : 'native';
  lineObserver.flush();
  if ((state.modelFallback || state.cliNotice) && result.code === 0) result.code = 1;
  await clientModel?.finish();
  if (setup.finalReport) {
    const final = report?.finish() ?? { status: 'unavailable', reason: 'unsupported' };
    if (final.status === 'unavailable' && (final.reason === 'invalid' || final.reason === 'oversized')) channel.push([
      { schemaVersion: 1, sequence: ++state.sequence, atMs: Math.max(0, Date.now() - state.startMs), kind: 'dropped', reason: final.reason === 'oversized' ? 'byte-cap' : 'invalid', count: 1 }]);
    process.stdout.write(JSON.stringify({ schemaVersion: 1, kind: 'native-worker-report', ...final }) + '\n');
  }
  channel.push(flushUnmapped(state)); await channel.close(state);
  process.stdout.write(nativeCodingExitLine(result, bytes, quotaFailure ?? (state.modelFallback ? 'model' : result.code === 0 ? null : failure)));
  for (const socket of sockets) socket.destroy(); relay.close(); shim?.close(); shim?.closeAllConnections();
  process.exitCode = !custody.stopped() && result.code === 0 ? 0 : 1;
}
// Runs only as the mounted bootstrap (`node /run/deckent-bootstrap.mjs ...`); importing it for tests has no side effects.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { process.stderr.write('NATIVE_BOOTSTRAP_FAILED\n'); process.exitCode = 78; });
}
