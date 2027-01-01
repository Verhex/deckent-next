import { expect, it } from 'vitest';
import { decisionPreview, redactForRecord, snapshotKnownSecrets } from '#platform/index.js';
it('a command stays readable with a saved secret and without secret-like text', () => {
  const known = snapshotKnownSecrets([{ name: 'TOKEN', value: 'abcdef-123456' }]), options = { known, redact: (text: string) => redactForRecord(text, known) };
  expect(decisionPreview('deploy abcdef-123456 && touch second.txt', options)).toBe('deploy ‹secret:TOKEN› && touch second.txt');
  expect(decisionPreview('API_KEY=$KEY npm test', options)).toBe('API_KEY=$KEY npm test');
  expect(decisionPreview('password= touch second.txt', options)).toBe('');
});
