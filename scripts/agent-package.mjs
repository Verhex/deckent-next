// agent-package (SA1, owner 389): the publisher's offline steps for the built-in agent package. The private key belongs to a person: it is written
// once to a new 0600 file outside every Git work tree, never printed, and never read by the product, a build or CI. Needs `npm run build` first.
//   keygen --key <new file>                          make the publisher key (Linux; a folder that keeps private file permissions)
//   public --key <file>                              read a key file or its backup; prints the public key and key id only
//   sign   --key <file> --name <publisher> --out <new file> [--at <ISO time>]   sign the skills, then the package; prints the public values only
//   verify [--bundle <file> --record <sign output>]  check a signed package (default: the shipped file against the product record)
import { createPrivateKey } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SOURCES = 'assets/agent-catalog/first-agents', BUNDLE = 'assets/agent-catalog/first-agents.bundle.json', RECORD = 'src/engine/core/hub-client/internal/first-agents.json';
const json = path => JSON.parse(readFileSync(path, 'utf8'));
// Only the product's own encoders and verifiers (compiled) build or judge a package; nothing canonical is rewritten here.
const product = async () => ({ ...await import('#platform/index.js'), ...await import('#domain/index.js'), ...await import('#engine/index.js') });

/** The real path of a private key file. Refuses any place inside a Git work tree (this repository, its worktrees or another one), through links too. */
export function privateKeyPath(path) {
  const asked = resolve(path), real = join(realpathSync(dirname(asked)), basename(asked));
  for (let at = dirname(real); ; at = dirname(at)) {
    if (existsSync(join(at, '.git'))) throw new Error(`refusing a private key inside a Git work tree (${at}); choose a folder outside every repository`);
    if (dirname(at) === at) return real;
  }
}
/** FAT, exFAT and Windows drives under WSL accept a 0600 request and keep another mode: only the mode read back counts. */
const othersCanRead = fd => (fstatSync(fd).mode & 0o077) !== 0;
/** Makes the key pair and writes only the private half, to a file that must not exist. The empty file's permissions are read back first, so a folder
 * that does not keep them never receives the key. Returns only public facts. */
