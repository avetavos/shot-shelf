<p align="center"><img src="build/icon.png" width="128" alt="Shottr Shelf icon"></p>

# Shottr Shelf

A small macOS desktop app to browse, preview, edit and clean up the screenshots that
[Shottr](https://shottr.cc) uploads to your own S3 bucket.

Shottr can upload every capture to S3, but it has no way to look back at what you uploaded.
Shottr Shelf is that missing shelf.

## Features

- **Folder browsing.** Walk the bucket one folder at a time, with breadcrumbs. Shottr puts each
  Mac's uploads in its own subfolder, so this view stays tidy. Newest images come first.
- **Preview.** Click a thumbnail for a large view, use ← → to step through the folder, and Esc to close.
- **Share.** Copy a presigned link (valid up to 7 days) or open the image in your browser. The
  bucket can stay private.
- **Delete.** Every delete asks you to confirm first.
- **Edit in Shottr.**
  1. The image opens in Shottr's own editor.
  2. When you're done, press ⌘C in Shottr (or ⌘S).
  3. Pick **Overwrite original** or **Save as new copy**. Shottr Shelf shows the image in the
     confirmation before it uploads anything.
- **Any S3-compatible storage.** Amazon S3, Cloudflare R2, Backblaze B2, MinIO and others.
- **Secrets stay local.** Credentials are encrypted with the macOS Keychain (Electron `safeStorage`)
  and never leave your Mac except to talk to your storage endpoint.

## Install

Download the latest `.dmg` from [Releases](https://github.com/avetavos/shottr-shelf/releases) and
drag **Shottr Shelf** into Applications. You need a Mac with Apple Silicon.

The app is ad-hoc signed but **not notarized**, so macOS blocks it the first time. To allow it, do
one of these:

- Open **System Settings → Privacy & Security** and click **Open Anyway**, or
- Run `xattr -dr com.apple.quarantine "/Applications/Shottr Shelf.app"`

## Setup

### 1. An S3 bucket and a scoped IAM user

Give Shottr Shelf (and Shottr) an IAM user that can only touch this one bucket. Replace `BUCKET`
with your bucket name:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": "s3:ListBucket", "Resource": "arn:aws:s3:::BUCKET" },
    { "Effect": "Allow", "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::BUCKET/*" }
  ]
}
```

Shottr only needs `s3:PutObject`. The other actions are for Shottr Shelf.

### 2. Shottr

In **Shottr → Settings → Upload**:

1. Choose **S3**.
2. Enter the access key, secret key, bucket and region.
3. Set a key prefix such as `shottr/`.

If the bucket is private, set **Link sharing** to *Don't Generate URL*. Shottr Shelf hands out
presigned links instead.

### 3. Shottr Shelf

Open **Settings** and enter the same values as in Shottr. The table below shows the fields that
differ:

| Field | What to enter |
|---|---|
| Root folder | Shottr's key prefix, e.g. `shottr/`. Shottr Shelf never lists or deletes anything outside it. Leave it empty to browse the whole bucket. |
| Endpoint | Leave empty for Amazon S3. For R2, B2 or MinIO, enter the endpoint URL (path-style addressing). |

## Things to know

- **Overwriting can't be undone** unless you turn on
  [S3 Versioning](https://docs.aws.amazon.com/AmazonS3/latest/userguide/Versioning.html) for the
  bucket.
- **Overwriting a JPEG re-encodes it** at quality 90.
- **GIFs can only be saved as a new copy.** An edit comes back as a still image, so it can't
  replace a GIF.
- **Links expire.** A copied link stays valid for up to 7 days from when the folder was loaded.

## Development

```sh
npm install
npm start        # run in development
npm test         # unit tests (node --test)
npm run dist     # build out/Shottr-Shelf-<version>-arm64.dmg and .zip
```

To regenerate the app icon after editing `build/icon.svg`, run `npx electron build/make-icon.js`.

### Project layout

| Path | Role |
|---|---|
| `src/main.js` | Main process. IPC handlers, root-folder guard, delete/edit/save flows. |
| `src/providers.js` | S3 logic, Electron-free so it can be tested on its own. |
| `src/config.js` | Encrypted settings file (`safeStorage`). |
| `src/preload.js` | The small API exposed to the page (`contextBridge`). |
| `src/renderer/` | The UI: plain HTML, CSS and JS. Sandboxed, with context isolation. |
| `build/` | Icon sources and the generated `.icns`. |

## Not affiliated with Shottr

Shottr Shelf is an independent project. It works with Shottr by opening images in it as a regular
macOS document editor.

## License

[MIT](LICENSE)
