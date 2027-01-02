import { readFileSync } from 'node:fs';
import { GitWorkingTreeDelivery } from '#adapters/index.js';

const { options, limits, plan, manifest, patch } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const writer = new GitWorkingTreeDelivery(options, limits);
const replace = writer.replace.bind(writer);
writer.replace = async (...args) => {
  await replace(...args);
  process.kill(process.pid, 'SIGKILL');
};
await writer.publish(plan, manifest, patch);
