import { PassThrough, Writable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { askDeliveryConfirmation, askQueueConfirmation, renderQueueConsent, renderQueueStatus, renderWindowExecution } from '#surfaces/core/effect-confirmation/index.js';
import type { QueueConsent, TargetQueueView } from '#engine/index.js';

// QUEUE-SMALL 5: both queue cards asked "Write this reference? y/N". The adoption card moves a branch, so it asks exactly that.
const TARGET = 'refs/heads/dogfood/adopted';
const card = (operation: 'publish' | 'adopt'): Omit<QueueConsent, 'capability'> => ({ schemaVersion: 1, digest: 'd'.repeat(64), operation, expiresAt: Date.now() + 60_000,
  target: { kind: 'git-ref', id: TARGET }, display: { schemaVersion: 1, labelKey: 'queue.git.target', basisKey: 'queue.git.basis', versionKey: 'queue.git.version', prepareActionKey: 'queue.git.prepare' },
  items: [{ commandId: 'q1', from: 'a'.repeat(40), to: 'b'.repeat(40), candidateDigest: 'c'.repeat(64), verificationReceipt: 'e'.repeat(64), changes: ['note.txt'] }] });
/** Types `answer` the moment the question's `y/N: ` stands on the stand-in terminal: from there on answers count. */
const whenAsked = (input: PassThrough, output: PassThrough, answer: string) => { let seen = ''; const look = (chunk: unknown) => { seen += String(chunk); if (seen.includes('y/N: ')) { output.off('data', look); setImmediate(() => input.write(answer)); } }; output.on('data', look); };
/** One answer on a stand-in controlling terminal; returns the decision and everything written to it. */
async function ask(operation: 'publish' | 'adopt', locale: 'en' | 'tr', answer: string, tty = true) {
  const input = Object.assign(new PassThrough(), { isTTY: tty }), output = new PassThrough();
  let written = ''; output.on('data', chunk => { written += String(chunk); });
  whenAsked(input, output, answer);
  const decision = askQueueConfirmation(card(operation), locale, input, output, { timeoutMs: 5_000 });
  return { decision: await decision, written };
}

describe('queue confirmation questions', () => {
  it('the adoption card asks whether the branch moves to the verified commit, in English and Turkish; publication keeps its question', async () => {
    const adopt = await ask('adopt', 'en', 'y\r');
    expect(adopt).toMatchObject({ decision: 'yes' }); expect(adopt.written).toContain(`Move ${TARGET} to the verified commit? y/N: `);
    expect(adopt.written).not.toContain('Write this reference?');
    const turkish = await ask('adopt', 'tr', 'y\r');
    expect(turkish).toMatchObject({ decision: 'yes' }); expect(turkish.written).toContain(`${TARGET} doğrulanmış commit'e taşınsın mı? y/N: `);
    const publish = await ask('publish', 'en', 'y\r');
    expect(publish).toMatchObject({ decision: 'yes' }); expect(publish.written).toContain('Write this reference? y/N: ');
    expect(publish.written).not.toContain('to the verified commit');
    { // F2-9: a working-tree rollback card says it puts the files back, asks that, and shows short generated ids
    const input = Object.assign(new PassThrough(), { isTTY: true }), output = new PassThrough(); let written = '';
    output.on('data', chunk => { written += String(chunk); });
    const view = { operation: 'rollback-working-tree', scopeId: 's', commandId: 'c', actor: { id: 'o', issuer: 'i', subject: 'o' }, resource: 'r', from: 'a'.repeat(40), to: 'b'.repeat(40),
      runId: '0ab01bb5'.padEnd(64, 'c'), taskId: 'notlar-satiri-ekle', title: 'Add a line', files: ['notlar.txt'], added: 0, removed: 1, changes: [{ path: 'notlar.txt', before: 'x', after: 'y' }] };
    const decision = askDeliveryConfirmation(view, 'tr', input, output, { timeoutMs: 5_000 });
    whenAsked(input, output, 'n\r');
    expect(await decision).toBe('no');
    expect(written).toContain('Dosyalarınızı teslimden önceki hâline geri getir: Add a line'); expect(written).toContain('Koşum 0ab01bb5 · Görev notlar-satiri-ekle');
    expect(written).toContain(`${'a'.repeat(8)} → ${'b'.repeat(8)}`); expect(written).toContain('Bu dosyalar teslimden önceki hâline geri yüklensin mi? y/N: ');
    expect(written).not.toMatch(/referans|Benimseme|c{56}/u);
    }
  });

  it('alpha.53 A3: summary lines stand above the exact card, which stays byte-identical; without them nothing is added', async () => {
    const input = Object.assign(new PassThrough(), { isTTY: true }), output = new PassThrough(); let written = '';
    output.on('data', chunk => { written += String(chunk); });
    const publish = card('publish'), decision = askQueueConfirmation(publish, 'en', input, output, { timeoutMs: 5_000, summary: ['Summary (your yes approves the exact card below, nothing else):', 'Work: \u001b[31mfix'] });
    whenAsked(input, output, 'n\r');
    expect(await decision).toBe('no');
    expect(written.startsWith('Summary (your yes approves the exact card below, nothing else):\nWork:  [31mfix\n' + renderQueueConsent(publish, 'en') + '\n')).toBe(true);
    expect((await ask('publish', 'en', 'n\r')).written.startsWith(renderQueueConsent(publish, 'en').split('\nExpires')[0]!)).toBe(true);
  });

  it('only n is a No and only y a yes: a blank line, other text, the end of input, an abort and the time running out are no answer; and no controlling terminal is refused before any question', async () => {
    for (const [answer, said] of [['\r', 'closed'], ['n\r', 'no'], ['N\r', 'no'], ['yes please\r', 'closed'], ['no way\r', 'closed'], ['\u0003', 'closed'], ['\u0004', 'closed']] as const) expect((await ask('adopt', 'en', answer)).decision, answer).toBe(said);
    const quiet = (control: object) => askQueueConfirmation(card('adopt'), 'en', Object.assign(new PassThrough(), { isTTY: true }), new PassThrough(), control);
    expect(await quiet({ timeoutMs: 20 })).toBe('expired'); expect(await quiet({ timeoutMs: 5_000, signal: AbortSignal.timeout(20) })).toBe('closed'); expect(await quiet({ signal: AbortSignal.abort() })).toBe('closed');
    await expect(ask('adopt', 'en', 'y\r', false)).rejects.toMatchObject({ code: 'DELIVERY_INTERACTIVE_REQUIRED' });
  });
});

// A key pressed before the person could read the card and its question approved it (reproduced on a real PTY).
describe('an answer counts only from the question on', () => {
  const terminal = () => { const raw: boolean[] = [], input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: (mode: boolean) => { raw.push(mode); } }), output = new PassThrough();
    let written = ''; output.on('data', chunk => { written += String(chunk); });
    return { input, output, raw, text: () => written, asked: (count = 1) => vi.waitFor(() => { expect(written.split('y/N: ').length - 1).toBe(count); }, { timeout: 3_000, interval: 5 }),
      ask: (control: object = {}) => askQueueConfirmation(card('adopt'), 'en', input, output, { timeoutMs: 5_000, ...control }) }; };
  const NOTE = '(earlier keys not counted)';

  it('keys waiting before the card are neither a yes nor a no nor the start of the answer, and the question says they were not counted', async () => {
    const f = terminal(); f.input.write('y'); const first = f.ask(); await f.asked(); f.input.write('\r'); expect(await first).toBe('closed');
    expect(f.text()).toContain(`verified commit? ${NOTE} y/N: `);
    f.input.write('n\r'); const second = f.ask(); await f.asked(2); f.input.write('y'); f.input.write('\r'); expect(await second).toBe('yes');
    expect(f.raw).toEqual([true, false, true, false]); expect(['data', 'end', 'error'].map(event => f.input.listenerCount(event))).toEqual([0, 0, 0]);
  });
  it('a card that is still being written takes no answer, and a key during the quiet time restarts it', async () => {
    const f = terminal(), wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms)); let held: (() => void) | null = null, open = false, slow = '';
    const output = new Writable({ write(chunk, _encoding, done) { slow += String(chunk); if (open) done(); else held = done; } }), drawn = () => { open = true; held?.(); };
    const decision = askQueueConfirmation(card('adopt'), 'en', f.input, output, { timeoutMs: 5_000 });
    await wait(400); f.input.write('y\r'); await wait(20); expect(slow).not.toContain('y/N: '); drawn();
    await wait(200); f.input.write('y\r'); await wait(200); expect(slow).not.toContain('y/N: ');
    await vi.waitFor(() => { expect(slow).toContain(`${NOTE} y/N: `); }, { timeout: 3_000, interval: 5 }); expect(slow.split(NOTE)).toHaveLength(2);
    f.input.write('y\r'); expect(await decision).toBe('yes');
  });
  it.each([['in one read', ['y\rrm x\ry\r']], ['in several reads', ['y\r', 'rm x\r', 'y\r']], ['marked by the terminal', ['\u001b[200~y\u001b[201~', '\r']]] as const)('pasted lines decide nothing and none reaches the next question: %s', async (_name, chunks) => {
    const f = terminal(), first = f.ask(); await f.asked(); for (const chunk of chunks) { f.input.write(chunk); await new Promise(resolve => setTimeout(resolve, 20)); }
    expect(await first).toBe('closed'); const second = f.ask(); await f.asked(2); f.input.write('n\r'); expect(await second).toBe('no'); expect(f.text()).not.toContain(NOTE);
  });
  it.each([['Ctrl+U clears the line', ['y', '\u0015', '\r'], 'closed', false], ['a new answer after Ctrl+U', ['y\u0015n\r'], 'no', false], ['Ctrl+W', ['y\u0017\r'], 'closed', true], ['Ctrl+K', ['\u000by\r'], 'closed', true],
    ['an arrow before the answer', ['\u001b[D', 'y\r'], 'closed', true], ['Delete after a no', ['n', '\u001b[3~', '\r'], 'closed', true], ['a sequence in pieces that ends in y', ['\u001b', '[1;', 'y', '\r'], 'closed', true],
    ['Ctrl+U after an arrow', ['\u001b[H', '\u0015', 'y\r'], 'closed', true], ['an invisible character', ['y', '\u200b', '\r'], 'closed', true]] as const)('an edited line never answers with what the screen no longer shows: %s', async (_name, chunks, said, told) => {
    const f = terminal(), decision = f.ask(); await f.asked(); for (const chunk of chunks) { f.input.write(chunk); await new Promise(resolve => setTimeout(resolve, 20)); }
    expect(await decision).toBe(said); expect(f.text().includes('(unsupported key: this line is not counted)')).toBe(told);
  });
  it('the answer opens only when its own mark is written: earlier keys are discarded and said so, a failed write, an abort and the time close it', async () => {
    const slowMark = (control: object = {}) => { const f = terminal(); let text = '', done: ((error?: Error) => void) | null = null;
      const output = new Writable({ write(chunk, _encoding, next) { text += String(chunk); if (done === null && String(chunk) === 'y/N: ') done = next; else next(); } });
      return { ...f, text: () => text, marked: (error?: Error) => done!(error), decision: askQueueConfirmation(card('adopt'), 'en', f.input, output, { timeoutMs: 5_000, ...control }),
        writing: () => vi.waitFor(() => { expect(done).not.toBeNull(); }, { timeout: 3_000, interval: 5 }) }; };
    for (const [early, fresh, said] of [['y\r', 'n\r', 'no'], ['y', '\r', 'closed'], ['n\r', 'y\r', 'yes']] as const) {
      const f = slowMark(); await f.writing(); f.input.write(early); await new Promise(resolve => setTimeout(resolve, 200)); f.marked();
      await vi.waitFor(() => { expect(f.text()).toContain(`y/N: ${NOTE} y/N: `); }, { timeout: 3_000, interval: 5 }); f.input.write(fresh); expect(await f.decision, early).toBe(said);
    }
    const broken = slowMark(); await broken.writing(); broken.input.write('y\r'); broken.marked(new Error('gone')); expect(await broken.decision).toBe('closed'); expect(broken.raw).toEqual([true, false]);
    const abort = new AbortController(), stopped = slowMark({ signal: abort.signal }); await stopped.writing(); abort.abort(); expect(await stopped.decision).toBe('closed');
    const late = slowMark({ timeoutMs: 600 }); await late.writing(); expect(await late.decision).toBe('expired');
  });
  it.each([['Esc', ['\u001b'], 'y'], ['Esc[', ['\u001b['], 'y'], ['Esc[1; in pieces', ['\u001b', '[1;'], 'y'], ['EscO', ['n\u001bO'], 'n']] as const)('the end of an escape sequence begun before the question (%s) is no answer', async (_name, begun, last) => {
    const f = terminal(), wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms)), decision = f.ask(); await wait(50);
    for (const chunk of begun) f.input.write(chunk);
    await wait(350); f.input.write(last); await f.asked(); f.input.write('\r'); expect(await decision).toBe('closed');
  });
  it('an Esc pressed alone before the question is forgotten: a fresh y answers, and the wait never extends the time', async () => {
    const f = terminal(); f.input.write('\u001b'); const decision = f.ask(); await f.asked(); f.input.write('y\r'); expect(await decision).toBe('yes');
    const short = terminal(), from = performance.now(); short.input.write('\u001b['); expect(await short.ask({ timeoutMs: 400 })).toBe('expired');
    expect(performance.now() - from).toBeLessThan(1_500); expect(short.text()).not.toContain('y/N: ');
  });
  it('a typing slip is corrected with Backspace; Ctrl+C, the end of input and an abort before the question close it, and early keys never extend its time', async () => {
    const slip = terminal(), said = slip.ask(); await slip.asked(); slip.input.write('nx\u007f\u007fy\r'); expect(await said).toBe('yes');
    for (const stop of [(f: ReturnType<typeof terminal>) => f.input.write('\u0003'), (f: ReturnType<typeof terminal>) => f.input.end()]) { const f = terminal(), early = f.ask(); stop(f); expect(await early).toBe('closed'); expect(f.raw).toEqual([true, false]); expect(f.text()).not.toContain('y/N: '); }
    const gone = terminal(), abort = new AbortController(), aborted = gone.ask({ signal: abort.signal }); abort.abort(); expect(await aborted).toBe('closed'); expect(gone.raw).toEqual([true, false]);
    const held = terminal(), keys = setInterval(() => held.input.write('y'), 30), from = performance.now(); expect(await held.ask({ timeoutMs: 700 })).toBe('expired'); clearInterval(keys);
    expect(performance.now() - from).toBeLessThan(1_500); expect(held.text()).not.toContain('y/N: ');
  });
});

