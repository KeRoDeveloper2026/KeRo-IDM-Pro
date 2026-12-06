// KeRo Chosen Downloader v1.0.0 — Offline Zero-Copy MP4 Seek Repair Controller

const dropZone = document.getElementById('dropZone');
const fileInput = document.getElementById('fileInput');
const progressCard = document.getElementById('progressCard');
const progHead = document.getElementById('progHead');
const fileNameEl = document.getElementById('fileName');
const fileSizeEl = document.getElementById('fileSize');
const pctBadge = document.getElementById('pctBadge');
const barWrap = document.getElementById('barWrap');
const barFill = document.getElementById('barFill');
const statusEl = document.getElementById('status');
const openDlBtn = document.getElementById('openDlBtn');

let busy = false;

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
}

function setCardState(mode, msg) {
  progressCard.classList.remove('is-ok', 'is-err');
  if (mode === 'ok') progressCard.classList.add('is-ok');
  if (mode === 'err') progressCard.classList.add('is-err');
  statusEl.textContent = msg;
}

async function handleFile(file) {
  if (!file || busy) return;
  busy = true;

  progHead.classList.remove('hidden');
  barWrap.classList.remove('hidden');
  openDlBtn.classList.add('hidden');

  fileNameEl.textContent = file.name;
  fileSizeEl.textContent = formatBytes(file.size);
  pctBadge.textContent = '2%';
  barFill.style.width = '2%';
  setCardState('', 'جارٍ فحص ترويسة الفيديو وأجزائه...');

  try {
    const fixedBlob = await window.KeRoMuxer.repairFragmentedMp4File(file, (pct) => {
      pctBadge.textContent = `${pct}%`;
      barFill.style.width = `${pct}%`;
      setCardState('', `جارٍ بناء فهرس التقديم والتأخير (moov + stss + stco)... ${pct}%`);
    });

    const base = file.name.replace(/\.mp4$/i, '');
    const outName = `TheChosen/${base}_Fixed.mp4`;
    const blobUrl = URL.createObjectURL(fixedBlob);

    chrome.downloads.download({ url: blobUrl, filename: outName, saveAs: false }, (dlId) => {
      const err = chrome.runtime.lastError;
      if (err || dlId == null) {
        URL.revokeObjectURL(blobUrl);
        setCardState('err', 'تعذر حفظ الملف المصلّح: ' + (err?.message || 'خطأ غير معروف'));
        busy = false;
        return;
      }
      const onChanged = (delta) => {
        if (delta.id !== dlId) return;
        if (delta.state?.current === 'complete' || delta.state?.current === 'interrupted') {
          chrome.downloads.onChanged.removeListener(onChanged);
          setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
        }
      };
      chrome.downloads.onChanged.addListener(onChanged);
      pctBadge.textContent = '100%';
      barFill.style.width = '100%';
      setCardState('ok', `تم الإصلاح بنجاح ✓ حُفظ الفيديو القابل للتقديم والتأخير باسم: ${base}_Fixed.mp4 داخل مجلد Downloads\\TheChosen`);
      openDlBtn.classList.remove('hidden');
      busy = false;
    });
  } catch (err) {
    setCardState('err', 'تعذر الإصلاح: ' + (err?.message || err));
    busy = false;
  } finally {
    fileInput.value = '';
  }
}

openDlBtn.addEventListener('click', () => {
  chrome.tabs.create({ url: 'chrome://downloads' });
});

fileInput.addEventListener('change', () => {
  if (fileInput.files?.[0]) handleFile(fileInput.files[0]);
});

dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.classList.add('over');
});
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('over'));
dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('over');
  if (e.dataTransfer?.files?.[0]) handleFile(e.dataTransfer.files[0]);
});
