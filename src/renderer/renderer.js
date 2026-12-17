const api = window.shelf;
const $ = (selector) => document.querySelector(selector);
const preview = document.querySelector('#preview');
const S3_FIELDS = ['accessKey', 'secretKey', 'bucket', 'region', 'prefix', 'endpoint'];

let folder = ''; // '' means the configured root folder
let shots = []; // images in the current folder, in grid order (for preview ← →)
let previewed = null; // the shot shown in the preview (an object, so list changes can't retarget it)
const EDITABLE = /\.(png|jpe?g|gif)$/i; // mirrors shottrCanEdit in providers.js
let loadSeq = 0;

/** Build an element; children are strings or nodes. Data only ever goes in via textContent/attributes. */
function h(tag, props = {}, ...children) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children);
  return el;
}

// ipcRenderer.invoke wraps main-process errors in "Error invoking remote method '…': Error: …".
const cleanError = (e) => String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');

function setStatus(text, isError = false) {
  $('#status').textContent = text;
  $('#status').classList.toggle('error', isError);
}

function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  // Re-show as a popover so it lands in the top layer, above an open modal dialog.
  if (el.matches(':popover-open')) el.hidePopover();
  el.showPopover();
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    el.classList.remove('show');
    el.hidePopover();
  }, 1800);
}

function setCount(folders, files) {
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  $('#count').textContent = files == null ? '' : [folders ? plural(folders, 'folder') : '', plural(files, 'image')]
    .filter(Boolean).join(' · ');
}

function go(target) {
  folder = target;
  reload();
}

/** Breadcrumbs from the root down to the current folder. */
function renderCrumbs(root, current) {
  const parts = current.slice(root.length).split('/').filter(Boolean);
  const crumbs = [{ label: root ? root.replace(/\/$/, '') : 'Bucket', prefix: root }];
  parts.forEach((p, i) => crumbs.push({ label: p, prefix: root + parts.slice(0, i + 1).join('/') + '/' }));
  $('#crumbs').replaceChildren(...crumbs.flatMap((c, i) => {
    const last = i === crumbs.length - 1;
    const el = last
      ? h('span', { className: 'crumb current', textContent: c.label, ariaCurrent: 'location' })
      : h('button', { type: 'button', className: 'crumb', textContent: c.label, onclick: () => go(c.prefix) });
    return i ? [h('span', { className: 'sep', textContent: '/', ariaHidden: 'true' }), el] : [el];
  }));
}

function folderCard(f) {
  return h('button', { type: 'button', className: 'card folder', onclick: () => go(f.prefix), title: f.prefix },
    h('span', { className: 'folder-icon', ariaHidden: 'true', textContent: '📁' }),
    h('span', { className: 'folder-name', textContent: f.name }));
}

async function editInShottr(shot, button) {
  button.disabled = true;
  try {
    await api.edit(shot.id);
    toast('Opened in Shottr');
  } catch (e) {
    toast(`Couldn't open in Shottr: ${cleanError(e)}`);
  } finally {
    button.disabled = !EDITABLE.test(button === $('#pv-edit') ? previewed?.id ?? '' : shot.id);
  }
}

