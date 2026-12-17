// S3 logic, kept free of Electron so it can be tested with plain `node --test`.
const { S3Client, paginateListObjectsV2, GetObjectCommand, PutObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const LINK_LIFETIME = 7 * 24 * 3600; // SigV4 maximum

const EMPTY_CONFIG = {
  s3: { accessKey: '', secretKey: '', bucket: '', region: 'ap-southeast-1', prefix: '', endpoint: '' },
};

/** A folder prefix is '' (bucket root) or ends with exactly one '/'. */
const asFolder = (p) => (p ? `${p.replace(/\/+$/, '')}/` : '');

/** Config arrives from the renderer: coerce every field, trim pasted whitespace. */
function normalizeConfig(input) {
  const s3 = input?.s3 ?? {};
  const t = (v) => String(v ?? '').trim();
  return {
    s3: {
      accessKey: t(s3.accessKey),
      secretKey: t(s3.secretKey),
      bucket: t(s3.bucket),
      region: t(s3.region),
      prefix: asFolder(t(s3.prefix).replace(/^\/+/, '')),
      endpoint: t(s3.endpoint),
    },
  };
}

function formatBytes(n) {
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${i ? n.toFixed(1) : n} ${units[i]}`;
}

/** The last path segment: 'a/b/c.png' → 'c.png', 'a/b/' → 'b'. */
const baseName = (key) => key.replace(/\/$/, '').split('/').pop();

/** Shottr registers as an editor for exactly these types (its Info.plist CFBundleDocumentTypes). */
const shottrCanEdit = (key) => /\.(png|jpe?g|gif)$/i.test(key);

/** 'a/shot.jpg' → 'a/shot-edited-20261217-063100.png' (UTC stamp; ext is the edited image's format). */
function editedKey(key, date = new Date(), ext = 'png') {
  const stamp = date.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  return `${key.replace(/\.[^./]+$/, '')}-edited-${stamp}.${ext}`;
}

const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif' };
const mimeOf = (name) => MIME[name.split('.').pop().toLowerCase()] ?? 'application/octet-stream';

const s3Complete = (c) => Boolean(c?.accessKey && c.secretKey && c.bucket && c.region);

function s3Client(c) {
  return new S3Client({
    region: c.region,
    credentials: { accessKeyId: c.accessKey, secretAccessKey: c.secretKey },
    ...(c.endpoint ? { endpoint: c.endpoint, forcePathStyle: true } : {}),
  });
}

const s3 = {
  /** One folder level: its subfolders and the files directly inside it. */
  async list(c, folder, client = s3Client(c)) {
    const folders = [];
    const shots = [];
    const pages = paginateListObjectsV2({ client }, { Bucket: c.bucket, Prefix: folder || undefined, Delimiter: '/' });
    for await (const page of pages) {
      for (const p of page.CommonPrefixes ?? []) folders.push({ prefix: p.Prefix, name: baseName(p.Prefix) });
      for (const o of page.Contents ?? []) {
        if (o.Key === folder || o.Key.endsWith('/')) continue; // folder placeholder objects
        const link = await getSignedUrl(client, new GetObjectCommand({ Bucket: c.bucket, Key: o.Key }), {
          expiresIn: LINK_LIFETIME,
        });
        shots.push({
          id: o.Key,
          name: baseName(o.Key),
          date: o.LastModified ? o.LastModified.toISOString() : null,
          link,
          detail: formatBytes(o.Size ?? 0),
        });
      }
    }
    folders.sort((a, b) => a.name.localeCompare(b.name));
    shots.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
    return { folders, shots };
  },

  async download(c, key) {
    const res = await s3Client(c).send(new GetObjectCommand({ Bucket: c.bucket, Key: key }));
    return Buffer.from(await res.Body.transformToByteArray());
  },

  async upload(c, key, body, contentType) {
    await s3Client(c).send(new PutObjectCommand({ Bucket: c.bucket, Key: key, Body: body, ContentType: contentType }));
  },

  async delete(c, key) {
    await s3Client(c).send(new DeleteObjectCommand({ Bucket: c.bucket, Key: key }));
  },
};

module.exports = { EMPTY_CONFIG, LINK_LIFETIME, asFolder, normalizeConfig, formatBytes, baseName, shottrCanEdit, editedKey, mimeOf, s3Complete, s3 };
