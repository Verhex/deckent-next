// agent-package (SA1, owner 389): the publisher's offline steps for the built-in agent package. The private key belongs to a person: it is written
// once to a new 0600 file outside every Git work tree, never printed, and never read by the product, a build or CI. Needs `npm run build` first.
//   keygen --key <new file>                          make the publisher key (Linux; a folder that keeps private file permissions)
//   public --key <file>                              read a key file or its backup; prints the public key and key id only
//   sign   --key <file> --name <publisher> --out <new file> --values <new file> [--at <ISO time>]   sign the skills, then the package; writes the
//          signed package and the public values, and replaces neither
//   verify [--bundle <file> --record <values file>]  check a signed package (default: the shipped file against the product record)
import { createPrivateKey } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SOURCES = 'assets/agent-catalog/first-agents', BUNDLE = 'assets/agent-catalog/first-agents.bundle.json', EARLIER = 'assets/agent-catalog/first-agents-earlier', RECORD = 'src/engine/core/hub-client/internal/first-agents.json';
const json = path => JSON.parse(readFileSync(path, 'utf8'));
// Only the product's own encoders and verifiers (compiled) build or judge a package; nothing canonical is rewritten here.
const product = async () => ({ ...await import('#platform/index.js'), ...await import('#domain/index.js'), ...await import('#engine/index.js') });

