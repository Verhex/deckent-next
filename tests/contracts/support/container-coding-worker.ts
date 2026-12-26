import type { ExecutionProfileDefinition } from '#domain/index.js';

/** Stand-in for a provider's CLI: the coding template compiles to a container command that writes the part's first path and reports it. No adapter import here: a test's
 * `vi.mock('#adapters/index.js')` factory loads this file. A part whose path starts with `fails` ends with an error; one whose path starts with `long` writes 301 lines, or a single one where the file is already there. `parameters` = the installation's Docker bounds, set by the fixture. */
export const worker = { parameters: {} as Record<string, unknown> };
const REPORT = (path: string) => ({ schemaVersion: 1, kind: 'native-worker-report', status: 'reported', report: { schemaVersion: 1, summary: 'written', changedFiles: [path], checks: [], openIssues: [] } });
export const withContainerCodingWorker = async (original: () => Promise<object>) => ({ ...await original(), compileNativeCodingWorkInput: (template: ExecutionProfileDefinition, input: { scope: { paths: string[] } }) => ({ ...template, adapter: { id: 'docker', version: 2 },
  parameters: { ...worker.parameters, billingAxis: 'local', argv: ['node', '-e', input.scope.paths[0]!.startsWith('fails') ? 'process.exit(1)' : `const fs=require('node:fs'),path=${JSON.stringify(input.scope.paths[0])};fs.writeFileSync(path,!path.startsWith('long')?'{}\\n':fs.existsSync(path)?'short\\n':'line\\n'.repeat(301));console.log(${JSON.stringify(JSON.stringify(REPORT(input.scope.paths[0]!)))})`] } }) });
