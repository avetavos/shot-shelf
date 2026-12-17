const test = require('node:test');
const assert = require('node:assert/strict');
const { asFolder, normalizeConfig, formatBytes, baseName, shottrCanEdit, editedKey, mimeOf, s3Complete, s3 } = require('../src/providers');

test('asFolder gives "" or exactly one trailing slash', () => {
  assert.equal(asFolder(''), '');
  assert.equal(asFolder('shottr'), 'shottr/');
  assert.equal(asFolder('shottr//'), 'shottr/');
});

test('normalizeConfig trims, coerces junk, and normalizes the root folder', () => {
  const c = normalizeConfig({ s3: { accessKey: ' AK ', bucket: 42, prefix: ' /shottr ' } });
  assert.deepEqual(c.s3, { accessKey: 'AK', secretKey: '', bucket: '42', region: '', prefix: 'shottr/', endpoint: '' });
  assert.equal(normalizeConfig(null).s3.prefix, '');
});

test('s3Complete needs key, secret, bucket and region', () => {
  assert.equal(s3Complete({ accessKey: 'a', secretKey: 's', bucket: 'b', region: 'r' }), true);
  assert.equal(s3Complete({ accessKey: 'a', secretKey: 's', bucket: '', region: 'r' }), false);
});

test('formatBytes and baseName', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(141386), '138.1 KB');
  assert.equal(baseName('a/b/c.png'), 'c.png');
  assert.equal(baseName('a/b/'), 'b');
});

test('s3.list splits one folder level into subfolders and files across pages', async () => {
  const pages = [
    { CommonPrefixes: [{ Prefix: 'shottr/zeta/' }], Contents: [{ Key: 'shottr/', Size: 0 }, { Key: 'shottr/old.png', Size: 10, LastModified: new Date('2026-01-01T00:00:00Z') }], NextContinuationToken: 't' },
    { CommonPrefixes: [{ Prefix: 'shottr/alpha/' }], Contents: [{ Key: 'shottr/new.png', Size: 2048, LastModified: new Date('2026-12-17T00:00:00Z') }] },
  ];
  const sent = [];
  const c = { accessKey: 'a', secretKey: 's', bucket: 'shots-bkt', region: 'ap-southeast-1' };
  const { S3Client } = require('@aws-sdk/client-s3');
  const real = new S3Client({ region: c.region, credentials: { accessKeyId: 'a', secretAccessKey: 's' } });
  real.send = async (cmd) => { sent.push(cmd.input); return pages[sent.length - 1]; }; // keep the real signer for presigning, fake only the network
  const r = await s3.list(c, 'shottr/', real);
  assert.equal(sent[0].Delimiter, '/');
  assert.equal(sent[0].Prefix, 'shottr/');
  assert.equal(sent[1].ContinuationToken, 't');
  assert.deepEqual(r.folders, [{ prefix: 'shottr/alpha/', name: 'alpha' }, { prefix: 'shottr/zeta/', name: 'zeta' }]);
  assert.deepEqual(r.shots.map((s) => s.name), ['new.png', 'old.png']);
  assert.equal(r.shots[0].detail, '2.0 KB');
  assert.match(r.shots[0].link, /^https:\/\/shots-bkt\.s3\.ap-southeast-1\.amazonaws\.com\/shottr\/new\.png\?.*X-Amz-Signature=/);
});

test('editedKey sits next to the original as a timestamped PNG', () => {
  const at = new Date('2026-12-17T06:31:05Z');
  assert.equal(editedKey('shottr/mac/SCR-1.jpg', at), 'shottr/mac/SCR-1-edited-20261217-063105.png');
  assert.equal(editedKey('noext', at), 'noext-edited-20261217-063105.png');
  assert.equal(editedKey('a.b/c', at), 'a.b/c-edited-20261217-063105.png');
  assert.equal(editedKey('x/anim.gif', at, 'gif'), 'x/anim-edited-20261217-063105.gif');
});

test('shottrCanEdit matches the types Shottr registers for', () => {
  assert.deepEqual(['a.png', 'b.JPG', 'c.jpeg', 'd.gif', 'e.webp', 'f.txt'].map(shottrCanEdit), [true, true, true, true, false, false]);
});

test('mimeOf maps image extensions', () => {
  assert.deepEqual(['a.PNG', 'b.jpg', 'c.jpeg', 'd.gif', 'e.webp'].map(mimeOf),
    ['image/png', 'image/jpeg', 'image/jpeg', 'image/gif', 'application/octet-stream']);
});
