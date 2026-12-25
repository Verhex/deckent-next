import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { currentShards, validateShards } from './ci-test-plan.mjs';
const root = process.cwd();
const inventory = JSON.parse(readFileSync('.pack/ci-inventory.json', 'utf8')).map(row => relative(root, row.file).replaceAll('\\', '/'));
const receiptRoot = process.argv[2];
if (!receiptRoot) throw new Error('Receipt directory required');
const receipts = currentShards(readdirSync(receiptRoot), process.env.PREPARE_ATTEMPT, process.env.GITHUB_RUN_ATTEMPT).map(({ name, index, attempt }) => {
  const receipt = JSON.parse(readFileSync(join(receiptRoot, name, 'receipt.json'), 'utf8'));
  if (receipt.index !== index || receipt.attempt !== String(attempt)) throw new Error(`Shard identity mismatch: ${name}`);
  return receipt;
});
const result = validateShards(inventory, receipts, { sha: process.env.GITHUB_SHA, node: process.versions.node.split('.')[0],
  runId: process.env.GITHUB_RUN_ID });
console.log(`Whole-suite evidence: ${JSON.stringify(result)}`);
