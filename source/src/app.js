// 받아쓰기 노트 - 웹앱 본체
import { makeXlsx } from './xlsx.js';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ls = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
const DEMO = ["Good morning, everyone.", "Could you tell me where the nearest subway station is?", "I've been meaning to call you all week.", "It's not as difficult as it looks.", "Let's grab a coffee after the meeting."];
const cfg = Object.assign({ gClient: '', helper: 'http://localhost:8765', speed: '1', auto: false }, ls.get('dn:cfg') || {});
const saveCfg = () => ls.set('dn:cfg', cfg);

/* ---------------- 로컬 저장소 (IndexedDB) ---------------- */
let idb = null;
const openDB = () => new Promise(res => {
  try {
    const r = indexedDB.open('dictnote-app', 1);
    r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('proj', { keyPath: 'id' }); d.createObjectStore('media'); };
    r.onsuccess = () => res(r.result); r.onerror = () => res(null);
  } catch { res(null); }
});
const mem = { proj: new Map(), media: new Map() };
function tx(store, mode, fn) {
  return new Promise((res, rej) => {
    const t = idb.transaction(store, mode); const r = fn(t.objectStore(store));
    t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  });
}
const db = {
  all: async () => idb ? await tx('proj', 'readonly', s => s.getAll()) : [...mem.proj.values()],
  get: async id => idb ? await tx('proj', 'readonly', s => s.get(id)) : mem.proj.get(id),
  put: async p => { if (idb) await tx('proj', 'readwrite', s => s.put(p)); else mem.proj.set(p.id, p); },
  putMedia: async (id, b) => { if (idb) await tx('media', 'readwrite', s => s.put(b, id)); else mem.media.set(id, b); },
  getMedia: async id => idb ? await tx('media', 'readonly', s => s.get(id)) : mem.media.get(id),
  delMedia: async id => { if (idb) await tx('media', 'readwrite', s => s.delete(id)); else mem.media.delete(id); },
};

