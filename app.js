'use strict';

// 購入依頼メモ（タブレット用 Web 版）
// 出先で商品ページの URL をメモ → Google スプレッドシート経由で自宅 PC の「購入依頼リスト」へ届ける。

const KEY = 'kounyu-memo-v1';
const URL_RE = /https?:\/\/[^\s<>"'「」]+/g;

const $ = (id) => document.getElementById(id);
let state = load();
let editingId = null;
let syncing = false;
let lastError = '';

function load() {
  const empty = { config: { scriptUrl: '', token: '' }, items: [], lastProject: '', lastSync: 0 };
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s && Array.isArray(s.items)) return Object.assign(empty, s, { config: Object.assign(empty.config, s.config) });
  } catch (e) { /* 壊れていたら空から */ }
  return empty;
}
function save() { localStorage.setItem(KEY, JSON.stringify(state)); }
function configured() { return !!(state.config.scriptUrl && state.config.token); }
function newId() { return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8); }
function urlsIn(text) { return Array.from(new Set((String(text || '').match(URL_RE) || []).map(cleanUrl))); }
function cleanUrl(u) { return u.replace(/[)\]。、，,.]+$/, ''); }

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2600);
}

function fmtTime(ms) {
  const d = new Date(ms);
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0');
}
function fmtDay(ms) {
  const d = new Date(ms);
  return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate();
}
function hostOf(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return u; } }

// ---------- 画面 ----------

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function render() {
  const list = $('list');
  list.textContent = '';
  const items = state.items.slice().sort((a, b) => b.createdAt - a.createdAt);
  if (!items.length) {
    list.appendChild(el('p', 'empty', 'まだ商品はありません。\n上の欄に URL を貼り付けるか、Chrome の「共有」から保存してください。'));
  }
  let day = '';
  for (const it of items) {
    const d = fmtDay(it.createdAt);
    if (d !== day) { day = d; list.appendChild(el('div', 'day', d)); }
    const card = el('div', 'item');
    const body = el('div', 'body');
    body.appendChild(el('div', 't', it.title || hostOf(it.url)));
    const a = el('a', 'u', it.url);
    a.href = it.url; a.target = '_blank'; a.rel = 'noopener';
    a.addEventListener('click', (e) => e.stopPropagation());
    body.appendChild(a);
    const meta = el('div', 'meta');
    if (it.qty > 1) meta.appendChild(el('span', 'tag qty', it.qty + '個'));
    if (it.project) meta.appendChild(el('span', 'tag', it.project));
    if (it.memo) meta.appendChild(el('span', 'tag', it.memo));
    if (meta.childNodes.length) body.appendChild(meta);
    card.appendChild(body);
    card.appendChild(el('span', 'badge ' + (it.synced ? 'sent' : 'pending'), it.synced ? '送信済み' : '未送信'));
    card.addEventListener('click', () => openItem(it));
    list.appendChild(card);
  }
  $('btnClean').disabled = !state.items.some((i) => i.synced);
  $('btnMail').disabled = !state.items.length;
  renderStatus();
}

function renderStatus() {
  const s = $('status');
  s.textContent = '';
  s.className = 'status';
  const pending = state.items.filter((i) => !i.synced).length;
  let msg;
  if (!configured()) {
    msg = 'PC への送り先が未設定です。「設定」から登録してください（保存はできます）。';
    s.classList.add('warn');
  } else if (syncing) {
    msg = '送信中…';
  } else if (lastError) {
    const net = /通信|オフライン/.test(lastError);
    msg = lastError + (pending ? '（未送信 ' + pending + ' 件。' + (net ? 'つながると自動で送ります' : '「設定」を確認してください') + '）' : '');
    s.classList.add('warn');
  } else if (pending) {
    msg = '未送信 ' + pending + ' 件';
    s.classList.add('warn');
  } else if (!state.items.length) {
    msg = 'PC との連携は設定済みです';
    s.classList.add('ok');
  } else {
    msg = 'すべて送信済み。PC の「購入依頼リスト」が受け取ります' + (state.lastSync ? '（' + fmtTime(state.lastSync) + '）' : '');
    s.classList.add('ok');
  }
  s.appendChild(el('span', 'msg', msg));
  if (configured() && pending && !syncing) {
    const b = el('button', 'text', '今すぐ送る');
    b.type = 'button';
    b.addEventListener('click', () => sync(true));
    s.appendChild(b);
  } else if (!configured()) {
    const b = el('button', 'text', '設定');
    b.type = 'button';
    b.addEventListener('click', openSettings);
    s.appendChild(b);
  }
}

// ---------- 保存・編集 ----------

function fillProjects() {
  const dl = $('projects');
  dl.textContent = '';
  const names = Array.from(new Set(state.items.map((i) => i.project).filter(Boolean)));
  for (const n of names) { const o = document.createElement('option'); o.value = n; dl.appendChild(o); }
}