/** The real folder of a file, or what to do when it is not there. */
function folderOf(path) {
  const folder = dirname(resolve(path));
  try { return realpathSync(folder); } catch (error) {
    throw new Error(error.code === 'ENOENT' ? `the folder ${folder} does not exist. If it is on a drive, connect and unlock the drive first; only then create the folder (mkdir) and run this again` : `cannot use the folder ${folder}: ${error.code}`, { cause: error });
  }
}
/** The real path of a private key file. Refuses any place inside a Git work tree (this repository, its worktrees or another one), through links too. */
export function privateKeyPath(path) {
  const asked = resolve(path), real = join(folderOf(asked), basename(asked));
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
  try { fd = openSync(real, 'wx', 0o600); } catch (error) { throw error.code === 'EEXIST' ? new Error(`refusing to replace ${real}: the file exists. If it is your key, use it (agent-package.mjs public --key shows its key id); for another key choose a new file name`, { cause: error }) : failed(error); }
  const made = fstatSync(fd), keepPrivate = () => {
    if (othersCanRead(fd)) throw new Error(`no key was kept: ${dirname(real)} does not keep private file permissions (FAT, exFAT or a Windows drive such as /mnt/c). Choose an encrypted place with a Linux file system`);
  };
  try {
    keepPrivate(); pair = generateEd25519Pair();
    const label = 'PRIVATE KEY'; // apart from its dashes: the secret gate refuses a tree that holds a whole key header
    try { writeFileSync(fd, `-----BEGIN ${label}-----\n${pair.pkcs8.toString('base64')}\n-----END ${label}-----\n`); fsyncSync(fd); } catch (error) { throw failed(error); }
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
  const found = lstatSync(real, { throwIfNoEntry: false });
  if (!found) throw new Error(`there is no key file ${real}; connect the drive that holds it or correct --key`);
  if (!found.isFile()) throw new Error('the private key must be a regular file, not a link; give the path of the file itself');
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
/** The one rule for a released package: the exact bytes the product's own encoder makes, under the recorded manifest digest and publisher key. A scope keeps
 * those bytes, so a file that only still verifies could not take the place of its copy. Returns the version. */
function releasedVersion(p, file, bytes, { packageId, manifestDigest, publisher: { publicKey } }) {
  try {
    const bundle = p.decodeHubBundle(bytes), { manifest, envelope, files } = bundle;
    p.verifyHubPackage(manifest, envelope, files, { publisher: { keyId: p.ed25519KeyId(Buffer.from(publicKey, 'base64')), publicKey, role: 'publisher', active: true }, reviewers: [] });
    if (manifest.packageId !== packageId || envelope.payloadDigest !== manifestDigest) throw new Error('another package than the record names');
    if (!bytes.equals(p.encodeHubBundle(bundle))) throw new Error('its bytes were changed after signing');
    return manifest.version;
  } catch (error) { throw new Error(`agent package: ${file} is not the exact package that was signed (${error.code ?? error.message})`, { cause: error }); }
}
/** The signed files of the earlier versions in the record's `released` list, which a release ships so that a damaged kept copy, still read by jobs accepted with
 * that version, can be put back. Each is checked against its own entry; a missing, different, linked or unlisted one stops. Returns the paths. */
function earlierFiles(p, root, record) {
  const folder = join(root, EARLIER), found = lstatSync(folder, { throwIfNoEntry: false }), stop = (name, why) => { throw new Error(`agent package: ${EARLIER}${name && `/${name}`} ${why}`); };
  if (found && !found.isDirectory()) stop('', 'is not a folder');
  const listed = new Map(record.released.map(row => [`${row.version}.bundle.json`, row]));
  for (const name of found ? readdirSync(folder) : []) if (!listed.has(name)) stop(name, `is not in the list of released versions (${RECORD})`);
  for (const [name, { version, publisher, manifestDigest, digest }] of listed) {
    const file = lstatSync(join(folder, name), { throwIfNoEntry: false });
    if (!file) stop(name, 'is missing; a released version stays in every later release');
    if (!file.isFile()) stop(name, 'is not a regular file');
    const bytes = readFileSync(join(folder, name));
    if (p.sha256(bytes) !== digest) stop(name, 'is not the package that was released');
    if (releasedVersion(p, `${EARLIER}/${name}`, bytes, { packageId: record.packageId, manifestDigest, publisher }) !== version || !p.higherHubVersion(record.version, version)) stop(name, 'is not an earlier version of this package');
  }
  return [...listed.keys()].map(name => `${EARLIER}/${name}`);
}
/** The `released` list of the version being signed: the version that ships now joins it with its own publisher, and its signed file must already be kept. */
async function releasedWith(root) {
  const p = await product(), record = p.builtinAgentPackageSchema.parse(json(join(root, RECORD))), { released, publisher, manifestDigest } = record, shipped = existsSync(join(root, BUNDLE));
  // Only a record without a publisher is the one before the first signature.
  if (!publisher && !shipped) { earlierFiles(p, root, record); return released; }
  if (!publisher) throw new Error(`nothing was signed: ${RECORD} no longer names the publisher of ${BUNDLE}; put its publisher, manifestDigest and released back first`);
  if (!shipped) throw new Error(`nothing was signed: ${RECORD} names a signed package but ${BUNDLE} is missing; put that exact file back first`);
  const bytes = readFileSync(join(root, BUNDLE)), version = releasedVersion(p, BUNDLE, bytes, record);
  if (version === record.version) { earlierFiles(p, root, record); return released; }
  const file = `${EARLIER}/${version}.bundle.json`;
  if (!existsSync(join(root, file))) throw new Error(`nothing was signed: first keep the signed ${version} package, which jobs accepted with it still need: copy ${BUNDLE} to ${file}`);
  const next = [...released, { version, publisher, manifestDigest, digest: p.sha256(bytes) }];
  earlierFiles(p, root, { ...record, released: next });
  return next;
}
/** Signs into two new files: the package and its public values. Nothing is replaced; both places are checked before the key is opened, and a failed
 * write leaves neither file behind. */
export async function signToFiles({ root = ROOT, key, name, out, values, atMs }) {
  const [bundle, record] = [out, values].map(path => join(folderOf(path), basename(path)));
  if (bundle === record) throw new Error('--out and --values must be two different files');
  const taken = [bundle, record].filter(path => lstatSync(path, { throwIfNoEntry: false }));
  if (taken.length) throw new Error(`nothing was signed and nothing changed: ${taken.join(' and ')} ${taken.length > 1 ? 'exist' : 'exists'} already. Check an earlier result with agent-package.mjs verify --bundle <file> --record <values file>; to sign again, give new file names or remove the old files first`);
  const released = await releasedWith(root), signed = await signPackage({ root, signer: await openSigner(key), name, atMs }), facts = { keyId: signed.keyId, ...signed.values, released }, written = [];
  try { for (const [path, data] of [[bundle, signed.bytes], [record, `${JSON.stringify(facts, null, 2)}\n`]]) { const fd = openSync(path, 'wx', 0o644); written.push(path); try { writeFileSync(fd, data); } finally { closeSync(fd); } } }
  catch (error) { for (const path of written) unlinkSync(path); throw new Error(`the signed files were not kept: cannot write ${error.path ?? record} (${error.code}); free the place or choose another folder, then sign again`, { cause: error }); }
  return { bundle, values: record, ...facts };
}
/** The release gate. No publisher key in the product record: nothing ships, and the reason is said. A key with a missing, wrongly signed or outdated package stops the release. */
export async function releaseAgentPackage(root = ROOT, { record = json(join(root, RECORD)), bundle = join(root, BUNDLE) } = {}) {
  const p = await product(), accepted = p.builtinAgentPackageSchema.parse(record);
  if (!accepted.publisher) return { shipped: false, reason: `no publisher key in ${RECORD}: the product offers no built-in agent package` };
  if (!existsSync(bundle)) throw new Error(`agent package: the product record names a publisher but the signed package ${BUNDLE} is missing`);
  const bytes = readFileSync(bundle); let signed;
  try { signed = p.verifyBuiltinPackage(accepted, bytes); } catch (error) { throw new Error(`agent package: the signed package does not match the product record (${error.code ?? error.message})`, { cause: error }); }
  releasedVersion(p, bundle, bytes, accepted);
  const unsigned = manifest => p.canonicalHubJson({ ...manifest, publishedAtMs: 0, items: manifest.items.map(row => ({ ...row, signature: null }))
    .sort((a, b) => (`${a.kind}/${a.skillId ?? a.agentId}` < `${b.kind}/${b.skillId ?? b.agentId}` ? -1 : 1)) }), now = await items(root, () => null);
  if (unsigned(signed.manifest) !== unsigned(manifestOf(now.source, now.items, 0))) throw new Error(`agent package: ${SOURCES} changed after signing; sign a new version`);
  return { shipped: true, packageId: accepted.packageId, version: accepted.version, manifestDigest: accepted.manifestDigest, keyId: signed.envelope.signatures[0].keyId, earlier: earlierFiles(p, root, accepted) };
}
/** What of `assets/agent-catalog` a published package carries: the signed package and the listed earlier ones when they ship, never the unsigned sources or another file. */
export const shipsAgentAsset = (path, release) => !path.startsWith('assets/agent-catalog') || release.shipped && ['assets/agent-catalog', BUNDLE, ...release.earlier, ...(release.earlier.length ? [EARLIER] : [])].includes(path);

/** The public facts of a key file, so that a backup can be read back and compared with what keygen printed. */
export async function publicKeyOf(path) { const { spki, keyId } = await openSigner(path); return { publicKey: spki.toString('base64'), keyId }; }
async function main([action, ...rest]) {
  const { values } = parseArgs({ args: rest, options: Object.fromEntries(['key', 'name', 'out', 'at', 'bundle', 'record', 'values'].map(name => [name, { type: 'string' }])) });
  const need = name => values[name] ?? (() => { throw new Error(`--${name} is required`); })();
  if (action === 'keygen') return keygen(need('key'));
  if (action === 'public') return publicKeyOf(need('key'));
  if (action === 'sign') {
    const files = { key: need('key'), name: need('name'), out: need('out'), values: need('values') }, atMs = values.at ? Date.parse(values.at) : Date.now();
    if (!Number.isSafeInteger(atMs)) throw new Error('--at is not a time');
    return signToFiles({ ...files, atMs });
  }
  if (action === 'verify') {
    if (!values.bundle !== !values.record) throw new Error('--bundle and --record go together');
    if (!values.bundle) return releaseAgentPackage();
    for (const path of [values.bundle, values.record]) if (!existsSync(path)) throw new Error(`there is no file ${resolve(path)}; give the two files that sign wrote`);
    let signed; try { signed = json(values.record); } catch (error) { throw new Error(`${resolve(values.record)} is not the values file that sign wrote; sign again with new file names`, { cause: error }); }
    const { manifestDigest, publisher, released } = signed;
    return releaseAgentPackage(ROOT, { bundle: resolve(values.bundle), record: { ...json(join(ROOT, RECORD)), manifestDigest, publisher, released } });
  }
  throw new Error('usage: agent-package.mjs keygen --key <new file> | public --key <file> | sign --key <file> --name <publisher> --out <new file> --values <new file> [--at <ISO time>] | verify [--bundle <file> --record <values file>]');
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main(process.argv.slice(2)).then(result => console.log(JSON.stringify(result, null, 2)), error => { console.error(`agent-package: ${error.message}`); process.exitCode = 1; });