// DOGFOOD-50 friction 14: a refused ticket showed only "stale-refused"; its typed cause is shown next to the outcome, in both locales.
describe('queue status window', () => {
  const view = (outcome: TargetQueueView['outcome'], reason: string | null): TargetQueueView => ({ schemaVersion: 1, commandId: 'q1',
    identity: { scopeId: 's', runId: 'r', taskId: 't', attemptId: 'a', generation: 1, layoutRevision: 'l' }, operation: 'delivery', target: { kind: 'git-ref', id: TARGET },
    display: card('publish').display, state: 'settled', outcome, revision: 3, observedAt: 1, freshness: 'last-known', position: null, nextAction: 'prepare-current',
    responsibility: 'service', basis: null, verification: null, evidenceRefs: [], reason });
  it('a settled refusal shows its outcome and its typed reason; a ticket without a reason keeps the outcome alone', () => {
    const en = renderQueueStatus(view('stale-refused', 'QUEUE_PREPARATION_REFUSED'), 'en'), tr = renderQueueStatus(view('stale-refused', 'QUEUE_PREPARATION_REFUSED'), 'tr');
    expect(en).toContain('The candidate could not be prepared on the current target'); expect(tr).toContain('Aday güncel hedef üzerinde hazırlanamadı');
    expect(en).not.toContain('error.'); expect(tr).not.toContain('error.');
    const plain = renderQueueStatus(view('stale-refused', null), 'en');
    expect(plain).not.toContain('could not be prepared'); expect(en.startsWith(plain.slice(0, plain.indexOf('\nResponsible')))).toBe(true);
  });
  it('a result that reached its branch says "delivered" first and leaves nobody a next step; one delivered ticket is one plain line, several or a stop name each ticket shortly', () => {
    const id = 'terminal-queue-281df827-e495-4c03-95fe-6bb495130fb5', job = { title: 'Rewrite the text', target: 'refs/heads/dogfood/adopted' };
    for (const outcome of ['adopted', 're-prepared+adopted'] as const) for (const [locale, first, step] of [['en', 'Delivered → ', /Responsible|Next:/u], ['tr', 'Teslim edildi → ', /Sorumlu|Sonraki/u]] as const) {
      const shown = renderQueueStatus({ ...view(outcome, null), nextAction: 'inspect-receipt' }, locale); expect(shown.startsWith(first)).toBe(true); expect(shown).not.toMatch(step); expect(shown).toContain('q1');
    }
    expect(renderQueueStatus({ ...view('adopted', null), operation: 'rollback' }, 'en')).not.toContain('Delivered');
    const settled = { commandId: id, published: true, state: 'settled' as const };
    expect(renderWindowExecution({ settledPrefix: 1, items: [settled] }, job, 'tr')).toBe('Teslim edildi: Rewrite the text → dogfood/adopted');
    expect(renderWindowExecution({ settledPrefix: 1, items: [settled] }, job, 'en')).toBe('Delivered: Rewrite the text → dogfood/adopted');
    for (const items of [[settled, { ...settled, commandId: 'terminal-queue-9f' }], [{ ...settled, state: 'refused' as const, reason: 'QUEUE_CONFLICT' as const }], [{ ...settled, published: false }]]) {
      const text = renderWindowExecution({ settledPrefix: 1, items }, job, 'en'); expect(text).toContain('Returned ticket outcomes'); expect(text).toContain('  281df827: '); expect(text).not.toContain('Delivered:');
    }
    const twin = { ...settled, commandId: 'terminal-queue-281df827-e4aa-4c03-95fe-6bb495130fb5' }, both = renderWindowExecution({ settledPrefix: 2, items: [settled, twin] }, job, 'en');
    expect(both).toContain('  281df827-e49: '); expect(both).toContain('  281df827-e4a: '); // the same first 8 characters: only as long as telling them apart needs
  });
  it.each([['en', 'integration-queue-rollback', 'prepare any other one again yourself'], ['tr', 'integration-queue-rollback', 'kendiniz yeniden hazırlayın']] as const)('a rollback whose time ran out names its own way back, never /deliver; a delivery keeps its step (%s)', (locale, rollback, delivery) => {
    const stopped = { ...view(null, 'QUEUE_DEADLINE_PASSED'), state: 'parked' as const }, back = renderQueueStatus({ ...stopped, operation: 'rollback' }, locale), own = renderQueueStatus(stopped, locale);
    expect(back).toContain(rollback); expect(back).toContain('integration-queue-confirm'); expect(back).not.toContain('/deliver'); expect(own).toContain(delivery); expect(own).toContain('/deliver'); expect(own).not.toContain(rollback);
  });
});