export async function keygen(path) {
  const real = privateKeyPath(path), { generateEd25519Pair, ed25519KeyId } = await product(), failed = error => new Error(`cannot write ${real}: ${error.code}`, { cause: error });
  let fd, pair, done = false;
  try { fd = openSync(real, 'wx', 0o600); } catch (error) { throw error.code === 'EEXIST' ? new Error(`refusing to replace ${real}: the file exists`, { cause: error }) : failed(error); }
  const made = fstatSync(fd), keepPrivate = () => {
    if (othersCanRead(fd)) throw new Error(`no key was kept: ${dirname(real)} does not keep private file permissions (FAT, exFAT or a Windows drive such as /mnt/c). Choose an encrypted place with a Linux file system`);
  };
  try {
    keepPrivate(); pair = generateEd25519Pair();
    try { writeFileSync(fd, `-----BEGIN PRIVATE KEY-----\n${pair.pkcs8.toString('base64')}\n-----END PRIVATE KEY-----\n`); fsyncSync(fd); } catch (error) { throw failed(error); }
    keepPrivate(); done = true;
  } finally {
    pair?.pkcs8.fill(0); closeSync(fd);
    // Only the file this call created, never one that took its name meanwhile.
    if (!done) { const now = lstatSync(real, { throwIfNoEntry: false }); if (now && now.ino === made.ino && now.dev === made.dev) unlinkSync(real); }
  }
  return { keyFile: real, publicKey: pair.spki.toString('base64'), keyId: ed25519KeyId(pair.spki) };
}
/** The signing handle of a keygen file that only its owner can read. */
export async function openSigner(path) {
  const real = privateKeyPath(path), { ed25519Signer } = await product();
  if (!lstatSync(real).isFile()) throw new Error('the private key must be a regular file, not a link');
  const fd = openSync(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let pkcs8;
  try {
    if (othersCanRead(fd)) throw new Error('the private key file is readable by others; set its mode to 0600, or move it to an encrypted place with a Linux file system if the mode does not stay');
    try { pkcs8 = createPrivateKey(readFileSync(fd)).export({ type: 'pkcs8', format: 'der' }); return ed25519Signer(pkcs8); }
    catch { throw new Error('the file is not an Ed25519 private key made by keygen'); }
  } finally { pkcs8?.fill(0); closeSync(fd); }
}
/** The package's items and files from the sources; `signSkill` gives each skill its signature. */
async function items(root, signSkill) {
  const { buildHubSkillDocument, canonicalHubJson, hubSkillDocumentBody, sha256, skillContentV2Digest } = await product(), base = join(root, SOURCES), source = json(join(base, 'source.json'));
  const files = [], skills = source.skills.map(name => {
    const bytes = readFileSync(join(base, 'skills', name, 'SKILL.md')), text = bytes.toString('utf8'), description = JSON.parse(/^description: (".*")$/mu.exec(text)?.[1] ?? '""');
    const body = hubSkillDocumentBody(text, name, description).trimEnd(), entry = Buffer.from(buildHubSkillDocument({ name, description, text: body }));
    const content = { name, description, text: body, files: [{ path: 'SKILL.md', mediaType: 'text/markdown', size: entry.length, digest: sha256(entry) }] }, digest = skillContentV2Digest(content);
    files.push({ path: `skills/${name}/SKILL.md`, bytes: entry });
    return { digest, item: { kind: 'skill', skillId: name, name, description, entry: 'SKILL.md', files: content.files, signature: signSkill({ skillId: name, contentDigest: digest }) } };
  });
  const agents = source.agents.map(({ agentId, name, persona, workClassHints, skills: used }) => {
    const item = { kind: 'agent', agentId, name, persona, workClassHints: [...workClassHints].sort(), parentHint: null,
      skills: [...used].sort().map(skillId => ({ packageId: source.packageId, version: source.version, skillId, digest: skills.find(row => row.item.skillId === skillId).digest })) };
    files.push({ path: `agents/${agentId}/AGENT.json`, bytes: Buffer.from(canonicalHubJson(item)) });
    return item;
  });
  return { source, files, items: [...skills.map(row => row.item), ...agents] };
}
/** Everything the sources say about the package; the signatures and the time are added by signing. */
const manifestOf = (source, rows, atMs) => ({ schemaVersion: 1, packageId: source.packageId, version: source.version, kind: 'set', title: source.title, description: source.description, license: source.license,
  items: rows, dependencies: [], provenance: source.provenance, compat: { packageSchema: 1, catalogSchema: { agent: 1, skill: 2 } }, publishedAtMs: atMs });
/** Signs the skills, then the package, and checks the result exactly as the product will. Returns the bundle bytes and the public values of the product record. */
export async function signPackage({ root = ROOT, signer, name, atMs }) {
  const p = await product(), record = p.builtinAgentPackageSchema.parse(json(join(root, RECORD)));
  const built = await items(root, skill => ({ algorithm: 'ed25519', keyId: signer.keyId, value: signer.sign(p.skillSignatureV2Message(skill)).toString('base64') })), { source } = built;
  const { manifest, digest } = p.buildHubPackage(manifestOf(source, built.items, atMs));
  const envelope = { schemaVersion: 1, payloadType: 'deckent-package/1', payloadDigest: digest, signatures: [] }, by = { role: 'publisher', signedAtMs: atMs };
  const bytes = Buffer.from(p.encodeHubBundle({ manifest, files: built.files, envelope: { ...envelope, signatures: [{ ...by, algorithm: 'ed25519', keyId: signer.keyId,
    value: signer.sign(p.hubPackageSignatureMessage(manifest, envelope, by)).toString('base64') }] } }));
  const values = { manifestDigest: digest, publisher: { name, publicKey: signer.spki.toString('base64') } };
  p.verifyBuiltinPackage(p.builtinAgentPackageSchema.parse({ ...record, ...values }), bytes);
  return { bytes, values, keyId: signer.keyId };
}
/** The release gate. No publisher key in the product record: nothing ships, and the reason is said. A key with a missing, wrongly signed or outdated package stops the release. */
export async function releaseAgentPackage(root = ROOT, { record = json(join(root, RECORD)), bundle = join(root, BUNDLE) } = {}) {
  if (!record.publisher) return { shipped: false, reason: `no publisher key in ${RECORD}: the product offers no built-in agent package` };
  if (!existsSync(bundle)) throw new Error(`agent package: the product record names a publisher but the signed package ${BUNDLE} is missing`);
  const p = await product(), accepted = p.builtinAgentPackageSchema.parse(record);
  let signed;
  try { signed = p.verifyBuiltinPackage(accepted, readFileSync(bundle)); } catch (error) { throw new Error(`agent package: the signed package does not match the product record (${error.code ?? error.message})`, { cause: error }); }
  const unsigned = manifest => p.canonicalHubJson({ ...manifest, publishedAtMs: 0, items: manifest.items.map(row => ({ ...row, signature: null }))
    .sort((a, b) => (`${a.kind}/${a.skillId ?? a.agentId}` < `${b.kind}/${b.skillId ?? b.agentId}` ? -1 : 1)) }), now = await items(root, () => null);
  if (unsigned(signed.manifest) !== unsigned(manifestOf(now.source, now.items, 0))) throw new Error(`agent package: ${SOURCES} changed after signing; sign a new version`);
  return { shipped: true, packageId: accepted.packageId, version: accepted.version, manifestDigest: accepted.manifestDigest, keyId: signed.envelope.signatures[0].keyId };
}
/** What of `assets/agent-catalog` a published package carries: the signed file when it ships, never the unsigned sources. */
export const shipsAgentAsset = (path, release) => !path.startsWith('assets/agent-catalog') || release.shipped && ['assets/agent-catalog', BUNDLE].includes(path);

/** The public facts of a key file, so that a backup can be read back and compared with what keygen printed. */
export async function publicKeyOf(path) { const { spki, keyId } = await openSigner(path); return { publicKey: spki.toString('base64'), keyId }; }
async function main([action, ...rest]) {
  const { values } = parseArgs({ args: rest, options: Object.fromEntries(['key', 'name', 'out', 'at', 'bundle', 'record'].map(name => [name, { type: 'string' }])) });
  const need = name => values[name] ?? (() => { throw new Error(`--${name} is required`); })();
  if (action === 'keygen') return keygen(need('key'));
  if (action === 'public') return publicKeyOf(need('key'));
  if (action === 'sign') {
    const name = need('name'), out = resolve(need('out')), atMs = values.at ? Date.parse(values.at) : Date.now();
    if (!Number.isSafeInteger(atMs)) throw new Error('--at is not a time');
    const signed = await signPackage({ signer: await openSigner(need('key')), name, atMs });
    writeFileSync(out, signed.bytes, { flag: 'wx', mode: 0o644 });
    return { bundle: out, keyId: signed.keyId, ...signed.values };
  }
  if (action === 'verify') {
    if (!values.bundle !== !values.record) throw new Error('--bundle and --record go together');
    if (!values.bundle) return releaseAgentPackage();
    const { manifestDigest, publisher } = json(resolve(values.record));
    return releaseAgentPackage(ROOT, { bundle: resolve(values.bundle), record: { ...json(join(ROOT, RECORD)), manifestDigest, publisher } });
  }
  throw new Error('usage: agent-package.mjs keygen --key <new file> | public --key <file> | sign --key <file> --name <publisher> --out <new file> [--at <ISO time>] | verify [--bundle <file> --record <sign output>]');
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main(process.argv.slice(2)).then(result => console.log(JSON.stringify(result, null, 2)), error => { console.error(`agent-package: ${error.message}`); process.exitCode = 1; });