function openItem(it) {
  editingId = it ? it.id : null;
  $('dlgItemTitle').textContent = it ? '修正' : '保存';
  $('btnDelete').style.display = it ? '' : 'none';
  $('fUrl').value = it ? it.url : '';
  $('fUrlView').textContent = '';
  $('fTitle').value = it ? it.title : '';
  $('fQty').value = it ? it.qty : 1;
  $('fMemo').value = it ? it.memo : '';
  $('fProject').value = it ? it.project : (state.lastProject || '');
  fillProjects();
  $('dlgItem').showModal();
}

function openNew(url, title) {
  const same = state.items.find((i) => i.url === url);
  if (same) {
    toast('この URL は保存済みです');
    openItem(same);
    return;
  }
  openItem(null);
  $('fUrl').value = url;
  $('fTitle').value = title || '';
  // URL は入っているので、すぐメモを書けるようにする
  setTimeout(() => $('fMemo').focus(), 50);
}

function addQuick(url, title) {
  if (state.items.some((i) => i.url === url)) return false;
  state.items.push({ id: newId(), createdAt: Date.now(), url, title: title || '', qty: 1, memo: '', project: state.lastProject || '', synced: false, rev: 1 });
  return true;
}

function clampQty(v) { const n = parseInt(v, 10); return isNaN(n) ? 1 : Math.max(1, Math.min(9999, n)); }

function saveItem() {
  const url = urlsIn($('fUrl').value)[0];
  if (!url) { toast('URL が正しくありません'); return false; }
  const data = {
    url,
    title: $('fTitle').value.trim(),
    qty: clampQty($('fQty').value),
    memo: $('fMemo').value.trim(),
    project: $('fProject').value.trim(),
  };
  state.lastProject = data.project;
  if (editingId) {
    const it = state.items.find((i) => i.id === editingId);
    if (it) Object.assign(it, data, { synced: false, rev: (it.rev || 0) + 1 });
  } else {
    state.items.push(Object.assign({ id: newId(), createdAt: Date.now(), synced: false, rev: 1 }, data));
  }
  save();
  render();
  toast('保存しました');
  sync();
  return true;
}

function deleteItem() {
  const it = state.items.find((i) => i.id === editingId);
  if (!it) return;
  const note = it.synced ? '\n（PC 側へは送信済みです。PC 側の一覧からは消えません）' : '';
  if (!confirm('この商品を削除しますか？' + note)) return;
  state.items = state.items.filter((i) => i.id !== editingId);
  save();
  $('dlgItem').close();
  render();
}

// ---------- 送信（Google Apps Script） ----------

async function sync(manual) {
  if (!configured() || syncing) return;
  const pending = state.items.filter((i) => !i.synced);
  if (!pending.length) { if (manual) toast('未送信の商品はありません'); return; }
  if (!navigator.onLine) { lastError = 'オフラインです'; renderStatus(); return; }
  syncing = true;
  renderStatus();
  const sent = new Map(pending.map((i) => [i.id, i.rev]));
  try {
    const res = await fetch(state.config.scriptUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        token: state.config.token,
        action: 'add',
        items: pending.map((i) => ({ id: i.id, createdAt: i.createdAt, url: i.url, title: i.title, qty: i.qty, memo: i.memo, project: i.project })),
      }),
    });
    const r = await res.json();
    if (!r.ok) throw new Error(r.error === 'token' ? '合言葉が違います' : '受け口のエラー（' + r.error + '）');
    for (const it of state.items) {
      if (sent.has(it.id) && sent.get(it.id) === it.rev) it.synced = true;
    }
    state.lastSync = Date.now();
    lastError = '';
    save();
    if (manual) toast('送信しました');
  } catch (e) {
    lastError = e instanceof SyntaxError || e instanceof TypeError ? '送信できませんでした（通信エラー）' : '送信できませんでした：' + e.message;
  } finally {
    syncing = false;
    render();
  }
}

// ---------- 設定 ----------

function openSettings() {
  $('sUrl').value = state.config.scriptUrl;
  $('sToken').value = state.config.token;
  $('testResult').textContent = '';
  $('dlgSettings').showModal();
}

async function testConnection() {
  const u = $('sUrl').value.trim();
  const t = $('sToken').value.trim();
  const out = $('testResult');
  if (!u || !t) { out.textContent = '受け口の URL と合言葉を入れてください'; return; }
  out.textContent = '確認中…';
  try {
    const res = await fetch(u + (u.includes('?') ? '&' : '?') + 'action=ping&token=' + encodeURIComponent(t));
    const r = await res.json();
    out.textContent = r.ok ? '○ つながりました' : (r.error === 'token' ? '× 合言葉が違います' : '× エラー：' + r.error);
  } catch (e) {
    out.textContent = '× つながりません（URL を確認してください）';
  }
}

