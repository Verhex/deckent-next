import { describe, expect, it } from 'vitest';
import { mcpPanelPort, type McpPanelRequest } from '#surfaces/core/cli-terminal/index.js';
import type { McpServerDraft, McpTrustQuestion } from '#surfaces/core/terminal-panels/index.js';
import { t } from '#platform/index.js';

// T3 L4 PANELS — `/mcp`: the window's port over the host's registry command (the same handler as `deckent mcp`). It changes nothing itself:
// every action is one registry request; trust cards become the window's questions in the person's language. Integration (L4 ↔ L1): HTTP entries,
// revoke (trust and grant outcomes), the person's real grant in the detail, and the K4 realms with the networked sandbox first.
function host(results: Partial<Record<McpPanelRequest['verb'], unknown>>, cards: unknown[] = []) {
  const requests: McpPanelRequest[] = [], answers: (boolean | null)[] = [];
  const run = async (_root: string, request: McpPanelRequest, _options: unknown, ask: (card: unknown) => Promise<boolean | null>) => {
    requests.push(request);
    for (const card of cards) answers.push(await ask(card));
    return results[request.verb] ?? {};
  };
  return { requests, answers, run };
}
const SERVER = { name: 'files', scope: 'local', file: '/home/u/.deckent/mcp.json', status: 'changed', realm: 'host', command: 'npx', args: ['-y', 'files'], envNames: ['TOKEN'],
  definitionDigest: 'a'.repeat(64), pinnedTools: 2, lastStart: { text: 'files did not start: exit 1', phase: 'launch' } };
const REFUSED_GRANT = { status: 'refused', reason: 'principal' };
const GRANT_REFUSAL_EN = 'Trusted, but no policy grant was written: the approval came from another person than this service runs for.';
const GRANT_REFUSAL_TR = 'Güvenildi ama politika izni yazılmadı: onay, bu servisin çalıştığı kişiden başka birinden geldi.';

