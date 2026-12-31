import { writeFile } from 'node:fs/promises';

export const emptyCredits = { hasCredits: false, unlimited: false };
export const limits = (credits: unknown = emptyCredits) => ({ rateLimits: { credits } });

/** Only the three account-probe frames are legal. Leave stdin open to exercise process group teardown. */
export async function fakeAccount(executable: string, configDir: string, result: unknown, mode = 'ok') {
  await writeFile(executable, `#!${process.execPath}
const fs = require('node:fs'), home = process.env.CODEX_HOME, mode = ${JSON.stringify(mode)};
const requireTrue = ok => { if (!ok) process.exit(2); };
requireTrue(process.argv.slice(2).join(' ') === 'app-server -c cli_auth_credentials_store="file"');
requireTrue(home === ${JSON.stringify(configDir)} && process.cwd() === process.env.HOME);
requireTrue((fs.statSync('.').mode & 0o077) === 0 && fs.readdirSync('.').length === 0);
requireTrue(!process.env.OPENAI_API_KEY && !process.env.CODEX_API_KEY);
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync((process.env.CODEX_SQLITE_HOME || home) + '/state_5.sqlite');
db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS state (id INTEGER)');
const send = message => console.log(JSON.stringify(message));
let step = 0;
require('node:readline').createInterface({ input: process.stdin }).on('line', raw => {
  const { method, id, params } = JSON.parse(raw);
  requireTrue(method === ['initialize', 'initialized', 'account/rateLimits/read'][step++]);
  if (method === 'initialize') {
    requireTrue(params.clientInfo.name && params.clientInfo.version && id != null);
    if (mode === 'exit') process.exit(0);
    const result = { userAgent: 'fake', platformFamily: 'unix', platformOs: 'linux', codexHome: home };
    if (mode === 'home') result.codexHome = '/other';
    send({ id, result });
    return;
  }
  if (method === 'initialized') return requireTrue(id === undefined);
  requireTrue(id != null);
  if (mode === 'stall') {
    process.on('SIGINT', () => {});
    return fs.writeFileSync(home + '/seen', 'ready');
  }
  if (mode === 'broken') console.log('{');
  if (mode === 'big') process.stdout.write('x'.repeat(262145));
  if (mode === 'combined') fs.writeSync(2, 'x'.repeat(262100));
  send({ method: 'account/updated', params: {} });
  const response = { id, result: ${JSON.stringify(result)} };
  if (mode === 'utf8') {
    response.result.rateLimits.credits.balance = 'invalid-byte';
    const frame = Buffer.from(JSON.stringify(response) + '\\n');
    frame[frame.indexOf('invalid-byte')] = 0xff;
    return process.stdout.write(frame);
  }
  if (mode === 'error') response.error = { code: 1, message: 'private' };
  if (mode === 'duplicate') return console.log(JSON.stringify(response).replace('"hasCredits":false', '"hasCredits":true,"hasCredits":false'));
  if (mode === 'wrong') send({ ...response, id: 'wrong' });
  if (mode === 'partial') return process.stdout.end(JSON.stringify(response), () => process.exit(0));
  send(response);
});
`, { mode: 0o700 });
}
