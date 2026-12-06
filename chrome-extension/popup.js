const $ = (id) => document.getElementById(id);
let currentApp = { connected: false, activeJob: null };

function renderApp(app, autoCatch) {
  currentApp = app || { connected: false };
  if (typeof autoCatch === 'boolean') $('autoCatchChk').checked = autoCatch;

  const card = $('appCard');
  const pill = $('appPill');
  card.classList.remove('is-checking', 'is-ok', 'is-off');

  if (currentApp.connected) {
    card.classList.add('is-ok');
    pill.className = 'pill pill-ok';
    pill.textContent = 'متصل ✓';
    $('appTitle').textContent = '⚡ KeRo IDM Pro (Rust) متصل وجاهز';
    $('appSub').textContent = `الإصدار ${currentApp.version || '1.0.0'} · منفذ 127.0.0.1:47821`;
  } else {
    card.classList.add('is-off');
    pill.className = 'pill pill-warn';
    pill.textContent = 'غير مفتوح';
    $('appTitle').textContent = 'برنامج KeRo IDM Pro غير مفتوح حالياً';
    $('appSub').textContent = 'شغّل KeRo IDM Pro من سطح المكتب ثم اضغط ↻';
  }

  $('ffTag').className = `t-tag ${currentApp.ffmpeg ? 'ok' : 'miss'}`;
  $('ffTag').textContent = currentApp.ffmpeg ? 'مثبّت ✓' : 'غير مثبّت ✗';
  $('nmTag').className = `t-tag ${currentApp.nm3u8 ? 'ok' : 'miss'}`;
  $('nmTag').textContent = currentApp.nm3u8 ? 'مثبّت ✓' : 'غير مثبّت ✗';
  $('ytTag').className = `t-tag ${currentApp.ytdlp ? 'ok' : 'miss'}`;
  $('ytTag').textContent = currentApp.ytdlp ? 'مثبّت ✓' : 'غير مثبّت ✗';

  const job = currentApp.activeJob;
  const jc = $('jobCard');
  if (!job) { jc.classList.add('hidden'); return; }
  jc.classList.remove('hidden', 'is-paused', 'is-error', 'is-done');
  if (job.status === 'paused') jc.classList.add('is-paused');
  if (job.status === 'error' || job.status === 'cancelled') jc.classList.add('is-error');
  if (job.status === 'done') jc.classList.add('is-done');

  $('jobBadge').textContent = job.status === 'done' ? 'اكتمل ✓' : (job.status === 'paused' ? 'متوقف ⏸' : (job.status === 'error' ? 'توقف' : (job.mode_label || 'جارٍ التحميل')));
  $('jobEng').textContent = job.engine_badge || job.engine || '';
  $('jobTitle').textContent = `${job.title || ''}${job.quality_label ? ' · ' + job.quality_label : ''}`;
  $('jobPct').textContent = `${job.percent || 0}%`;
  $('jobBar').style.width = `${job.percent || 0}%`;
  $('jobStage').textContent = job.stage || '';
  $('jobSize').textContent = `${job.downloaded_mb || 0} MB`;
  $('jobSpeed').textContent = job.status === 'running' ? `${job.speed_mbs || 0} MB/s` : '—';

  $('pauseBtn').classList.toggle('hidden', job.status !== 'running');
  $('resumeBtn').classList.toggle('hidden', job.status !== 'paused');
  $('cancelBtn').classList.toggle('hidden', !(job.status === 'running' || job.status === 'paused'));
  $('openFileBtn').classList.toggle('hidden', job.status !== 'done');
}

async function refresh() {
  const r = await chrome.runtime.sendMessage({ type: 'PING_IDM_APP' }).catch(() => null);
  renderApp(r?.app || { connected: false }, r?.autoCatch);
}

chrome.runtime.onMessage.addListener((m) => { if (m?.type === 'IDM_STATE_UPDATE') renderApp(m.app); });
$('recheckBtn').addEventListener('click', refresh);
$('openDesktopBtn').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'IDM_CONTROL', action: 'show' }));
$('openFolderBtn').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'IDM_CONTROL', action: 'open_folder' }));
$('installToolsBtn').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'IDM_CONTROL', action: 'install_tools' });
  await chrome.runtime.sendMessage({ type: 'IDM_CONTROL', action: 'show' });
});
$('pauseBtn').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'IDM_CONTROL', action: 'pause' }));
$('resumeBtn').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'IDM_CONTROL', action: 'resume' }));
$('cancelBtn').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'IDM_CONTROL', action: 'cancel' }));
$('openFileBtn').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'IDM_CONTROL', action: 'open_folder', body: { path: currentApp?.activeJob?.file_path || '' } }));
$('autoCatchChk').addEventListener('change', () => chrome.runtime.sendMessage({ type: 'SET_AUTO_CATCH', enabled: $('autoCatchChk').checked }));
$('openRepairTool').addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('repair.html') }));
$('openOverlayBtn').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) await chrome.tabs.sendMessage(tab.id, { type: 'OPEN_FLOATING_PANEL' }).catch(() => {});
  window.close();
});
refresh();