describe('/mcp window port', () => {
  it('lists and details from the registry (nothing starts): status, tools, realm, scope, pins, last start; host is a warning', async () => {
    const { run, requests } = host({ list: { servers: [SERVER], problems: [{ name: null, scope: 'project', reason: 'invalid json' }] },
      get: { server: { ...SERVER, trust: { tools: [{ name: 'read_file', digest: 'b'.repeat(64), alwaysAsk: true }] } } } });
    const port = mcpPanelPort('/p', run, {}, 'tr');
    const list = await port.list();
    expect(list.servers).toEqual([{ name: 'files', scope: 'yerel', state: 'changed', status: 'bağlı değil — onaydan sonra değişti, yeniden onay gerekir', attention: true, tools: '2 araç',
      realm: 'host', launch: 'npx -y files', trusted: false, selected: { scope: 'local', definitionDigest: SERVER.definitionDigest } }]);
    expect(list.problems).toEqual(['proje MCP dosyasında sorun: invalid json']);
    // YTK-40: the window words a waiting server exactly as `deckent mcp list` does (one renderer): a pre-alpha.48 trust says why it asks again.
    const moved = await mcpPanelPort('/p', host({ list: { servers: [{ ...SERVER, status: 'pending-approval', reason: 'trust-moved' }] } }).run, {}, 'tr').list();
    expect(moved.servers[0]!.status).toBe(t('terminal.mcp.status.disconnected', { reason: t('climodels.mcp.state.moved', {}, 'tr') }, 'tr'));
    expect(requests).toEqual([{ verb: 'list', health: false }]);
    // Typed health wins only for a trusted definition; untranslated words never drive the state.
    const states = [
      { status: 'trusted', health: 'connected', expected: 'connected' }, { status: 'trusted', expected: 'not-started' },
      { status: 'trusted', health: 'failed', detail: 'ENOENT (PATH)', expected: 'failed' },
      { status: 'trusted', health: 'timed-out', expected: 'timed-out' }, { status: 'trusted', health: 'tools-changed', expected: 'tools-changed' },
      { status: 'pending-approval', health: 'connected', expected: 'pending-approval' },
      { status: 'declined', expected: 'declined' }, { status: 'changed', expected: 'changed' },
      { status: 'invalid-launch', refusal: { kind: 'secret-refused', code: 'SECRET_PROJECT_MISSING', key: 'KEY' }, expected: 'secret-project-missing' },
      { status: 'invalid-launch', refusal: { kind: 'secret-refused', code: 'DECK_DECLARATION_REQUIRED', key: 'KEY' }, expected: 'secret-undeclared' },
      { status: 'invalid-launch', refusal: { kind: 'secret-refused', code: 'SECRET_PROJECT_IDENTITY_REQUIRED', key: 'KEY' }, expected: 'secret-no-identity' },
      { status: 'invalid-launch', refusal: { kind: 'secret-refused', code: 'SECRET_GRANT_REQUIRED', key: 'KEY' }, expected: 'secret-refused' },
      { status: 'invalid-launch', refusal: { kind: 'secret-unresolved', key: 'KEY' }, expected: 'secret-unresolved' },
      { status: 'invalid-launch', expected: 'invalid-launch' }, { status: 'trust-store-unavailable', expected: 'trust-store-unavailable' },
    ];
    for (const locale of ['en', 'tr'] as const) {
      const samples = states.map(item => ({ ...SERVER, lastStart: undefined, ...item }));
      let received: AbortSignal | undefined;
      const controller = new AbortController();
      const check = mcpPanelPort('/p', async (_root, request, _options, _ask, _locale, signal) => {
        expect(request).toEqual({ verb: 'list', health: true }); received = signal; return { servers: samples };
      }, {}, locale);
      const checked = await check.list({ health: true, signal: controller.signal });
      expect(received).toBe(controller.signal);
      expect(checked.servers.map(server => server.state)).toEqual(states.map(item => item.expected));
      expect(checked.servers.find(server => server.state === 'failed')!.status).toContain('ENOENT (PATH)');
      expect(checked.servers.find(server => server.state === 'secret-project-missing')!.status).toContain('KEY');
      expect.soft(checked.servers.find(server => server.state === 'secret-unresolved')!.status).toBe(locale === 'tr'
        ? 'bağlı değil — KEY anahtarı çözümlenemediği için başlatılamıyor. Seçilen kasayı ve projenin anahtara erişimini kontrol edin. Anahtarı o kasaya yalnızca orada olmadığını doğrularsanız ekleyin.'
        : 'not connected — cannot start because the key KEY could not be resolved. Check the selected vault and the project’s access to the key. Add the key to that vault only if you confirm it is absent.');
      expect(checked.servers.find(server => server.state === 'timed-out')!.status).toContain(locale === 'tr' ? 'bilinmiyor' : 'unknown');
      controller.abort(); await expect(check.list({ health: true, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
      const waiting = await mcpPanelPort('/p', host({ list: { servers: [{ ...SERVER, status: 'trusted' }] } }).run, {}, locale).list({ checking: true });
      expect(waiting.servers[0]).toMatchObject({ state: 'checking', attention: true });
      expect(waiting.servers[0]!.status).toContain(SERVER.lastStart.text);
    }
    const detail = await port.detail('files');
    const text = detail.map(line => `${line.label}|${line.text}|${line.tone ?? ''}`);
    expect(text).toContain('Çalışır|host: sizin yetkinizle çalışır, dosyalarınıza, ağa ve kimlik bilgilerinize erişir — yalnız güvendiğiniz bir sunucu için seçin|warning');
    expect(text).toContain('|read_file bbbbbbbbbbbb · her zaman sorar|');
    expect(text).toContain('Son başlatma|files did not start: exit 1|warning');
    expect(text.find(line => line.startsWith('Ortam|'))).toBe('Ortam|TOKEN|'); // names only, never values
  });
  it('add maps the wizard to one `add` request (stdio entry; env values only into the entry); the trust cards come back as localized questions', async () => {
    const cards = [{ phase: 'launch', name: 'files', scope: 'user', file: '/g/mcp.json', definitionDigest: 'c'.repeat(64), command: 'npx', args: ['-y', 'files'],
      variables: [{ name: 'HOME_DIR', set: false }], envNames: ['TOKEN'], realm: 'prefer-sandbox' },
    { phase: 'tools', name: 'files', scope: 'user', file: '/g/mcp.json', definitionDigest: 'c'.repeat(64), command: 'npx', args: [], envNames: [], realm: 'prefer-sandbox',
      tools: [{ name: 'read_file', digest: 'd'.repeat(64), description: 'Reads a file', alwaysAsk: false }] }];
    const add = { added: { name: 'files', scope: 'user', file: '/g/mcp.json' }, trust: 'trusted', pinnedTools: 1, grant: REFUSED_GRANT };
    const { run, requests, answers } = host({ add }, cards);
    const asked: McpTrustQuestion[] = [];
    const draft: McpServerDraft = { transport: 'stdio', name: 'files', target: 'npx', args: ['-y', 'files'], env: { TOKEN: 's3cret' }, headers: {},
      realm: 'prefer-sandbox', scope: 'user' };
    const lines = await mcpPanelPort('/p', run, {}, 'en').add(draft, async question => { asked.push(question); return true; });
    expect(requests).toEqual([{ verb: 'add', scope: 'user', name: 'files', approve: true, entry: { type: 'stdio', command: 'npx', args: ['-y', 'files'], env: { TOKEN: 's3cret' }, realm: 'prefer-sandbox' } }]);
    expect(answers).toEqual([true, true]);
    expect(asked.map(question => question.title)).toEqual(['Start the MCP server files to read its tools?', 'Trust files and pin these tools?']);
    expect(asked[0]!.lines.map(line => line.text)).toEqual(expect.arrayContaining(['npx -y files', 'HOME_DIR (not set)', 'TOKEN']));
    expect(JSON.stringify(asked)).not.toContain('s3cret');
    expect(asked[1]!.lines.map(line => line.text)).toContain('read_file dddddddddddd — Reads a file');
    expect.soft(lines).toEqual(['Added files (user): /g/mcp.json', 'files is trusted; 1 tool pinned.', GRANT_REFUSAL_EN]);
    expect.soft(await mcpPanelPort('/p', host({ add }, cards).run, {}, 'tr').add(draft, async () => true)).toEqual([
      'files eklendi (kullanıcı): /g/mcp.json', 'files güvenilir; 1 araç sabitlendi.', GRANT_REFUSAL_TR]);
    const unanswered = { ...add, trust: 'unanswered', pinnedTools: 0, grant: { status: 'revoked' } };
    expect.soft(await mcpPanelPort('/p', host({ add: unanswered }, cards).run, {}, 'tr').add(draft, async () => null)).toEqual([
      'files eklendi (kullanıcı): /g/mcp.json', 'Henüz güvenilmedi: bir mesaj onu ilk kullandığında güven ister.',
      'Politika izni kaldırıldı: bu sunucuya çağrılar yeniden şirket politikanıza bağlı.']);
  });
  it('an HTTP draft is one `add` of a `type: http` entry with its headers (the registry validates the URL); revoke, reconnect and remove are their own requests', async () => {
    const grant = { status: 'refused', reason: 'AUTHORITY_WITNESS_REQUIRED' };
    const { run, requests } = host({ add: { added: { name: 'remote', scope: 'local', file: '/p/.deckent/mcp.local.json' }, trust: 'trusted', pinnedTools: 2 },
      revoke: { revoked: { name: 'fx', scope: 'local' }, grant }, remove: { removed: { name: 'files', scope: 'project' }, grant } });
    const port = mcpPanelPort('/p', run, {}, 'en');
    const local = { scope: 'local', definitionDigest: SERVER.definitionDigest }, project = { ...local, scope: 'project' };
    expect(await port.add({ transport: 'http', name: 'remote', target: 'https://mcp.example.com/mcp', args: [], env: {}, headers: { Authorization: 'Bearer $DECK:GH' }, realm: '',
      scope: 'local' }, async () => true)).toEqual(['Added remote (local): /p/.deckent/mcp.local.json', 'remote is trusted; 2 tools pinned.']);
    expect(port.transports.find(choice => choice.id === 'http')!.blocked).toBeUndefined();
    expect(await port.revoke('fx', local)).toEqual(['Trust for fx was revoked. Approve it again before starting the server.', 'This operation removed no policy grant. Removing one needs the grant owner\'s terminal.']);
    await port.reconnect('files');
    expect.soft(await port.remove('files', project)).toEqual(['Removed files (project)', 'This operation removed no policy grant. Removing one needs the grant owner\'s terminal.']);
    expect(requests).toEqual([{ verb: 'add', scope: 'local', name: 'remote', approve: true, entry: { type: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer $DECK:GH' } } },
      { verb: 'revoke', name: 'fx', selected: local }, { verb: 'reconnect', name: 'files' }, { verb: 'remove', name: 'files', selected: project }]);
  });
  it('G3: approve sends no alwaysAsk list, so a re-approval keeps the locks the CLI set', async () => {
    const { run, requests } = host({ approve: { approved: true, pinnedTools: 2 } });
    expect(await mcpPanelPort('/p', run, {}, 'en').approve('files', async () => true)).toEqual(['files is trusted; 2 tools pinned.']);
    expect(requests).toEqual([{ verb: 'approve', name: 'files' }]);
    expect(requests[0]).not.toHaveProperty('alwaysAsk');
    const refused = host({ approve: { approved: true, pinnedTools: 2, grant: REFUSED_GRANT } });
    expect.soft(await mcpPanelPort('/p', refused.run, {}, 'en').approve('files', async () => true)).toEqual(['files is trusted; 2 tools pinned.', GRANT_REFUSAL_EN]);
    expect.soft(await mcpPanelPort('/p', refused.run, {}, 'tr').approve('files', async () => true)).toEqual(['files güvenilir; 2 araç sabitlendi.', GRANT_REFUSAL_TR]);
    const declined = host({ approve: { approved: false, pinnedTools: 0, grant: REFUSED_GRANT } });
    expect.soft(await mcpPanelPort('/p', declined.run, {}, 'en').approve('files', async () => false)).toEqual([
      'files was not trusted; it asks again before it starts.', 'The policy grant could not be removed. Review the scope’s policy before trying again.']);
  });
  it('K4 realms: the networked sandbox comes first (the default of an entry without a realm), host last with its warning; an HTTP server runs nowhere here', async () => {
    const port = mcpPanelPort('/p', host({}).run, {}, 'en');
    expect(port.realms.map(choice => choice.id)).toEqual(['sandbox-net', 'require-sandbox', 'prefer-sandbox', 'host']);
    expect(port.realms[0]!.label).toBe('sandbox with network (default)');
    const { run } = host({ get: { server: { ...SERVER, realm: null, transport: 'http', command: 'https://mcp.example.com/mcp', args: [], headerNames: ['Authorization'], envNames: [] } } });
    const text = (await mcpPanelPort('/p', run, {}, 'tr').detail('remote')).map(line => `${line.label}|${line.text}`);
    expect(text).toContain('Adres (URL)|https://mcp.example.com/mcp');
    expect(text).toContain('Başlıklar|Authorization');
    expect(text).toContain('Çalışır|uzak: başka bir makinedeki HTTP sunucusu; burada hiçbir şey çalışmaz');
  });
  it('the detail names the person\'s real mcp-server grant (owner 2026-10-07): its scope, or none', async () => {
    const lineOf = async (grant: unknown) => (await mcpPanelPort('/p', host({ get: { server: { ...SERVER, grant } } }).run, {}, 'en').detail('files'))
      .find(line => line.label === 'Policy grant')!;
    expect((await lineOf({ status: 'granted', scopes: ['proj'] })).text).toBe('yours for this server in proj; standard mode asks every call, and tools marked "always ask" ask in every mode; every call is audited');
    expect((await lineOf({ status: 'granted', scopes: 'all' })).text).toContain('in all your scopes');
    expect(await lineOf({ status: 'none' })).toMatchObject({ text: expect.stringContaining('none: trusting it writes your grant'), tone: 'muted' });
    expect(await lineOf(undefined)).toMatchObject({ tone: 'muted' });
  });
});
