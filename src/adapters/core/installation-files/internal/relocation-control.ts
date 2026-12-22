import { realpath } from 'node:fs/promises';
import os from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { InstallationIdentityChoice } from '#domain/index.js';
import { InstallationIdentityError, relocationControl } from '#engine/index.js';
import { productResourcePath, sha256, type ProductLayout } from '#platform/index.js';
import { readPrivateInstallationBytes } from './publication.js';
import format from './relocation-v1.json' with { type: 'json' };

async function document(root: string, file: string) {
  const bytes = await readPrivateInstallationBytes({ root, path: join(root, file), maxBytes: format.maxBytes });
  if (!bytes) return null;
  const value: unknown = JSON.parse(bytes.toString('utf8'));
  // The compact UTF-8 wire form also excludes duplicate keys and replacement decoding.
  if (!bytes.equals(Buffer.from(JSON.stringify(value)))) throw new InstallationIdentityError('INSTALLATION_RELOCATION_CONTROL_INVALID');
  return { value, digest: sha256(bytes) };
}

export async function readControl(layout: ProductLayout, record: { installationId: string; relocationControlSha256?: string }, choice?: InstallationIdentityChoice) {
  const doc = await document(productResourcePath(layout, 'installationIdentity'), format.controlFile)
    .catch(() => { throw new InstallationIdentityError('INSTALLATION_RELOCATION_CONTROL_INVALID'); });
  return relocationControl(record.installationId, record.relocationControlSha256, doc?.digest ?? null, doc?.value, choice);
}

export async function readMovePermission(installationId: string, root: string, projectRoot: string) {
  try {
    const home = os.userInfo().homedir, directory = join(home, format.permissionDirectory);
    const separate = (path: string) => relative(path, directory).startsWith('..' + sep) && relative(directory, path).startsWith('..' + sep);
    if (!isAbsolute(home) || !separate(root) || !separate(await realpath(projectRoot))) return null;
    // Only a completed private lookup can establish absence. Unsafe or unreadable stays unknown.
    const doc = await document(home, join(format.permissionDirectory, installationId + '.json'));
    return doc ?? 'missing' as const;
  } catch { return null; }
}
