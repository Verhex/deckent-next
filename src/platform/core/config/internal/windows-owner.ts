import { execFile } from 'node:child_process';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { HOST_LIMITS_REGISTRY } from '#platform/core/common/index.js';
import { ErrorRegistry } from '#platform/core/errors/index.js';

// Node reports uid 0 for every Windows file. Compare the actual owner SID with
// the user and the token's default owner (also covers elevated creation).
const check = `
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$section = [Security.AccessControl.AccessControlSections]::Owner
function Assert-Owner($acl) {
  $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier])
  if (!$owner.Equals($identity.User) -and !$owner.Equals($identity.Owner)) { exit 1 }
}
Assert-Owner ([IO.Directory]::GetAccessControl($env:DECKENT_PARENT, $section))
if ($env:DECKENT_FILE) { Assert-Owner ([IO.File]::GetAccessControl($env:DECKENT_FILE, $section)) }
`;
export async function assertWindowsOwner(path: string, exists: boolean) {
  const root = process.env['SystemRoot'];
  if (!root || !isAbsolute(root)) throw ErrorRegistry.createError('CONFIG_READ_IO_HOLD');
  const directory = join(root, 'System32');
  await promisify(execFile)(join(directory, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', check], {
      windowsHide: true, cwd: directory, timeout: HOST_LIMITS_REGISTRY.windowsConfigOwnerTimeoutMs, maxBuffer: HOST_LIMITS_REGISTRY.serviceManagerQueryOutputBytes,
      env: { SystemRoot: root, DECKENT_PARENT: dirname(resolve(path)), DECKENT_FILE: exists ? resolve(path) : '' },
    });
}