/* ---------------- 자막·문장 처리 ---------------- */
function tsec(t) { const p = t.replace(',', '.').split(':').map(Number); return p.length == 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1]; }
function clean(t) { return t.replace(/<[^>]*>/g, '').replace(/\{[^}]*\}/g, '').replace(/\[[^\]]*\]|\([A-Z][A-Z \-]+\)|♪+/g, '').replace(/^\s*-\s*/gm, '').replace(/^[A-Z][A-Z ]+:\s*/gm, '').replace(/\s+/g, ' ').trim(); }
function parseSub(txt) {
  const out = [], re = /((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})[^\n]*\n([\s\S]*?)(?=\n\s*\n|$)/g;
  let m; txt = txt.replace(/\r/g, '') + '\n';
  while ((m = re.exec(txt))) { const text = clean(m[3]); if (/[A-Za-z0-9]/.test(text)) out.push({ s: tsec(m[1]), e: tsec(m[2]), text }); }
  return out;
}
function merge(cues) {
  const out = []; let cur = null;
  for (const c of cues) {
    if (cur && c.s - cur.e > 1.5) { out.push(cur); cur = null; }
    if (!cur) cur = { ...c }; else { cur.e = c.e; cur.text += ' ' + c.text; }
    if (/[.?!…]["'”’)]*$/.test(cur.text) || cur.text.split(' ').length > 30) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur); return out;
}
const norm = ch => ch.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const isA = ch => /[a-z0-9]/.test(norm(ch));
const letters = t => [...t].filter(isA).map(norm);
const mask = t => [...t].map(ch => isA(ch) ? '*' : ch).join('');
const fmt = t => { t = Math.max(0, t); return Math.floor(t / 60) + ':' + (t % 60).toFixed(1).padStart(4, '0'); };
/* 단어별 시작 시간: 도우미 1.5부터는 측정값(c.w), 그 전 자료는 문장 길이를 글자 수·쉼표 비율로 나눈 추정값 */
const toks = t => t.split(/\s+/).filter(Boolean);
function wordTimes(c) {
  const ts = toks(c.text); if (c.w && c.w.length === ts.length) return c.w;
  const wt = ts.map(t => letters(t).length + 1 + (/[,;:.?!…—-]["'”’)\]]*$/.test(t) ? 3 : 0)), L = wt.reduce((a, b) => a + b, 0) || 1;
  let acc = 0; return wt.map(x => { const s = c.s + Math.max(0, c.e - c.s) * acc / L; acc += x; return +s.toFixed(2); });
}
/* 문장을 고쳤을 때: 앞뒤로 그대로인 단어의 시간은 유지하고, 바뀐 부분만 그 구간 안에서 글자 수 비율로 나눔 */
function retime(c, text) {
  const a = toks(c.text), b = toks(text), w = c.w;
  if (!w || w.length !== a.length) return null;
  if (a.length === b.length) return w;
  const same = (x, y) => letters(x).join('') === letters(y).join(''), m = Math.min(a.length, b.length);
  let h = 0, t = 0;
  while (h < m && same(a[h], b[h])) h++;
  while (t < m - h && same(a[a.length - 1 - t], b[b.length - 1 - t])) t++;
  if (h + t === a.length) { if (h) h--; else t--; } // 단어를 끼워 넣기만 한 경우: 옆 단어의 구간을 나눠 씀
  const s = h ? w[h] : Math.min(c.s, w[0]), e = t ? w[a.length - t] : c.e;
  return [...w.slice(0, h), ...wordTimes({ s, e, text: b.slice(h, b.length - t).join(' ') }), ...w.slice(a.length - t)];
}
const newId = () => 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

/* ---------------- 상태 ---------------- */
let P = null, mediaUrl = null, mediaFor = null, nav = [], ni = 0, pos = 0, stopAt = null, raf = 0, filter = 'all', view = 'home', saveT = 0, busyWork = false;
const media = $('media');
$('speed').value = String(Math.min(1, Math.max(0.5, Math.round((+cfg.speed || 1) * 20) / 20))); $('oAuto').checked = !!cfg.auto;
const cur = () => nav[ni];

function touch(p) { p.updated = Date.now(); }
async function saveNow(p) { await db.put(p).catch(() => {}); pushProject(p); }
function persist() { const p = P; if (!p) return; touch(p); clearTimeout(saveT); db.put(p).catch(() => {}); saveT = setTimeout(() => pushProject(p), 1500); }

/* ---------------- 화면 전환 (뒤로가기는 앱 안에서만 이동) ---------------- */
function show(v, push = true) {
  view = v;
  ['Home', 'Proj', 'Prac', 'Set'].forEach(n => $('v' + n).classList.toggle('hide', n.toLowerCase() !== v));
  $('crumb').textContent = v === 'proj' && P ? '› ' + P.name : v === 'prac' && P ? '› ' + P.name + ' › 받아쓰기' : v === 'set' ? '› 설정' : '';
  if (v !== 'prac') { endEdit(); media.pause(); try { speechSynthesis.cancel(); } catch {} }
  if (push && location.hash !== '#' + v) history.pushState({ v }, '', '#' + v);
  window.scrollTo(0, 0);
}
window.addEventListener('popstate', e => {
  const v = (e.state && e.state.v) || 'home';
  if ((v === 'proj' || v === 'prac') && !P) { renderHome(); return show('home', false); }
  if (v === 'home') renderHome(); if (v === 'proj') renderProj(); if (v === 'set') renderSet();
  if (v === 'prac') { renderProj(); return show('proj', false); }
  show(v, false);
});
window.addEventListener('beforeunload', e => { if (busyWork) { e.preventDefault(); e.returnValue = ''; } });
$('goHome').onclick = () => { renderHome(); show('home'); };
$('goSet').onclick = () => { renderSet(); show('set'); };
$('crumb').onclick = () => { if (view === 'prac') { renderProj(); show('proj'); } };

/* ---------------- 1. 첫 화면 ---------------- */
async function listProjects() { return (await db.all().catch(() => [])).filter(p => !p.deleted).sort((a, b) => b.updated - a.updated); }
async function renderHome() {
  const ps = await listProjects();
  $('plist').innerHTML = ps.length ? ps.map(p => {
    const d = Object.keys(p.done).length, f = Object.keys(p.fav).length, n = p.cues.length;
    return '<div class="proj" data-id="' + esc(p.id) + '"><div class="ico">' + (p.demo ? 'DEMO' : p.isVideo ? 'VIDEO' : 'AUDIO') + '</div><div><b>' + esc(p.name) + '</b><small>' + d + ' / ' + n + ' 문장 완료 · 즐겨찾기 ' + f + ' · ' + esc(new Date(p.updated).toLocaleDateString('ko-KR')) + '</small><div class="pbar"><i style="width:' + (n ? d / n * 100 : 0) + '%"></i></div></div><span style="color:var(--mute)">›</span></div>';
  }).join('') : '<div class="empty">아직 프로젝트가 없습니다.' + (gd.ok() ? '' : ' 다른 기기에서 만든 프로젝트를 보려면 구글 드라이브를 연결하세요.') + '</div>';
  const notes = [];
  if (!cfg.gClient) notes.push('동기화가 아직 설정되지 않았습니다. 오른쪽 위 설정에서 구글 드라이브를 연결하면 PC와 아이패드가 같은 목록을 씁니다.');
  else if (!gd.ok()) notes.push('오른쪽 위 "구글 연결"을 누르면 다른 기기와 동기화됩니다.');
  else { const q = await gd.quota().catch(() => null); if (q) notes.push('구글 드라이브 사용량: ' + (q.usage / 1e9).toFixed(1) + 'GB / ' + (q.limit ? (q.limit / 1e9).toFixed(0) + 'GB' : '무제한') + ' (지메일·사진 포함)'); }
  $('setupNote').textContent = notes.join(' '); $('setupNote').classList.toggle('hide', !notes.length);
  checkHelper();
}
$('plist').onclick = async e => {
  const el = e.target.closest('.proj'); if (!el) return;
  P = await db.get(el.dataset.id); if (P) { filter = 'all'; renderProj(); show('proj'); if (P.uploadErr) retryUpload(P).then(() => { if (view === 'proj') renderProj(); }); }
};
function err(t) { $('err').textContent = t; $('err').classList.toggle('hide', !t); }
function prog(msg, pct) {
  $('prog').classList.toggle('hide', msg == null);
  if (msg != null) { $('progMsg').textContent = msg; $('progBar').style.width = (pct || 0) + '%'; }
}

let helperOk = false;
async function checkHelper() {
  try {
    const r = await fetch(cfg.helper.replace(/\/$/, '') + '/health', { cache: 'no-store' });
    const j = await r.json(); helperOk = !!j.ok;
    $('helperSt').innerHTML = '<span class="ok">Whisper 도우미 연결됨</span> (버전 ' + esc(j.version || '?') + ', 모델 ' + esc(j.model) + '). 파일을 고르면 이 PC에서 무료로 문장을 나눕니다.'
      + (parseFloat(j.version) >= 1.6 ? '' : '<br><b>도우미가 옛 버전이라 영상이 360p로 저장됩니다.</b> 480p로 올리려면 도우미를 1.6으로 교체해 주세요.');
  } catch {
    helperOk = false;
    $('helperSt').innerHTML = '새 프로젝트 분석은 <b>윈도우 PC에서 Whisper 도우미(start.bat)를 켠 상태</b>에서만 됩니다. 이 기기에서는 만들어진 프로젝트로 연습할 수 있습니다.';
  }
  $('bCreate').disabled = !helperOk;
  $('bCreate').textContent = qRunning ? '대기열에 추가' : '분석해서 만들기';
  return helperOk;
}

async function finishProject(p, blob, onProg, open = true) {
  // 미디어 저장, 업로드, 동기화
  await db.putMedia(p.id, blob).catch(() => {});
  if (open) { if (mediaUrl) URL.revokeObjectURL(mediaUrl); mediaUrl = URL.createObjectURL(blob); mediaFor = p.id; media.src = mediaUrl; }
  await db.put(p).catch(() => {});
  if (gd.ok()) await uploadMedia(p, blob, onProg);
  else p.uploadErr = '구글 드라이브가 연결되지 않아 아이패드로 보내지 못했습니다. 연결한 뒤 PC에서 이 프로젝트를 다시 열면 올라갑니다.';
  touch(p); await saveNow(p);
}


/* 미디어 업로드·다운로드 (구글 드라이브) */
async function uploadMedia(p, blob, onProg) {
  try {
    const name = 'media-' + p.id + (p.isVideo ? '.mp4' : '.m4a');
    p.mediaFileId = await gd.uploadBig(name, blob, { dnType: 'media', pid: p.id }, onProg || (f => prog('아이패드용 파일 올리는 중 ' + Math.round(f * 100) + '% (' + (blob.size / 1e6).toFixed(0) + 'MB)', 90 + f * 8)));
    p.mediaSize = blob.size; p.mediaType = blob.type || (p.isVideo ? 'video/mp4' : 'audio/mp4'); delete p.uploadErr;
  } catch (e) { p.uploadErr = '올리기 실패: ' + (e.message || e) + ' PC에서 이 프로젝트를 다시 열면 다시 시도합니다.'; }
}
async function retryUpload(p) {
  const b = await db.getMedia(p.id).catch(() => null);
  if (!b || !gd.ok() || p.mediaFileId) return;
  await uploadMedia(p, b, () => {}); touch(p); await saveNow(p);
}
// 구글 연결이 (다시) 되면, 연결이 끊긴 사이 만든 프로젝트의 영상을 자동으로 올림
let retrying = false;
async function retryPending() {
  if (retrying || !gd.ok()) return; retrying = true;
  try {
    for (const p of await listProjects()) {
      if (!p.uploadErr || p.mediaFileId || p.demo || !gd.ok()) continue;
      syncSt('밀린 영상 올리는 중…'); await retryUpload(p);
    }
  } finally { retrying = false; }
  if (view === 'home') renderHome(); if (view === 'proj') renderProj();
}

/* ---------------- 새 프로젝트: 여러 파일을 대기열에 넣고 하나씩 차례로 분석 ---------------- */
const Q = []; // { file, name, st: wait|run|ok|fail|skip|cancel, msg, pct, pid }
let qRunning = false, qStop = false;
const sleep = ms => new Promise(r => setTimeout(r, ms));
function niceName(fn) {
  let b = fn.replace(/\.[^.]+$/, '');
  if (!/\s/.test(b) && /[._]/.test(b)) b = b.replace(/[._]+/g, ' '); // Friends.S01E03.The.One → Friends S01E03 The One
  return b.trim() || fn;
}
const Q_LABEL = { wait: '대기', run: '진행 중', ok: '완료', fail: '실패', skip: '건너뜀', cancel: '취소' };
function renderQueue() {
  const box = $('queue'); if (!box) return;
  $('bCreate').textContent = qRunning ? '대기열에 추가' : '분석해서 만들기';
  box.classList.toggle('hide', Q.length < 2); if (Q.length < 2) return;
  const c = k => Q.filter(q => q.st === k).length, run = Q.find(q => q.st === 'run');
  const ok = c('ok'), fail = c('fail'), wait = c('wait'), skip = c('skip');
  $('qSum').innerHTML = (qRunning ? '<b>분석 중</b> · ' : '<b>' + (qStop && wait ? '멈춤' : '끝났습니다') + '</b> · ') + '완료 ' + ok + ' / 전체 ' + Q.length + (fail ? ' · <span class="bad">실패 ' + fail + '</span>' : '') + (skip ? ' · 건너뜀 ' + skip : '') + (wait ? ' · 남음 ' + wait : '');
  $('qBar').style.width = (Q.length ? (ok + fail + skip + c('cancel') + (run ? (run.pct || 0) / 100 : 0)) / Q.length * 100 : 0) + '%';
  $('qList').innerHTML = Q.map((q, i) => '<li class="q-' + q.st + '"><span class="qn">' + (i + 1) + '</span><span class="qt">' + esc(q.name) + '</span><span class="qs">' + Q_LABEL[q.st] + (q.msg ? ' · ' + esc(q.msg) : '') + '</span></li>').join('');
  $('qStop').classList.toggle('hide', !qRunning || !wait);
  $('qRetry').classList.toggle('hide', qRunning || !fail);
  $('qClear').classList.toggle('hide', qRunning);
}

const helperBase = () => cfg.helper.replace(/\/$/, '');
// 도우미가 꺼져 있으면 켜질 때까지 기다림 (멈춤 누르면 중단)
async function waitHelper(item) {
  while (!(await checkHelper())) {
    if (qStop) return false;
    item.msg = 'Whisper 도우미 연결 끊김. 도우미(start.bat)를 켜면 자동으로 이어갑니다'; renderQueue();
    await sleep(10000);
  }
  return true;
}

// 파일 하나 분석 → 프로젝트 저장 → 구글 드라이브 올리기
async function analyzeOne(item, name) {
  const base = helperBase(), mf = item.file;
  const setP = (msg, pct) => { item.msg = msg; item.pct = pct; renderQueue(); if (Q.length === 1) prog(msg, pct); };
  setP('파일을 도우미로 보내는 중', 2);
  const r = await fetch(base + '/jobs', { method: 'POST', headers: { 'X-Filename': encodeURIComponent(mf.name), 'Content-Type': 'application/octet-stream' }, body: mf });
  const { id } = await r.json();
  let job, miss = 0;
  try {
    for (;;) {
      await sleep(1500);
      try { job = await (await fetch(base + '/jobs/' + id, { cache: 'no-store' })).json(); miss = 0; }
      catch (e) { if (++miss > 40) throw new Error('도우미 응답 없음'); continue; }
      if (job.error) throw new Error('도우미가 작업을 잃어버렸습니다 (도우미를 다시 켰다면 이 파일만 다시 시도하세요)');
      if (job.stage === 'error') throw new Error(job.msg);
      if (job.stage === 'done') break;
      const pct = job.stage === 'transcribe' ? 5 + job.pct * 0.75 : job.stage === 'compress' ? 82 : 4;
      setP(job.msg + (job.stage === 'transcribe' ? ' ' + job.pct + '%' : ''), pct);
    }
    setP('결과 받는 중', 88);
    const blob = await (await fetch(base + '/jobs/' + id + '/media')).blob();
    const res = job.result;
    const p = { id: newId(), name, mediaName: mf.name, isVideo: res.isVideo, cues: res.sentences, done: {}, fav: {}, ko: {}, vocab: [], idx: 0, offset: 0, created: Date.now(), updated: Date.now() };
    await finishProject(p, new Blob([blob], { type: res.mediaType }), f => setP('구글 드라이브에 올리는 중 ' + Math.round(f * 100) + '%', 90 + f * 9), Q.length === 1);
    return p;
  } finally { fetch(base + '/jobs/' + id, { method: 'DELETE' }).catch(() => {}); }
}

async function runQueue() {
  if (qRunning) return; qRunning = true; qStop = false; busyWork = true; renderQueue();
  let last = null;
  try {
    for (;;) {
      const item = Q.find(q => q.st === 'wait');
      if (!item || qStop) break;
      item.st = 'run'; item.pct = 0; item.msg = ''; renderQueue();
      if (!(await waitHelper(item))) { item.st = 'wait'; item.msg = ''; break; }
      try {
        const name = Q.length === 1 && $('pName').value.trim() ? $('pName').value.trim() : item.name;
        const p = await analyzeOne(item, name);
        item.st = 'ok'; item.pct = 100; item.pid = p.id; last = p;
        item.msg = p.cues.length + '문장' + (p.uploadErr && cfg.gClient ? ' · 아이패드로는 아직 안 올라감 (구글 연결을 다시 누르면 자동으로 올라갑니다)' : '');
      } catch (e) { item.st = 'fail'; item.msg = e.message || String(e); }
      renderQueue(); if (view === 'home') renderHome();
    }
  } finally {
    if (qStop) Q.forEach(q => { if (q.st === 'wait') { q.st = 'cancel'; q.msg = ''; } });
    qRunning = false; busyWork = false; prog(null); renderQueue();
  }
  // 파일 하나만 분석했으면 예전처럼 바로 그 프로젝트를 엶
  if (Q.length === 1 && last && Q[0].st === 'ok') {
    P = last; Q.length = 0; $('pName').value = ''; renderQueue();
    filter = 'all'; renderProj(); show('proj');
  } else if (Q.length === 1 && Q[0].st === 'fail') { err('분석 실패: ' + Q[0].msg); Q.length = 0; renderQueue(); }
  else if (view === 'home') renderHome();
}

$('bCreate').onclick = async () => {
  err(''); const files = [...$('fMedia').files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  if (!files.length) return err('영상·음성 파일을 먼저 골라 주세요.');
  if (cfg.gClient && (!gd.tok || gd.tok.exp < Date.now() + 40 * 60000)) gd.connect();  // 긴 분석 뒤 올리기 전에 연결이 끊기지 않도록
  if (!(await checkHelper())) return err('Whisper 도우미에 연결되지 않았습니다. PC에서 start.bat을 실행했는지 확인해 주세요.');
  if (!qRunning && Q.length && !Q.some(q => q.st === 'wait')) Q.length = 0; // 지난 결과 목록은 지우고 새로 시작
  const have = new Set((await listProjects()).map(p => p.mediaName));
  for (const f of files) {
    const dup = (files.length > 1 && have.has(f.name)) || Q.some(q => q.file.name === f.name && q.st !== 'fail' && q.st !== 'cancel');
    Q.push({ file: f, name: niceName(f.name), st: dup ? 'skip' : 'wait', msg: dup ? '같은 파일로 만든 프로젝트가 이미 있음' : '', pct: 0 });
  }
  $('fMedia').value = ''; updFileHint(); renderQueue();
  runQueue();
};
$('qStop').onclick = () => { qStop = true; renderQueue(); };
$('qRetry').onclick = () => { Q.forEach(q => { if (q.st === 'fail') { q.st = 'wait'; q.msg = ''; q.pct = 0; } }); runQueue(); };
$('qClear').onclick = () => { Q.length = 0; renderQueue(); };
$('qList').onclick = async e => {
  const li = e.target.closest('li'); if (!li) return;
  const q = Q[[...li.parentNode.children].indexOf(li)];
  if (q && q.pid) { P = await db.get(q.pid); if (P) { filter = 'all'; renderProj(); show('proj'); } }
};
function updFileHint() {
  const n = $('fMedia').files.length;
  $('fCount').textContent = n > 1 ? n + '개 파일을 골랐습니다. 이름 순서대로 하나씩 분석해 각각 프로젝트로 만듭니다 (프로젝트 이름은 파일 이름).' : '';
  $('pNameRow').classList.toggle('hide', n > 1);
}
$('fMedia').onchange = updFileHint;
$('bCreateSub').onclick = async () => {
  err(''); const mf = $('fMedia').files[0], sf = $('fSub').files[0];
  if (!mf || !sf) return err('영상·음성 파일과 자막 파일을 모두 골라 주세요.');
  const cues = merge(parseSub(await sf.text()));
  if (!cues.length) return err('자막에서 시간 정보를 찾지 못했습니다. SRT 또는 VTT 형식인지 확인해 주세요.');
  busyWork = true;
  try {
    const p = { id: newId(), name: $('pName').value.trim() || mf.name.replace(/\.[^.]+$/, ''), mediaName: mf.name, isVideo: /^video/.test(mf.type) || /\.(mp4|mov|webm)$/i.test(mf.name), cues, done: {}, fav: {}, ko: {}, vocab: [], idx: 0, offset: 0, created: Date.now(), updated: Date.now() };
    prog('저장 중', 50); await finishProject(p, mf); prog(null);
    P = p; filter = 'all'; renderProj(); show('proj');
  } catch (e) { prog(null); err('만들기 실패: ' + (e.message || e)); } finally { busyWork = false; }
};
$('bDemo').onclick = async () => {
  P = (await db.get('demo').catch(() => null)) || { id: 'demo', demo: true, name: '예문 체험', mediaName: '기기 음성 읽기', isVideo: false, cues: DEMO.map(t => ({ s: 0, e: 0, text: t })), done: {}, fav: {}, ko: {}, vocab: [], idx: 0, offset: 0, created: Date.now(), updated: Date.now() };
  P.deleted = false; await db.put(P).catch(() => {}); filter = 'all'; renderProj(); show('proj');
};

/* ---------------- 2. 프로젝트 화면 ---------------- */
const passF = (f, i) => f === 'all' || (f === 'fav' && P.fav[i]) || (f === 'todo' && !P.done[i]) || (f === 'done' && P.done[i]);
function renderProj() {
  if (!P) return;
  const n = P.cues.length, d = Object.keys(P.done).length, f = Object.keys(P.fav).length;
  $('pTitle').textContent = P.name;
  $('pStat').textContent = P.mediaName + ' · ' + n + '문장 · 완료 ' + d + ' · 즐겨찾기 ' + f;
  $('bResume').textContent = P.idx > 0 ? '이어서 하기 (' + (P.idx + 1) + '번부터)' : '처음부터 시작';
  $('bFavRun').disabled = !f;
  const msgs = [];
  if (P.uploadErr) msgs.push('아이패드용 파일: ' + P.uploadErr);
  $('projMsg').textContent = msgs.join(' '); $('projMsg').classList.toggle('hide', !msgs.length);
  [...$('tabs').children].forEach(b => b.classList.toggle('on', b.dataset.f === filter));
  const memoTab = filter === 'memo'; $('slistCard').classList.toggle('hide', memoTab); $('pmemoCard').classList.toggle('hide', !memoTab);
  if (memoTab) { renderMemo(); return; }
  const rows = P.cues.map((c, i) => passF(filter, i) ? '<li data-i="' + i + '" class="' + (P.fav[i] ? 'fav' : '') + '"><span class="n">' + String(i + 1).padStart(2, '0') + '</span><span class="x' + (P.done[i] ? ' ok' : '') + '">' + esc(P.done[i] ? c.text : mask(c.text)) + '</span><button class="star' + (P.fav[i] ? ' on' : '') + '" data-s="' + i + '" aria-label="즐겨찾기">' + (P.fav[i] ? '★' : '☆') + '</button></li>' : '').join('');
  $('slist').innerHTML = rows || '<li style="cursor:default;display:block;color:var(--mute);padding:20px">해당하는 문장이 없습니다.</li>';
}
$('tabs').onclick = e => { const b = e.target.closest('button'); if (b) { filter = b.dataset.f; renderProj(); } };
$('slist').onclick = e => {
  const s = e.target.closest('.star'); if (s) { toggleFav(+s.dataset.s); renderProj(); return; }
  const li = e.target.closest('li[data-i]'); if (li) practice(+li.dataset.i, filter);
};
$('bResume').onclick = () => practice(P.idx, 'all');
$('bFavRun').onclick = () => { const f = Object.keys(P.fav).map(Number).sort((a, b) => a - b); if (f.length) practice(f[0], 'fav', true); };
/* 머리글 높이를 CSS 변수로 (연습 화면을 한 화면에 맞추는 데 사용) */
{ const hd = document.querySelector('header.top'); const setHH = () => document.documentElement.style.setProperty('--hh', hd.offsetHeight + 'px'); setHH(); addEventListener('resize', setHH); if (window.ResizeObserver) new ResizeObserver(setHH).observe(hd); }
/* 즐겨찾기·메모 엑셀 다운로드 */
function episodeOf(p) {
  for (const s of [p.name, p.mediaName]) {
    if (!s) continue;
    let m = s.match(/s(?:eason)?[\s._-]*(\d{1,2})[\s._-]*e(?:p(?:isode)?)?[\s._-]*(\d{1,3})/i) || s.match(/(?:^|[^\d])(\d{1,2})x(\d{2,3})(?:[^\d]|$)/i) || s.match(/시즌\s*(\d{1,2})\D{0,6}?(\d{1,3})\s*(?:화|회|편|에피소드)/);
    if (m) return 'S' + m[1].padStart(2, '0') + 'E' + m[2].padStart(2, '0');
  }
  return p.name;
}
function hms(t) { t = Math.max(0, Math.round(t || 0)); const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0'); }
async function exportXlsx() {
  if (!P) return;
  const ep = episodeOf(P), off = P.offset || 0, timed = P.cues.some(c => c.e > 0);
  const favs = Object.keys(P.fav).map(Number).filter(i => P.cues[i]).sort((a, b) => a - b);
  const s1 = [timed ? ['시즌·에피소드', '번호', '시간', '문장'] : ['시즌·에피소드', '번호', '문장']];
  favs.forEach(i => { const c = P.cues[i]; s1.push(timed ? [ep, i + 1, hms(c.s + off), c.text] : [ep, i + 1, c.text]); });
  if (favs.length === 0) s1.push(timed ? [ep, '', '', '(즐겨찾기한 문장이 없습니다)'] : [ep, '', '(즐겨찾기한 문장이 없습니다)']);
  const lines = String(P.memo || '').replace(/\r\n?/g, '\n').split('\n');
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const s2 = [['메모 (' + P.name + ')'], ...(lines.length ? lines.map(l => [l]) : [['(메모가 없습니다)']])];
  const blob = makeXlsx([
    { name: '즐겨찾기', header: true, cols: timed ? [16, 7, 9, 90] : [16, 7, 90], rows: s1 },
    { name: '메모', header: true, cols: [100], rows: s2 },
  ]);
  const fname = (P.name.replace(/[\\\/:*?"<>|]+/g, ' ').trim() || 'project') + '_즐겨찾기_메모.xlsx';
  // 홈 화면에 추가한 아이패드 앱에서는 일반 다운로드가 막히는 경우가 있어 공유 시트(파일에 저장)를 사용
  const ios = /iP(ad|hone|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  if (ios && standalone && navigator.canShare) {
    const file = new File([blob], fname, { type: blob.type });
    if (navigator.canShare({ files: [file] })) { try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  }
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = fname; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
$('bXlsx').onclick = () => exportXlsx().catch(e => { $('projMsg').textContent = '엑셀 만들기 실패: ' + e.message; $('projMsg').classList.remove('hide'); });
$('bDel').onclick = async () => {
  if (!$('bDel').dataset.ok) {
    $('bDel').dataset.ok = 1; $('bDel').textContent = '한 번 더 누르면 삭제';
    setTimeout(() => { delete $('bDel').dataset.ok; $('bDel').textContent = '프로젝트 삭제'; }, 3000); return;
  }
  const p = P; p.deleted = true; touch(p); await saveNow(p); db.delMedia(p.id).catch(() => {});
  if (gd.ok() && p.mediaFileId) gd.del(p.mediaFileId).catch(() => {});
  if (mediaFor === p.id) mediaFor = null; P = null; renderHome(); show('home');
};
/* 문장 합치기·나누기: 완료/즐겨찾기/현재 위치 번호를 함께 옮김 */
const wc = t => (t.match(/[A-Za-z0-9']+/g) || []).length;
function regroup(p, groups) { // groups: [[원래 번호들]]
  const cues = [], done = {}, fav = {}; let idx = 0;
  groups.forEach(g => {
    const cs = g.map(i => p.cues[i]);
    const k = cues.length;
    cues.push(cs.length === 1 ? cs[0] : { s: cs[0].s, e: cs[cs.length - 1].e, text: cs.map(c => c.text).join(' '), w: cs.flatMap(wordTimes) });
    if (g.every(i => p.done[i])) done[k] = true;
    if (g.some(i => p.fav[i])) fav[k] = true;
    if (g.includes(p.idx)) idx = k;
  });
  p.cues = cues; p.done = done; p.fav = fav; p.idx = idx; p.ko = {};
}
function toggleFav(i) { if (P.fav[i]) delete P.fav[i]; else P.fav[i] = true; persist(); }

/* ---------------- 3. 연습 화면 ---------------- */
async function practice(i, f, again) {
  redo = again ? new Set() : null;
  nav = P.cues.map((c, k) => k).filter(k => passF(f || 'all', k));
  if (!nav.includes(i)) nav = P.cues.map((c, k) => k);
  ni = Math.max(0, nav.indexOf(i)); $('oOffset').value = P.offset || 0;
  show('prac'); renderMemo(); go(ni, false); $('type').focus(); await loadMedia();
  if (P && view === 'prac') playWhenReady();
}
async function loadMedia() {
  const p = P;
  $('relink').classList.add('hide'); $('fname').classList.add('hide');
  if (p.demo) { media.pause(); media.style.visibility = 'hidden'; $('fname').innerHTML = esc(p.name) + '<small>예문은 기기의 영어 음성으로 읽어 줍니다</small>'; $('fname').classList.remove('hide'); return; }
  if (mediaFor !== p.id) {
    let b = await db.getMedia(p.id).catch(() => null);
    if (!b && p.mediaFileId && gd.ok()) {
      $('fname').classList.remove('hide');
      try {
        b = await gd.download(p.mediaFileId, f => { $('fname').innerHTML = esc(p.mediaName) + '<small>구글 드라이브에서 받는 중 ' + Math.round(f * 100) + '% (처음 한 번만, ' + ((p.mediaSize || 0) / 1e6).toFixed(0) + 'MB)</small>'; });
        b = new Blob([b], { type: p.mediaType || 'video/mp4' }); db.putMedia(p.id, b).catch(() => {});
      } catch { b = null; }
    }
    if (P !== p) return;
    if (mediaUrl) URL.revokeObjectURL(mediaUrl);
    mediaUrl = b ? URL.createObjectURL(b) : null; mediaFor = b ? p.id : null; if (b) media.src = mediaUrl;
  }
  $('fname').classList.add('hide');
  if (!mediaUrl || mediaFor !== p.id) {
    media.style.visibility = 'hidden';
    $('relinkMsg').textContent = p.mediaFileId && !gd.ok() ? '오른쪽 위 "구글 연결"을 누르면 동기화된 파일을 받을 수 있습니다. 또는 같은 파일을 직접 골라 주세요.' : '이 기기에 파일이 없습니다. 같은 파일을 골라 주세요.';
    $('relink').classList.remove('hide'); return;
  }
  media.style.visibility = p.isVideo ? 'visible' : 'hidden';
  if (!p.isVideo) { $('fname').innerHTML = esc(p.mediaName) + '<small>음성 파일</small>'; $('fname').classList.remove('hide'); }
}
$('fRelink').onchange = async () => {
  const f = $('fRelink').files[0]; if (!f) return;
  await db.putMedia(P.id, f).catch(() => {});
  if (mediaUrl) URL.revokeObjectURL(mediaUrl); mediaUrl = URL.createObjectURL(f); mediaFor = P.id; media.src = mediaUrl; pendingPlay = true; loadMedia();
};

// 완료한 문장은 받아쓴 내용을 그대로 보여 줌. '즐겨찾기만 연습'(redo)은 복습이므로 이번에 다시 맞힌 문장만 보여 줌
let redo = null;
const startPos = () => P.done[cur()] && (!redo || redo.has(cur())) ? tot() : 0;
function go(k, play = true) { if (k < 0 || k >= nav.length) return; endEdit(); ni = k; pos = startPos(); if (P.idx !== cur()) { P.idx = cur(); persist(); } render(); if (play) playWhenReady(); else if (media.paused) stopAt = null; }
const tot = () => letters(P.cues[cur()].text).length;
function render() {
  const i = cur(), c = P.cues[i], done = pos >= tot();
  $('no').textContent = String(i + 1).padStart(2, '0') + ' / ' + P.cues.length + (nav.length < P.cues.length ? ' (선택 ' + (ni + 1) + '/' + nav.length + ')' : '');
  $('bFav').classList.toggle('on', !!P.fav[i]); $('bFav').firstChild.textContent = P.fav[i] ? '★ 즐겨찾기' : '☆ 즐겨찾기';
  const s = $('sent'); s.classList.toggle('done', done);
  // 가려진 상태와 완료 상태가 같은 구조(단어별·글자별 칸)라서 완료해도 줄바꿈·위치가 바뀌지 않음
  let n = 0;
  s.innerHTML = toks(c.text).map((t, k) => {
    let h = '';
    for (const ch of t) { if (!isA(ch)) { h += esc(ch); continue; } h += n < pos ? '<span>' + esc(ch) + '</span>' : '<span class="m' + (n === pos ? ' cur' : '') + '">*</span>'; n++; }
    return '<span class="w" data-w="' + k + '">' + h + '</span>';
  }).join(' ');
  $('sent').closest('.sheet').classList.toggle('fin', done); $('bShow').textContent = done ? '다시 쓰기' : '정답 보기'; $('doneN').textContent = Object.keys(P.done).length + ' / ' + P.cues.length;
  $('tm').textContent = P.demo ? '' : fmt(c.s) + ' – ' + fmt(c.e);
  $('bPrev').disabled = !!editing || ni === 0; $('bNext').disabled = !!editing || ni === nav.length - 1;
  ['bJoin', 'bSplit', 'bEdit', 'bList'].forEach(b => { $(b).disabled = !!editing; });
}
let pendingPlay = false;
function playWhenReady() {
  if (P.demo || (mediaUrl && mediaFor === P.id && media.readyState >= 1)) { pendingPlay = false; return playCur(); }
  pendingPlay = true;
}
media.addEventListener('loadedmetadata', () => { if (pendingPlay && view === 'prac' && P && mediaFor === P.id) { pendingPlay = false; playCur(); } });
// from: 시작할 단어 번호. 없으면 문장 처음부터
function playCur(from = 0) {
  const c = P.cues[cur()], rate = +$('speed').value;
  if (P.demo) { try { speechSynthesis.cancel(); speechSynthesis.resume(); const u = new SpeechSynthesisUtterance(toks(c.text).slice(from).join(' ')); u.lang = 'en-US'; u.rate = rate; speechSynthesis.speak(u); } catch {} return; }
  if (!mediaUrl || mediaFor !== P.id) return;
  const off = +$('oOffset').value || 0; media.playbackRate = rate; media.currentTime = Math.max(0, (from ? wordTimes(c)[from] - 0.1 : c.s - 0.2) + off); stopAt = c.e + off + 0.25;
  const pr = media.play(); if (pr && pr.catch) pr.catch(() => {});
}
// 스페이스: 문장 재생 중이면 그 자리에서 일시정지, 멈춘 상태면 이어서 재생. 문장이 끝난 뒤(stopAt === null)에는 아무 일도 하지 않음
function togglePause() {
  if (P.demo) { try { if (speechSynthesis.paused) speechSynthesis.resume(); else if (speechSynthesis.speaking) speechSynthesis.pause(); } catch {} return; }
  if (stopAt === null || media.ended || !mediaUrl || mediaFor !== P.id) return;
  if (!media.paused) { media.pause(); return; }
  const pr = media.play(); if (pr && pr.catch) pr.catch(() => {});
}
function tick() { if (stopAt !== null && media.currentTime >= stopAt) { media.pause(); stopAt = null; return; } if (!media.paused) raf = requestAnimationFrame(tick); }
media.addEventListener('play', () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(tick); });
function complete() {
  P.done[cur()] = true; if (redo) redo.add(cur()); persist(); render();
  if ($('oAuto').checked && ni < nav.length - 1) { const k = ni; setTimeout(() => { if (ni === k && view === 'prac' && !editing) go(ni + 1); }, 1500); }
}
function typeChar(ch) {
  if (pos >= tot()) return;
  if (norm(ch) === letters(P.cues[cur()].text)[pos]) { pos++; render(); if (pos >= tot()) complete(); }
  else {
    const s = $('sent'); s.classList.remove('shake'); void s.offsetWidth; s.classList.add('shake');
    s.classList.add('wrong'); setTimeout(() => s.classList.remove('wrong'), 250);
  }
}
function hint() { if (pos < tot()) { pos++; render(); if (pos >= tot()) complete(); } }
function word() { const t = P.cues[cur()].text; let n = 0, st = false; for (const ch of t) { if (!isA(ch)) { if (st && ch === ' ') break; continue; } if (n >= pos) { st = true; pos++; } n++; } render(); if (pos >= tot()) complete(); }
function favKey() { toggleFav(cur()); render(); }

/* 한글 입력 상태여도 동작하도록: 물리 키 위치(e.code)로 영문자를 읽음 */
const codeChar = e => {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  let m = /^Key([A-Z])$/.exec(e.code || ''); if (m) return m[1].toLowerCase();
  m = /^(?:Digit|Numpad)([0-9])$/.exec(e.code || ''); if (m && !e.shiftKey) return m[1];
  return null;
};
let hanWarn = 0;
const clearType = () => { $('type').value = ''; };
$('type').addEventListener('compositionend', () => setTimeout(clearType, 0));
$('type').addEventListener('input', e => {
  const v = $('type').value;
  if (/[\u3131-\uD7A3]/.test(v) && Date.now() - hanWarn > 4000) { hanWarn = Date.now(); $('tm').textContent = '한글 입력 상태입니다. 한/영 키로 영어로 바꾸면 더 정확합니다.'; }
  if (e.isComposing) return;
  clearType(); for (const ch of v) { if (isA(ch)) typeChar(ch); }
});
function keys(e) {
  const k = e.key;
  if (k === ' ') { e.preventDefault(); if (!e.repeat) togglePause(); }
  else if (k === 'Enter') { e.preventDefault(); playCur(); }
  else if (k === 'ArrowRight' || k === 'Right' || k === 'PageDown') { e.preventDefault(); go(ni + 1); }
  else if (k === 'ArrowLeft' || k === 'Left' || k === 'PageUp') { e.preventDefault(); go(ni - 1); }
  else if (k === 'Home') { e.preventDefault(); favKey(); }
  else if (k === 'Tab') { e.preventDefault(); hint(); }
  else if (k === 'Backspace' || k === 'Escape') { e.preventDefault(); }
  else return false;
  return true;
}
$('type').addEventListener('keydown', e => {
  if (e.key === 'Process' && e.code === 'Space') { e.preventDefault(); if (!e.repeat) togglePause(); return; }
  if (e.key === 'Process' && e.code === 'Enter') { e.preventDefault(); playCur(); return; }
  if (keys(e)) return;
  const ch = codeChar(e);
  if (ch) { e.preventDefault(); typeChar(ch); }
});
document.addEventListener('keydown', e => {
  if (view !== 'prac' || editing || e.target === $('type') || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
  if (keys(e)) { $('type').focus(); return; }
  const ch = codeChar(e) || (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey ? e.key : null);
  if (ch) { e.preventDefault(); $('type').focus(); if (isA(ch)) typeChar(ch); }
});
const rf = f => () => { f(); (editing ? $('editText') : $('type')).focus(); };
$('bPrev').onclick = rf(() => go(ni - 1)); $('bNext').onclick = rf(() => go(ni + 1)); $('bPlay').onclick = rf(() => playCur()); $('bFav').onclick = rf(favKey);
$('bHint').onclick = rf(hint); $('bWord').onclick = rf(word); $('bShow').onclick = rf(() => { pos = pos >= tot() ? 0 : tot(); render(); });
/* 단어 클릭: 그 단어부터 문장 끝까지 재생. 가려진 동안은 투명 입력칸이 위에 있어 좌표로 단어를 찾음. 드래그(번역용 선택)는 제외 */
let downAt = null;
const sbox = $('sent').parentElement;
sbox.addEventListener('pointerdown', e => { downAt = [e.clientX, e.clientY]; });
sbox.addEventListener('click', e => {
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5 || e.detail > 1) return;
  const w = document.elementsFromPoint(e.clientX, e.clientY).map(x => x.closest('#sent .w')).find(Boolean);
  if (w) { pendingPlay = false; playCur(+w.dataset.w); }
});
function reNav(i) { redo = null; nav = P.cues.map((c, k) => k); ni = Math.max(0, Math.min(i, nav.length - 1)); }
$('bJoin').onclick = () => {
  const i = cur(); if (i >= P.cues.length - 1) return;
  regroup(P, P.cues.map((c, k) => k).filter(k => k !== i + 1).map(k => k === i ? [i, i + 1] : [k]));
  P.idx = i; persist(); reNav(i); go(ni, false); $('type').focus();
};
$('bSplit').onclick = () => {
  const i = cur(), c = P.cues[i];
  const parts = c.text.match(/[^.?!…]+[.?!…]+["'”’)\]]*|[^.?!…]+$/g)?.map(t => t.trim()).filter(t => /[A-Za-z0-9]/.test(t)) || [];
  if (parts.length < 2) { $('tm').textContent = '나눌 문장부호(. ? !)가 없습니다.'; return; }
  const pw = parts.map(t => toks(t).length), w = c.w && c.w.length === toks(c.text).length && pw.reduce((a, b) => a + b, 0) === c.w.length ? c.w : null; let wi = 0;
  const L = parts.reduce((n, t) => n + t.length, 0), span = Math.max(0, c.e - c.s); let t0 = c.s, acc = 0;
  const cues = parts.map((t, j) => { acc += t.length; const a = wi; wi += pw[j]; const e = w ? (wi < w.length ? w[wi] : c.e) : +(c.s + span * acc / L).toFixed(2); const r = { s: t0, e, text: t }; if (w) r.w = w.slice(a, wi); t0 = e; return r; });
  const done = {}, fav = {}; const shift = parts.length - 1;
  Object.keys(P.done).forEach(k => { k = +k; if (k < i) done[k] = true; else if (k > i) done[k + shift] = true; else cues.forEach((x, j) => done[i + j] = true); });
  Object.keys(P.fav).forEach(k => { k = +k; if (k < i) fav[k] = true; else if (k > i) fav[k + shift] = true; else cues.forEach((x, j) => fav[i + j] = true); });
  P.cues.splice(i, 1, ...cues); P.done = done; P.fav = fav; P.idx = i; P.ko = {};
  persist(); reNav(i); go(ni, false); $('type').focus();
};
/* 문장 수정: 음성인식이 잘못 적은 문장을 직접 고침. 완료·즐겨찾기 표시와 시간은 그대로 둠 */
let editing = null; // { i, text } 수정 중인 문장 번호와 고치기 전 내용
function endEdit() {
  if (!editing) return; editing = null;
  $('sheet').classList.remove('editing');
}
function editFit() { const t = $('editText'); t.style.height = 'auto'; t.style.height = t.scrollHeight + 2 + 'px'; }
function editMsg(t) { $('editMsg').textContent = t || ''; }
$('bEdit').onclick = () => {
  const i = cur(), t = $('editText'); editing = { i, text: P.cues[i].text };
  $('sheet').classList.add('editing'); t.value = editing.text; editMsg(); render(); editFit(); t.focus();
};
function cancelEdit() { endEdit(); render(); $('type').focus(); }
function saveEdit() {
  if (!editing) return;
  const text = $('editText').value.replace(/\s+/g, ' ').trim(), c = P.cues[editing.i];
  if (!letters(text).length) return editMsg('영어 문장을 입력해 주세요.');
  if (!c || c.text !== editing.text) return editMsg('다른 기기에서 이 문장이 바뀌었습니다. 취소한 뒤 다시 수정해 주세요.');
  if (text === c.text) return cancelEdit();
  const old = letters(c.text), now = letters(text), full = pos >= old.length, w = retime(c, text);
  c.text = text; if (w) c.w = w; else delete c.w;
  // 이미 맞힌 앞부분은 고친 문장과 글자가 같은 데까지만 유지
  if (full) pos = now.length; else { let k = 0; while (k < pos && old[k] === now[k]) k++; pos = k; }
  endEdit(); persist(); render(); $('type').focus();
  if (!full && pos >= now.length) complete();
}
$('bEditSave').onclick = saveEdit; $('bEditCancel').onclick = cancelEdit;
$('editText').addEventListener('input', () => { editFit(); editMsg(); });
$('editText').addEventListener('keydown', e => {
  if (e.isComposing) return;
  if (e.key === 'Enter') { e.preventDefault(); saveEdit(); } else if (e.key === 'Escape') { e.preventDefault(); cancelEdit(); }
});
$('bList').onclick = () => { filter = 'all'; renderProj(); show('proj'); };
$('speed').onchange = () => { cfg.speed = $('speed').value; saveCfg(); (editing ? $('editText') : $('type')).focus(); };
$('oAuto').onchange = () => { cfg.auto = $('oAuto').checked; saveCfg(); };
$('oOffset').onchange = () => { P.offset = +$('oOffset').value || 0; persist(); };

/* ---------------- 단어장 (네이버 사전 링크, 무료) ---------------- */
/* 프로젝트 메모 (문장 이동과 무관하게 누적, 프로젝트와 함께 동기화) */
let memoT = 0;
function bindMemo(id, st) {
  $(id).addEventListener('input', () => {
    if (!P) return; P.memo = $(id).value; $(st).textContent = '저장 중…';
    clearTimeout(memoT); memoT = setTimeout(() => { persist(); $(st).textContent = '저장됨'; }, 600);
  });
}
bindMemo('memo', 'memoSt'); bindMemo('pmemo', 'pmemoSt');
function renderMemo() { const v = (P && P.memo) || ''; if (document.activeElement !== $('memo')) $('memo').value = v; if (document.activeElement !== $('pmemo')) $('pmemo').value = v; $('memoSt').textContent = ''; $('pmemoSt').textContent = ''; }

/* ---------------- 동기화 (구글 드라이브, drive.file 권한: 이 앱이 만든 파일만 접근) ---------------- */
const API = 'https://www.googleapis.com/drive/v3', UP = 'https://www.googleapis.com/upload/drive/v3';
const gd = {
  tok: ls.get('dn:gtok'), client: null, folder: null,
  ok() { return !!(this.tok && this.tok.exp > Date.now() + 60000); },
  init() {
    if (!cfg.gClient || !window.google || !google.accounts) return false;
    this.client = google.accounts.oauth2.initTokenClient({
      client_id: cfg.gClient, scope: 'https://www.googleapis.com/auth/drive.file',
      callback: r => {
        if (r.error) { syncSt('구글 연결 실패', 'bad'); return; }
        this.tok = { t: r.access_token, exp: Date.now() + (r.expires_in - 60) * 1000 }; ls.set('dn:gtok', this.tok);
        renderSet(); syncAll();
      },
    });
    return true;
  },
  connect() { if (!this.client && !this.init()) { alertSet('구글 로그인 모듈을 불러오지 못했습니다. 인터넷 연결과 Client ID를 확인해 주세요.'); return; } this.client.requestAccessToken({ prompt: this.tok ? '' : 'consent' }); },
  async req(url, opt = {}) {
    if (!this.ok()) throw new Error('구글 연결이 끊겼습니다. 오른쪽 위 "구글 연결"을 눌러 주세요.');
    const r = await fetch(url, { ...opt, headers: { Authorization: 'Bearer ' + this.tok.t, ...(opt.headers || {}) } });
    if (r.status === 401) { this.tok = null; ls.set('dn:gtok', null); updSync(); throw new Error('구글 연결이 만료됐습니다. "구글 연결"을 다시 눌러 주세요.'); }
    if (!r.ok) throw new Error('구글 드라이브 오류 ' + r.status + ': ' + (await r.text()).slice(0, 200));
    return r;
  },
  async ensureFolder() {
    if (this.folder) return this.folder;
    const q = encodeURIComponent("name='받아쓰기 노트' and mimeType='application/vnd.google-apps.folder' and trashed=false");
    const j = await (await this.req(API + '/files?q=' + q + '&fields=files(id)&spaces=drive')).json();
    if (j.files.length) return (this.folder = j.files[0].id);
    const c = await (await this.req(API + '/files?fields=id', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '받아쓰기 노트', mimeType: 'application/vnd.google-apps.folder' }) })).json();
    return (this.folder = c.id);
  },
  async list() {
    const f = await this.ensureFolder(); let out = [], page = '';
    do {
      const q = encodeURIComponent("'" + f + "' in parents and trashed=false");
      const j = await (await this.req(API + '/files?q=' + q + '&pageSize=1000&fields=nextPageToken,files(id,name,appProperties)' + (page ? '&pageToken=' + page : ''))).json();
      out = out.concat(j.files); page = j.nextPageToken;
    } while (page);
    return out;
  },
  async putJson(id, name, obj, props) {
    const meta = id ? { appProperties: props } : { name, parents: [await this.ensureFolder()], appProperties: props, mimeType: 'application/json' };
    const bd = 'dn' + Math.random().toString(36).slice(2);
    const body = '--' + bd + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(meta) + '\r\n--' + bd + '\r\nContent-Type: application/json\r\n\r\n' + JSON.stringify(obj) + '\r\n--' + bd + '--';
    const r = await this.req(UP + '/files' + (id ? '/' + id : '') + '?uploadType=multipart&fields=id', { method: id ? 'PATCH' : 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + bd }, body });
    return (await r.json()).id;
  },
  async getJson(id) { return await (await this.req(API + '/files/' + id + '?alt=media')).json(); },
  async uploadBig(name, blob, props, onProg) {
    const init = await this.req(UP + '/files?uploadType=resumable&fields=id', { method: 'POST', headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': blob.type || 'application/octet-stream', 'X-Upload-Content-Length': String(blob.size) }, body: JSON.stringify({ name, parents: [await this.ensureFolder()], appProperties: props }) });
    const loc = init.headers.get('Location'); if (!loc) throw new Error('업로드 주소를 받지 못했습니다.');
    const CH = 16 * 256 * 1024 * 4; let off = 0;
    for (;;) {
      const end = Math.min(off + CH, blob.size);
      const r = await fetch(loc, { method: 'PUT', headers: { 'Content-Range': 'bytes ' + off + '-' + (end - 1) + '/' + blob.size }, body: blob.slice(off, end) });
      if (r.status === 200 || r.status === 201) { onProg && onProg(1); return (await r.json()).id; }
      if (r.status !== 308) throw new Error('업로드 오류 ' + r.status);
      const rg = r.headers.get('Range'); off = rg ? +rg.split('-')[1] + 1 : end; onProg && onProg(off / blob.size);
    }
  },
  async download(id, onProg) {
    const r = await this.req(API + '/files/' + id + '?alt=media');
    const len = +r.headers.get('Content-Length') || 0;
    if (!r.body || !len) return await r.blob();
    const rd = r.body.getReader(), parts = []; let got = 0;
    for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; onProg && onProg(got / len); }
    return new Blob(parts);
  },
  async del(id) { await this.req(API + '/files/' + id, { method: 'DELETE' }); },
  async quota() { const j = await (await this.req(API + '/about?fields=storageQuota')).json(); return { usage: +j.storageQuota.usage, limit: +(j.storageQuota.limit || 0) }; },
};
let syncing = false, fileIds = {};
function syncSt(t, cls) { $('syncSt').textContent = t; $('syncSt').className = 'sync ' + (cls || ''); }
function updSync() {
  const need = cfg.gClient && !gd.ok();
  $('bConnect').classList.toggle('hide', !need);
  if (!cfg.gClient) syncSt('동기화 꺼짐'); else if (need) syncSt('연결 필요', 'bad');
}
async function pushProject(p) {
  if (!gd.ok() || p.demo) return;
  syncSt('저장 중…');
  try { fileIds[p.id] = await gd.putJson(fileIds[p.id], 'proj-' + p.id + '.json', p, { dnType: 'proj', pid: p.id, updated: String(p.updated) }); syncSt('동기화됨', 'on'); }
  catch (e) { syncSt('동기화 실패', 'bad'); updSync(); }
}
async function syncAll() {
  if (!gd.ok() || syncing) { updSync(); return; } syncing = true; syncSt('동기화 중…');
  try {
    const files = (await gd.list()).filter(f => f.appProperties && f.appProperties.dnType === 'proj');
    const locals = await db.all(), lmap = new Map(locals.map(p => [p.id, p])), seen = new Set();
    for (const f of files) {
      const pid = f.appProperties.pid, ru = +f.appProperties.updated || 0; fileIds[pid] = f.id; seen.add(pid);
      const lp = lmap.get(pid);
      if (!lp || ru > (lp.updated || 0)) { const rp = await gd.getJson(f.id); await db.put(rp); if (P && P.id === pid) P = rp; }
      else if ((lp.updated || 0) > ru) await pushProject(lp);
    }
    for (const lp of locals) if (!lp.demo && !seen.has(lp.id)) await pushProject(lp);
    syncSt('동기화됨', 'on');
    if (view === 'home') renderHome(); if (view === 'proj') renderProj();
  } catch (e) { syncSt('동기화 실패', 'bad'); }
  syncing = false; updSync();
  retryPending();
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncAll(); });

/* ---------------- 설정 화면 ---------------- */
function alertSet(t) { $('authMsg').textContent = t; }
function renderSet() {
  $('gId').value = cfg.gClient;
  $('gPill').textContent = !cfg.gClient ? '미설정' : gd.ok() ? '연결됨' : '연결 필요';
  $('bGConnect').disabled = !cfg.gClient;
  updSync();
}
$('bGSave').onclick = () => {
  const v = $('gId').value.trim();
  if (v && !/\.apps\.googleusercontent\.com$/.test(v)) { alertSet('Client ID는 ….apps.googleusercontent.com 으로 끝나야 합니다.'); return; }
  cfg.gClient = v; saveCfg(); gd.client = null; gd.init(); renderSet(); alertSet(v ? '저장했습니다. 아래 "구글 계정 연결"을 누르세요.' : '');
};
$('bGConnect').onclick = () => gd.connect();
$('bConnect').onclick = () => gd.connect();
$('bCodeCopy').onclick = async () => {
  try { await navigator.clipboard.writeText(cfg.gClient); alertSet('Client ID를 복사했습니다. 아이패드 설정 화면에 붙여넣으세요.'); }
  catch { alertSet('Client ID: ' + cfg.gClient); }
};
$('bWhSave').onclick = async () => {
  cfg.helper = $('wUrl').value.trim() || 'http://localhost:8765'; saveCfg(); $('whMsg').textContent = '확인 중…';
  const ok = await checkHelper(); $('whPill').textContent = ok ? '연결됨' : '연결 안 됨';
  $('whMsg').textContent = ok ? '연결됐습니다. 첫 화면에서 새 프로젝트를 만들 수 있습니다.' : '연결되지 않았습니다. PC에서 start.bat 창이 켜져 있는지, 브라우저가 "로컬 네트워크 접근"을 물으면 허용했는지 확인하세요.';
};

/* ---------------- 시작 ---------------- */
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
(async () => {
  idb = await openDB();
  history.replaceState({ v: 'home' }, '', '#home');
  const waitG = () => new Promise(res => { let n = 0; const t = setInterval(() => { if ((window.google && google.accounts) || ++n > 50) { clearInterval(t); res(); } }, 100); });
  renderHome(); renderSet(); waitG().then(() => { gd.init(); if (gd.ok()) syncAll(); else updSync(); });
})();
