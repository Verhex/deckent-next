// Assemble examples at runtime so the file gate still treats a literal fixture as a finding.
export const localePath = 'locales/' + ['sk', 'SK'].join('-') + '.json';
export const ordinaryWork = [
  'Fix token === null and const token = readToken(req). Check apiKey = config.apiKey.',
  'secret=true ve nextPageToken = response.next satırlarını incele.',
  'Check ' + localePath + ' and ' + ['package', 'token'].map(name => 'npm_' + name).join(', ') + '.',
  'Örnek adresleri karşılaştır ' + ['password', 'changeme', '${DB_PASSWORD}'].map(value => 'postgres://user:' + value + '@localhost/db').join(', '),
  'Document the header ' + ['-----BEGIN', 'PRIVATE KEY-----'].join(' ') + ' and the sample ' + ['sk', 'ant', 'test'].join('-') + '.',
  'AWS belge örneği ' + 'AKIA' + 'IOSFODNN7EXAMPLE' + ' kullanılsın.',
].join(' ');