// Icon paths adapted from Feather Icons (MIT), 24×24 stroke icons.
const ICONS = {
  edit: ['M12 20h9', 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z'],
  copy: ['M11 9h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2Z',
    'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'],
  link: ['M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71',
    'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71'],
  trash: ['M3 6h18', 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2'],
};

function iconButton(name, label, props = {}) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ICONS[name]) {
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return h('button', { type: 'button', className: 'icon-btn', title: label, ariaLabel: label, ...props }, svg);
}

async function copyImage(shot, button) {
  button.disabled = true;
  try {
    await api.copyImage(shot.id);
    toast('Image copied');
  } catch (e) {
    toast(`Couldn't copy image: ${cleanError(e)}`);
  } finally {
    button.disabled = false;
  }
}

async function copyLink(shot) {
  await api.copyLink(shot.link);
  toast('Link copied');
}

function shotCard(shot) {
  const img = h('img', { src: shot.link, alt: '', loading: 'lazy' });
  img.addEventListener('error', () => img.classList.add('broken'));
  const when = shot.date ? new Date(shot.date).toLocaleString() : null;

  const thumb = h('button', { type: 'button', className: 'thumb', ariaLabel: `Preview ${shot.name}`,
    onclick: () => openPreview(shot) }, img);
  const edit = iconButton('edit', 'Edit in Shottr', {
    disabled: !EDITABLE.test(shot.id), onclick: () => editInShottr(shot, edit) });
  const copyImg = iconButton('copy', 'Copy image', { onclick: () => copyImage(shot, copyImg) });
  const copy = iconButton('link', 'Copy link (valid up to 7 days from when this folder was loaded)', {
    onclick: () => copyLink(shot) });
  const del = iconButton('trash', 'Delete', { className: 'icon-btn danger' });
  const el = h('article', { className: 'card' },
    thumb,
    h('h2', { textContent: shot.name, title: shot.id }),
    h('p', { className: 'meta', textContent: [when, shot.detail].filter(Boolean).join(' · ') }),
    h('div', { className: 'card-actions' }, edit, copyImg, copy, h('span', { className: 'spacer' }), del));

  del.addEventListener('click', async () => {
    del.disabled = true;
    try {
      if (await api.remove({ id: shot.id })) {
        const onScreen = el.isConnected; // the user may have navigated away meanwhile
        el.remove();
        shots = shots.filter((s) => s !== shot);
        if (previewed === shot) preview.close();
        toast(`Deleted ${shot.name}`);
        if (onScreen && !$('#grid').children.length) setStatus('This folder is empty.');
      }
    } catch (e) {
      setStatus(`Couldn't delete ${shot.name}: ${cleanError(e)}`, true);
    } finally {
      del.disabled = false;
    }
  });
  return el;
}

async function reload() {
  const seq = ++loadSeq;
  $('#refresh').disabled = true;
  shots = [];
  preview.close(); // its image may not exist in the new list
  $('#grid').replaceChildren(); // stale cards must not stay clickable while another folder loads
  setCount(null);
  setStatus('Loading…');
  try {
    const result = await api.list(folder);
    if (seq !== loadSeq) return; // a newer load superseded this one
    if (result === null) {
      $('#crumbs').replaceChildren();
      setStatus("S3 isn't set up yet. Open Settings to add it.");
      return;
    }
    folder = result.folder;
    renderCrumbs(result.root, result.folder);
    shots = result.shots;
    $('#grid').replaceChildren(...result.folders.map(folderCard), ...result.shots.map(shotCard));
    setCount(result.folders.length, result.shots.length);
    setStatus(result.folders.length || result.shots.length ? '' : 'This folder is empty.');
  } catch (e) {
    if (seq !== loadSeq) return;
    setStatus(`Couldn't load: ${cleanError(e)}`, true);
  } finally {
    if (seq === loadSeq) $('#refresh').disabled = false;
  }
}

$('#refresh').addEventListener('click', reload);
document.addEventListener('keydown', (e) => {
  if (e.metaKey && e.key === 'r') {
    e.preventDefault();
    if (!$('#refresh').disabled) reload();
  }
});

// ---- preview ----

function openPreview(shot) {
  const i = shots.indexOf(shot);
  if (i < 0) return;
  previewed = shot;
  $('#preview-img').src = shot.link;
  $('#preview-img').alt = shot.name;
  $('#preview-name').textContent = `${shot.name}  (${i + 1} / ${shots.length})`;
  $('#pv-edit').disabled = !EDITABLE.test(shot.id);
  $('#pv-prev').disabled = i === 0;
  $('#pv-next').disabled = i === shots.length - 1;
  if (!preview.open) preview.showModal();
}

const step = (d) => openPreview(shots[shots.indexOf(previewed) + d]);
$('#pv-prev').addEventListener('click', () => step(-1));
$('#pv-next').addEventListener('click', () => step(1));
$('#pv-edit').addEventListener('click', () => editInShottr(previewed, $('#pv-edit')));
$('#pv-copy').addEventListener('click', () => copyLink(previewed));
$('#pv-copy-image').addEventListener('click', () => copyImage(previewed, $('#pv-copy-image')));
$('#pv-open').addEventListener('click', () => api.openLink(previewed.link));
$('#pv-close').addEventListener('click', () => preview.close());
preview.addEventListener('close', () => {
  previewed = null;
  $('#preview-img').removeAttribute('src');
});
// On document, not the dialog: focus falls to <body> when ‹/› becomes disabled at either end.
document.addEventListener('keydown', (e) => {
  if (!preview.open) return;
  if (e.key === 'ArrowLeft') step(-1);
  if (e.key === 'ArrowRight') step(1);
});

// ---- settings ----

const form = $('#settings-form');

async function openSettings() {
  const config = await api.getConfig();
  for (const k of S3_FIELDS) form.elements[k].value = config.s3[k];
  $('#settings-error').textContent = '';
  $('#settings').showModal();
}

$('#open-settings').addEventListener('click', openSettings);
$('#cancel-settings').addEventListener('click', () => $('#settings').close());
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const saveButton = form.querySelector('[type=submit]');
  saveButton.disabled = true;
  try {
    await api.saveConfig({ s3: Object.fromEntries(S3_FIELDS.map((k) => [k, form.elements[k].value])) });
    $('#settings').close();
    go(''); // root may have changed
  } catch (err) {
    $('#settings-error').textContent = cleanError(err);
  } finally {
    saveButton.disabled = false;
  }
});

reload();
