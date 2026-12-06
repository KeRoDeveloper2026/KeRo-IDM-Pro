const API = 'http://127.0.0.1:47821';
const $ = (id) => document.getElementById(id);

let appState = {
  connected: false,
  jobs: [],
  settings: null,
  tools: null,
  toolInstall: null,
  selectedJobId: null,
  activeCategory: 'all',
  searchQuery: ''
};

async function apiGet(path) {
  const r = await fetch(`${API}${path}`);
  return await r.json();
}

async function apiPost(path, body = {}) {
  const r = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  return await r.json();
}

function formatEta(sec) {
  if (!sec || sec <= 0) return '—';
  if (sec < 60) return `متبقي ~${sec} ث`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `متبقي ~${m} د ${s} ث`;
}

function statusMeta(j) {
  if (j.status === 'done') return { text: 'اكتمل ✓', cls: 'st-done' };
  if (j.status === 'paused') return { text: 'متوقف ⏸', cls: 'st-paused' };
  if (j.status === 'cancelled') return { text: 'ملغي', cls: 'st-err' };
  if (j.status === 'error') return { text: 'خطأ', cls: 'st-err' };
  return { text: 'جارٍ التحميل', cls: 'st-run' };
}

function getFilteredJobs() {
  const q = appState.searchQuery.trim().toLowerCase();
  return appState.jobs.filter((j) => {
    if (appState.activeCategory === 'running' && j.status !== 'running' && j.status !== 'paused') return false;
    if (appState.activeCategory === 'done' && j.status !== 'done') return false;
    if (!['all', 'running', 'done'].includes(appState.activeCategory) && j.category !== appState.activeCategory) return false;
    if (q) {
      const hay = `${j.title} ${j.quality_label} ${j.mode_label} ${j.engine_badge} ${j.stage}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function updateCounts() {
  const jobs = appState.jobs;
  $('cnt_all').textContent = jobs.length;
  $('cnt_running').textContent = jobs.filter((j) => j.status === 'running' || j.status === 'paused').length;
  $('cnt_done').textContent = jobs.filter((j) => j.status === 'done').length;
  for (const c of ['thechosen', 'video', 'audio', 'programs', 'compressed', 'documents']) {
    const el = $(`cnt_${c}`);
    if (el) el.textContent = jobs.filter((j) => j.category === c).length;
  }
}

function renderTable() {
  const tbody = $('jobsBody');
  const list = getFilteredJobs();

  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-row">لا توجد تحميلات في هذا التصنيف — اضغط «＋ إضافة رابط» أو استخدم الزر العائم فوق الفيديو في Chrome.</td></tr>';
    return;
  }

  const rowsHtml = list.map((j) => {
    const sel = j.job_id === appState.selectedJobId ? 'selected' : '';
    const st = statusMeta(j);
    const fillCls = j.status === 'paused' ? 'paused' : ((j.status === 'error' || j.status === 'cancelled') ? 'err' : '');
    const qTxt = [j.quality_label, j.mode_label].filter(Boolean).join(' · ') || '—';
    const szTxt = j.total_mb > 0 ? `${j.downloaded_mb} / ${j.total_mb} MB` : (j.downloaded_mb > 0 ? `${j.downloaded_mb} MB` : '—');
    const spdTxt = j.status === 'running' && j.speed_mbs > 0 ? `${j.speed_mbs} MB/s` : '—';
    return `<tr class="${sel}" data-id="${j.job_id}">
      <td title="${escapeHtml(j.title)}"><b>${escapeHtml(j.title)}</b></td>
      <td title="${escapeHtml(qTxt)}">${escapeHtml(qTxt)}</td>
      <td>${szTxt}</td>
      <td>
        <div class="cell-prog">
          <div class="mini-track"><div class="mini-fill ${fillCls}" style="width:${j.percent || 0}%"></div></div>
          <span style="min-width:34px;text-align:left;font-weight:700">${j.percent || 0}%</span>
        </div>
      </td>
      <td>${spdTxt}</td>
      <td>${escapeHtml(j.engine_badge || j.engine)}</td>
      <td class="${st.cls}" title="${escapeHtml(j.stage || '')}">${st.text}</td>
    </tr>`;
  }).join('');

  tbody.innerHTML = rowsHtml;

  tbody.querySelectorAll('tr[data-id]').forEach((tr) => {
    tr.addEventListener('click', () => {
      appState.selectedJobId = tr.dataset.id;
      renderTable();
      renderInspector();
    });
    tr.addEventListener('dblclick', () => {
      const job = appState.jobs.find((x) => x.job_id === tr.dataset.id);
      if (job?.status === 'done' && job.file_path) {
        apiPost('/api/open-file', { path: job.file_path });
      }
    });
  });
}

function renderInspector() {
  const focus = appState.jobs.find((j) => j.job_id === appState.selectedJobId)
    || appState.jobs.find((j) => j.status === 'running')
    || appState.jobs.find((j) => j.status === 'paused')
    || appState.jobs[0]
    || null;

  const barsBox = $('chunkBars');
  if (!focus) {
    $('inspTitle').textContent = 'KeRo IDM Pro جاهز — افتح أي فيديو في Chrome أو أضف رابطاً';
    $('inspStage').textContent = 'متصل بالمتصفح على المنفذ 127.0.0.1:47821';
    $('inspSize').textContent = '0 MB';
    $('inspSpeed').textContent = '0.00 MB/s';
    $('inspEta').textContent = '—';
    $('inspPct').textContent = '0%';
    $('inspMainFill').style.width = '0%';
    barsBox.innerHTML = Array.from({ length: 16 }, () => '<div class="c-slot"><div class="c-fill" style="width:0%"></div></div>').join('');
    return;
  }

  $('inspTitle').textContent = `${focus.title}${focus.quality_label ? ' · ' + focus.quality_label : ''}`;
  $('inspStage').textContent = focus.stage || '';
  $('inspSize').textContent = focus.total_mb > 0 ? `${focus.downloaded_mb} / ${focus.total_mb} MB` : `${focus.downloaded_mb || 0} MB`;
  $('inspSpeed').textContent = focus.status === 'running' ? `${focus.speed_mbs || 0} MB/s` : '—';
  $('inspEta').textContent = focus.status === 'running' ? formatEta(focus.eta_sec) : (focus.status === 'done' ? 'مكتمل ✓' : '—');
  $('inspPct').textContent = `${focus.percent || 0}%`;

  const fill = $('inspMainFill');
  fill.style.width = `${focus.percent || 0}%`;
  fill.classList.remove('paused', 'err');
  if (focus.status === 'paused') fill.classList.add('paused');
  if (focus.status === 'error' || focus.status === 'cancelled') fill.classList.add('err');

  const chunks = (focus.chunk_progress && focus.chunk_progress.length) ? focus.chunk_progress : [focus.percent || 0];
  barsBox.innerHTML = chunks
    .map((p) => `<div class="c-slot"><div class="c-fill" style="width:${Math.min(100, Math.max(0, p))}%"></div></div>`)
    .join('');
}

function renderTools(tools, inst) {
  if (!tools) return;
  const setBadge = (elId, ok) => {
    const el = $(elId);
    if (!el) return;
    el.textContent = ok ? '✓' : '✗';
    el.className = ok ? 'ok' : 'miss';
  };
  setBadge('emFf', tools.ffmpeg);
  setBadge('emNm', tools.nm3u8);
  setBadge('emYt', tools.ytdlp);

  $('tagFf').textContent = tools.ffmpeg ? 'مثبّت ✓' : 'غير مثبّت ✗';
  $('tagFf').className = `tag ${tools.ffmpeg ? 'ok' : 'miss'}`;
  $('pathFf').textContent = tools.ffmpeg_path || `${tools.bin_dir}\\ffmpeg.exe`;

  $('tagNm').textContent = tools.nm3u8 ? 'مثبّت ✓' : 'غير مثبّت ✗';
  $('tagNm').className = `tag ${tools.nm3u8 ? 'ok' : 'miss'}`;
  $('pathNm').textContent = tools.nm3u8_path || `${tools.bin_dir}\\N_m3u8DL-RE.exe`;

  $('tagYt').textContent = tools.ytdlp ? 'مثبّت ✓' : 'غير مثبّت ✗';
  $('tagYt').className = `tag ${tools.ytdlp ? 'ok' : 'miss'}`;
  $('pathYt').textContent = tools.ytdlp_path || `${tools.bin_dir}\\yt-dlp.exe`;

  if (inst && (inst.running || inst.last_message)) {
    $('toolProgBox').classList.remove('hidden');
    $('toolProgFill').style.width = `${inst.percent || 0}%`;
    $('toolProgTxt').textContent = inst.stage || inst.last_message || '';
    $('btnInstallEngines').disabled = Boolean(inst.running);
  }
}

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

async function pollStatus() {
  try {
    const data = await apiGet('/api/status');
    appState.connected = true;
    appState.jobs = data.jobs || [];
    appState.settings = data.settings || null;
    appState.tools = data.tools || null;
    appState.toolInstall = data.toolInstall || null;

    $('connStatus').classList.add('ok');
    $('connText').textContent = 'نواة Rust متصلة · 127.0.0.1:47821';
    if (appState.settings?.download_dir) {
      $('dlDirChip').textContent = appState.settings.download_dir;
    }

    updateCounts();
    renderTable();
    renderInspector();
    renderTools(appState.tools, appState.toolInstall);
  } catch (_) {
    appState.connected = false;
    $('connStatus').classList.remove('ok');
    $('connText').textContent = 'جارٍ إعادة الاتصال بنواة Rust...';
  }
}

function getTargetJobId() {
  if (appState.selectedJobId) return appState.selectedJobId;
  const active = appState.jobs.find((j) => j.status === 'running' || j.status === 'paused') || appState.jobs[0];
  return active ? active.job_id : null;
}

// Sidebar Category Switching
document.querySelectorAll('.sb-item').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.sb-item').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    appState.activeCategory = btn.dataset.cat;
    renderTable();
  });
});

$('searchInput').addEventListener('input', (e) => {
  appState.searchQuery = e.target.value || '';
  renderTable();
});

// Modals
function openModal(id) { $(id).classList.remove('hidden'); }
function closeModal(id) { $(id).classList.add('hidden'); }
document.querySelectorAll('[data-close]').forEach((b) => {
  b.addEventListener('click', () => closeModal(b.dataset.close));
});

$('btnAdd').addEventListener('click', () => {
  $('probeInfo').classList.add('hidden');
  openModal('modalAdd');
  $('addUrl').focus();
});

$('btnProbe').addEventListener('click', async () => {
  const url = ($('addUrl').value || '').trim();
  if (!url) return;
  $('probeInfo').classList.remove('hidden');
  $('probeInfo').textContent = 'جارٍ فحص الرابط...';
  try {
    const res = await apiPost('/api/probe', { url });
    if (res.filename && !$('addTitle').value) $('addTitle').value = res.filename;
    if (res.suggestedEngine) $('addEngine').value = res.suggestedEngine;
    const sz = res.sizeMB > 0 ? `الحجم: ${res.sizeMB} MB · ` : '';
    const rng = res.supportsRange ? 'يدعم التجزئة السريعة ✓' : 'رابط بث / مباشر';
    $('probeInfo').textContent = `${sz}${rng} · المحرك المقترح: ${res.suggestedEngine}`;
  } catch (_) {
    $('probeInfo').textContent = 'تعذر فحص الرابط — يمكنك بدء التحميل مباشرة.';
  }
});

$('btnStartAdd').addEventListener('click', async () => {
  const url = ($('addUrl').value || '').trim();
  if (!url || !/^https?:\/\//i.test(url)) {
    alert('أدخل رابط http أو https صالح أولاً.');
    return;
  }
  const title = ($('addTitle').value || '').trim();
  const engine = $('addEngine').value;
  const quality = $('addQuality').value;
  const threads = Number($('addThreads').value) || 16;

  await apiPost('/api/download', {
    url,
    title: title || null,
    filename_base: title || null,
    engine,
    threads,
    ytdlp_format: quality,
    quality_label: quality === 'best' ? '' : quality
  });
  $('addUrl').value = '';
  $('addTitle').value = '';
  closeModal('modalAdd');
  pollStatus();
});

$('btnResume').addEventListener('click', async () => {
  const id = getTargetJobId();
  if (id) { await apiPost('/api/resume', { job_id: id }); pollStatus(); }
});
$('btnPause').addEventListener('click', async () => {
  const id = getTargetJobId();
  if (id) { await apiPost('/api/pause', { job_id: id }); pollStatus(); }
});
$('btnPauseAll').addEventListener('click', async () => {
  await apiPost('/api/pause-all');
  pollStatus();
});
$('btnDelete').addEventListener('click', async () => {
  const id = getTargetJobId();
  if (id) {
    await apiPost('/api/delete', { job_id: id });
    if (appState.selectedJobId === id) appState.selectedJobId = null;
    pollStatus();
  }
});
$('btnClearDone').addEventListener('click', async () => {
  await apiPost('/api/clear-done');
  pollStatus();
});
$('btnFolder').addEventListener('click', async () => {
  const job = appState.jobs.find((j) => j.job_id === appState.selectedJobId);
  await apiPost('/api/open-folder', { path: job?.file_path || '' });
});

$('btnEngines').addEventListener('click', () => openModal('modalEngines'));
$('btnInstallEngines').addEventListener('click', async () => {
  await apiPost('/api/install-tools', { force: false });
  pollStatus();
});
$('btnOpenBin').addEventListener('click', () => apiPost('/api/open-bin'));

$('btnSettings').addEventListener('click', () => {
  if (appState.settings) {
    $('setDir').value = appState.settings.download_dir || '';
    $('setThreads').value = String(appState.settings.default_threads || 16);
    $('setSpeedLimit').value = String(appState.settings.speed_limit_kbps || 0);
    $('setAutoFolders').checked = Boolean(appState.settings.auto_category_folders);
    $('setAutoCatch').checked = Boolean(appState.settings.auto_catch_browser);
  }
  openModal('modalSettings');
});

$('btnSaveSettings').addEventListener('click', async () => {
  const updated = {
    ...(appState.settings || {}),
    download_dir: ($('setDir').value || '').trim(),
    default_threads: Number($('setThreads').value) || 16,
    max_concurrent_downloads: 3,
    speed_limit_kbps: Math.max(0, Number($('setSpeedLimit').value) || 0),
    auto_category_folders: $('setAutoFolders').checked,
    auto_catch_browser: $('setAutoCatch').checked,
    preferred_stream_engine: 'nm3u8'
  };
  await apiPost('/api/settings', updated);
  closeModal('modalSettings');
  pollStatus();
});

pollStatus();
setInterval(pollStatus, 650);
