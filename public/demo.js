// Demo UI: in-memory bearer token, local-only temporary preview, explicit "Save & link".
// No frameworks, no third-party dependencies, no automatic upload.
const state = {
  token: '',
  actor: null,
  entities: [],
  selectedEntityId: '',
  tempItems: [],
  seq: 0,
  busy: false,
};

const $ = (id) => document.getElementById(id);

function setStatus(text) { $('statusLine').textContent = text; }
function fmtSize(n) {
  const value = Number(n || 0);
  if (value >= 1048576) return `${(value / 1048576).toFixed(2)} MB`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${value} B`;
}
function extOf(name) {
  const match = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/);
  return match ? match[1] : '';
}
function isImage(file) {
  return /^image\//i.test(file.type || '') || ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'svg'].includes(extOf(file.name));
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (options.json !== undefined) {
    headers['content-type'] = 'application/json';
    options.body = JSON.stringify(options.json);
  }
  const response = await fetch(path, { ...options, headers, cache: 'no-store' });
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.ok === false) {
    throw new Error(payload?.error?.message || `HTTP ${response.status}`);
  }
  return payload?.data;
}

async function sha256Hex(buffer) {
  if (!globalThis.crypto?.subtle) return '';
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function connect() {
  state.token = $('tokenInput').value.trim();
  if (!state.token) { setStatus('Paste a bearer token first.'); return; }
  try {
    state.actor = await api('/api/me');
    $('tokenInput').value = '';
    await refreshAll();
    setStatus(`Connected as ${state.actor.name || state.actor.id} (${state.actor.isAdmin ? 'admin' : 'member'}).`);
  } catch (error) {
    state.token = '';
    state.actor = null;
    setStatus(`Connection failed: ${error.message}`);
  }
}

async function refreshAll() {
  if (!state.token) return;
  const entities = await api('/api/entities');
  state.entities = entities.entities || [];
  const select = $('entitySelect');
  select.innerHTML = `<option value="">Choose an entity</option>` + state.entities.map((e) => `<option value="${e.id}">${e.type}: ${e.name}</option>`).join('');
  if (state.selectedEntityId && state.entities.some((e) => e.id === state.selectedEntityId)) select.value = state.selectedEntityId;
  else state.selectedEntityId = '';
  await Promise.all([renderEntity(), renderAssets(), renderAudit()]);
  renderTempList();
}

async function renderEntity() {
  if (!state.selectedEntityId) { $('entityView').textContent = 'No entity selected.'; return; }
  try {
    const data = await api(`/api/entities/${encodeURIComponent(state.selectedEntityId)}`);
    const entity = data.entity;
    const lines = [`${entity.type}: ${entity.name}`, `Assets linked: ${entity.assetCount}`, `Cover fileUid: ${entity.coverFileUid || '—'}`];
    for (const asset of entity.assets || []) {
      lines.push(`  ${asset.isPrimary ? '[cover] ' : ''}${asset.fileName} · ${asset.sourceType} · ${asset.status}`);
    }
    $('entityView').textContent = lines.join('\n');
  } catch (error) {
    $('entityView').textContent = `Cannot read entity: ${error.message}`;
  }
}

async function renderAssets() {
  if (!state.token) return;
  const data = await api('/api/assets');
  const assets = data.assets || [];
  const box = $('assetList');
  box.innerHTML = '';
  if (!assets.length) { box.innerHTML = `<span class="muted">No assets visible to this token. Use Save &amp; link or link an indexed file via the API.</span>`; return; }
  for (const asset of assets.slice(0, 24)) {
    const item = document.createElement('div');
    item.className = 'asset-item';
    const thumb = document.createElement('span');
    thumb.className = 'asset-thumb';
    if (asset.mediaKind === 'IMAGE' && asset.status === 'ACTIVE') {
      try {
        const response = await fetch(`/api/assets/${encodeURIComponent(asset.fileUid)}/content`, { headers: { Authorization: `Bearer ${state.token}` } });
        if (response.ok) {
          const img = document.createElement('img');
          img.alt = asset.fileName;
          img.src = URL.createObjectURL(await response.blob());
          thumb.appendChild(img);
        } else thumb.textContent = 'IMG';
      } catch { thumb.textContent = 'IMG'; }
    } else {
      thumb.textContent = (extOf(asset.fileName) || 'file').slice(0, 4).toUpperCase();
    }
    const meta = document.createElement('span');
    meta.className = 'asset-meta';
    const name = document.createElement('strong');
    name.textContent = asset.fileName;
    const sub = document.createElement('span');
    sub.textContent = `${asset.sourceType} · ${asset.status} · ${fmtSize(asset.sizeBytes)} · fileUid ${asset.fileUid}`;
    meta.append(name, sub);
    item.append(thumb, meta);
    box.appendChild(item);
  }
}

async function renderAudit() {
  if (!state.token) return;
  try {
    const data = await api('/api/audit?limit=50');
    const lines = (data.records || []).map((row) => `${row.at}  ${row.action}  ${row.actorName || row.actorId || ''}  ${row.detail ? JSON.stringify(row.detail) : ''}`);
    $('auditView').textContent = lines.length ? lines.join('\n') : 'No audit events visible (admin sees all; members need an accessible entityId filter).';
  } catch (error) {
    $('auditView').textContent = `Audit unavailable: ${error.message}`;
  }
}

function releaseTemp() {
  for (const item of state.tempItems) { try { if (item.url) URL.revokeObjectURL(item.url); } catch { /* ignore */ } }
}

function addTempFiles(fileList) {
  const files = [...fileList].filter(Boolean);
  if (!files.length) return;
  for (const file of files) {
    const image = isImage(file);
    state.tempItems.push({
      id: `tmp-${Date.now()}-${++state.seq}`,
      file,
      name: file.name || `clipboard-${Date.now()}.png`,
      size: Number(file.size || 0),
      kind: image ? 'image' : 'file',
      ext: extOf(file.name) || (image ? 'png' : 'bin'),
      url: image ? URL.createObjectURL(file) : '',
    });
  }
  renderTempList();
}

function renderTempList() {
  const box = $('tempList');
  box.innerHTML = '';
  for (const item of state.tempItems) {
    const row = document.createElement('div');
    row.className = 'temp-item';
    const thumb = document.createElement('span');
    thumb.className = 'temp-thumb';
    if (item.kind === 'image') {
      const img = document.createElement('img');
      img.src = item.url;
      img.alt = item.name;
      thumb.appendChild(img);
    } else thumb.textContent = item.ext.slice(0, 4).toUpperCase();
    const meta = document.createElement('span');
    meta.className = 'temp-meta';
    const name = document.createElement('strong');
    name.textContent = item.name;
    const sub = document.createElement('span');
    sub.textContent = `${item.kind === 'image' ? 'image' : 'file'} · ${fmtSize(item.size)} · temporary (not uploaded)`;
    meta.append(name, sub);
    row.append(thumb, meta);
    box.appendChild(row);
  }
  const hasItems = state.tempItems.length > 0;
  $('cancelBtn').disabled = !hasItems || state.busy;
  $('saveBtn').disabled = !hasItems || !state.selectedEntityId || !state.token || state.busy;
  $('saveBtn').textContent = state.busy ? 'Saving…' : `Save & link (${state.tempItems.length})`;
}

function cancelTemp() {
  if (state.busy) return;
  releaseTemp();
  state.tempItems = [];
  $('progress').textContent = '';
  renderTempList();
}

async function saveAndLink() {
  if (state.busy || !state.tempItems.length || !state.selectedEntityId || !state.token) return;
  state.busy = true;
  renderTempList();
  const items = [...state.tempItems];
  const errors = [];
  let saved = 0;
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    $('progress').textContent = `Saving ${i + 1}/${items.length}: ${item.name}`;
    try {
      const buffer = await item.file.arrayBuffer();
      const digest = await sha256Hex(buffer);
      const params = new URLSearchParams({ entityId: state.selectedEntityId, fileName: item.name, makePrimary: i === 0 && item.kind === 'image' ? '1' : '0' });
      if (digest) params.set('sha256', digest);
      const data = await api(`/api/assets/import?${params.toString()}`, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: buffer,
      });
      saved += 1;
      if (data.reusedCopy) $('progress').textContent = `Reused existing copy for ${item.name}`;
    } catch (error) {
      errors.push(`${item.name}: ${error.message}`);
    }
  }
  state.busy = false;
  if (saved) {
    releaseTemp();
    state.tempItems = [];
    $('progress').textContent = `Saved ${saved} file(s)${errors.length ? `, ${errors.length} failed` : ''}.`;
    await refreshAll();
  } else {
    $('progress').textContent = errors.slice(0, 2).join('; ') || 'Save failed.';
  }
  if (errors.length) setStatus(`Some files failed: ${errors.slice(0, 2).join('; ')}`);
  renderTempList();
}

// Events
$('connectBtn').addEventListener('click', connect);
$('refreshBtn').addEventListener('click', () => refreshAll().catch((e) => setStatus(`Refresh failed: ${e.message}`)));
$('entitySelect').addEventListener('change', (event) => {
  state.selectedEntityId = event.target.value || '';
  renderTempList();
  renderEntity().catch(() => {});
});
$('dropZone').addEventListener('click', () => $('fileInput').click());
$('fileInput').addEventListener('change', (event) => { addTempFiles(event.target.files); event.target.value = ''; });
$('saveBtn').addEventListener('click', saveAndLink);
$('cancelBtn').addEventListener('click', cancelTemp);

let dragDepth = 0;
window.addEventListener('dragenter', (event) => { if ([...event.dataTransfer?.types || []].includes('Files')) { event.preventDefault(); dragDepth += 1; $('dropZone').classList.add('dragging'); } });
window.addEventListener('dragover', (event) => { if ([...event.dataTransfer?.types || []].includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; } });
window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('dropZone').classList.remove('dragging'); });
window.addEventListener('drop', (event) => {
  if (!event.dataTransfer?.files?.length) return;
  event.preventDefault();
  dragDepth = 0;
  $('dropZone').classList.remove('dragging');
  addTempFiles(event.dataTransfer.files);
});
window.addEventListener('paste', (event) => {
  const target = event.target;
  const tag = String(target?.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) return;
  const files = [...(event.clipboardData?.items || [])]
    .filter((item) => item.kind === 'file' && /^image\//i.test(item.type || ''))
    .map((item, index) => {
      const file = item.getAsFile();
      if (!file) return null;
      const ext = (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
      return new File([file], file.name && !/^image\./i.test(file.name) ? file.name : `clipboard-${Date.now()}-${index + 1}.${ext}`, { type: file.type || 'image/png', lastModified: Date.now() });
    })
    .filter(Boolean);
  if (!files.length) return;
  event.preventDefault();
  addTempFiles(files);
});
window.addEventListener('beforeunload', releaseTemp);