function applySetupFragment() {
  const m = location.hash.match(/^#setup=([A-Za-z0-9_-]+)/);
  if (!m) return;
  try {
    let b = m[1].replace(/-/g, '+').replace(/_/g, '/');
    while (b.length % 4) b += '=';
    const bytes = Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
    const cfg = JSON.parse(new TextDecoder().decode(bytes));
    if (cfg.u && cfg.t) {
      state.config.scriptUrl = String(cfg.u);
      state.config.token = String(cfg.t);
      lastError = '';
      save();
      toast('PC との連携を設定しました');
    }
  } catch (e) {
    toast('設定用リンクが読み取れませんでした');
  }
  history.replaceState(null, '', location.pathname);
}

// ---------- 共有（Chrome の「共有」→ このアプリ） ----------

function handleShare() {
  const p = new URLSearchParams(location.search);
  if (!p.has('url') && !p.has('text') && !p.has('title')) return;
  const all = [p.get('url'), p.get('text'), p.get('title')].join(' ');
  const urls = urlsIn(all);
  let title = (p.get('title') || '').trim();
  if (urls.includes(title)) title = '';
  history.replaceState(null, '', location.pathname);
  if (!urls.length) { toast('共有された内容に URL がありませんでした'); return; }
  if (urls.length === 1) { openNew(urls[0], title); return; }
  let n = 0;
  for (const u of urls) if (addQuick(u, '')) n++;
  save(); render(); sync();
  toast(n + ' 件保存しました');
}

// ---------- 貼り付け ----------

function takeInput(text) {
  const urls = urlsIn(text);
  if (!urls.length) { toast('URL が見つかりません'); return; }
  $('urlInput').value = '';
  if (urls.length === 1) { openNew(urls[0], ''); return; }
  let n = 0;
  for (const u of urls) if (addQuick(u, '')) n++;
  save(); render(); sync();
  toast(n + ' 件保存しました');
}

async function pasteFromClipboard() {
  try {
    const text = await navigator.clipboard.readText();
    if (text) { takeInput(text); return; }
  } catch (e) { /* 許可されていない */ }
  $('urlInput').focus();
  toast('入力欄を長押しして「貼り付け」してください');
}

// ---------- 片付け・予備のメール ----------

function cleanSent() {
  const n = state.items.filter((i) => i.synced).length;
  if (!n) return;
  if (!confirm('送信済みの ' + n + ' 件を、このタブレットの一覧から消しますか？\n（PC 側のデータはそのままです）')) return;
  state.items = state.items.filter((i) => !i.synced);
  save();
  render();
}

function mailFallback() {
  const items = state.items.slice().sort((a, b) => a.createdAt - b.createdAt);
  if (!items.length) return;
  const lines = items.map((i) => {
    const extra = [i.qty > 1 ? i.qty + '個' : '', i.project, i.memo].filter(Boolean).join(' / ');
    return (i.title ? i.title + '\n' : '') + i.url + (extra ? '\n（' + extra + '）' : '');
  });
  const body = lines.join('\n\n');
  location.href = 'mailto:?subject=' + encodeURIComponent('購入依頼メモ') + '&body=' + encodeURIComponent(body);
}

// ---------- 起動 ----------

function bind() {
  $('btnSettings').addEventListener('click', openSettings);
  $('btnPaste').addEventListener('click', pasteFromClipboard);
  $('urlInput').addEventListener('paste', (e) => {
    const text = (e.clipboardData || window.clipboardData).getData('text');
    if (urlsIn(text).length) { e.preventDefault(); takeInput(text); }
  });
  $('urlInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); takeInput($('urlInput').value); } });
  $('urlInput').addEventListener('change', () => { if (urlsIn($('urlInput').value).length) takeInput($('urlInput').value); });

  $('fUrl').addEventListener('input', () => { $('fUrlView').textContent = ''; });
  $('qMinus').addEventListener('click', () => { $('fQty').value = clampQty($('fQty').value) - 1 || 1; });
  $('qPlus').addEventListener('click', () => { $('fQty').value = Math.min(9999, clampQty($('fQty').value) + 1); });
  $('formItem').addEventListener('submit', (e) => { e.preventDefault(); if (saveItem()) $('dlgItem').close(); });
  $('btnCancel').addEventListener('click', () => $('dlgItem').close());
  $('btnDelete').addEventListener('click', deleteItem);

  $('btnTest').addEventListener('click', testConnection);
  $('btnSettingsCancel').addEventListener('click', () => $('dlgSettings').close());
  $('formSettings').addEventListener('submit', (e) => {
    e.preventDefault();
    state.config.scriptUrl = $('sUrl').value.trim();
    state.config.token = $('sToken').value.trim();
    lastError = '';
    save();
    $('dlgSettings').close();
    render();
    sync();
  });

  $('btnClean').addEventListener('click', cleanSent);
  $('btnMail').addEventListener('click', mailFallback);

  window.addEventListener('online', () => { lastError = ''; sync(); });
  window.addEventListener('offline', renderStatus);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(); });
  window.addEventListener('storage', (e) => { if (e.key === KEY) { state = load(); render(); } });
  setInterval(() => sync(), 30000);
}

bind();
applySetupFragment();
render();
handleShare();
sync();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
