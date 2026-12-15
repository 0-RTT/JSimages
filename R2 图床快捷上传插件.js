// ==UserScript==
// @name         R2 图床快捷上传
// @namespace    https://github.com/0-RTT/JSimages
// @version      2.7.8
// @description  单击上传、长按设置、拖动换位（左右吸附，压缩 + 缓存 + 同批去重）
// @author       You
// @match        https://www.nodeseek.com/*
// @match        https://nodeseek.com/*
// @match        https://www.yaohuo.me/*
// @match        https://yaohuo.me/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_setClipboard
// @grant        GM_xmlhttpRequest
// @connect      *
// @run-at       document-end
// ==/UserScript==

(function () {
  'use strict';

  if (window.top !== window.self) return;

  /* =========================================================
     站点与格式
     ========================================================= */
  const HOST = location.hostname;
  const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg']);
  const COMPRESSIBLE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'bmp']);
  const ALLOWED_EXT = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'mp4', 'avi', 'mov', 'webm']);

  function fileExt(name) {
    const s = String(name || '');
    const i = s.lastIndexOf('.');
    return i > 0 ? s.slice(i + 1).toLowerCase() : '';
  }

  // isImage 由上传时的文件类型决定，不靠 URL 后缀猜（无后缀 / 带 ?query 的 URL 也能正确格式化）
  function formatForSite(url, isImage) {
    if (!url) return url;
    if (!isImage) {
      const clean = url.split(/[?#]/)[0];
      if (!IMAGE_EXT.has(fileExt(clean))) return url;
    }
    if (HOST.includes('nodeseek')) return '![image](' + url + ')';
    if (HOST.includes('yaohuo')) return '[img]' + url + '[/img]';
    return url;
  }

  /* =========================================================
     存储（内存缓存，避免每次操作都读 GM/localStorage）
     ========================================================= */
  const STORE_KEY = 'r2_upload_cfg_v2';
  const HISTORY_KEY = 'r2_upload_history_v2';
  const POS_KEY = 'r2_fab_pos_v2';
  const HISTORY_MAX = 30;

  const DEFAULT_CFG = {
    apiUrl: '',
    username: '',
    password: '',
    compress: true,
    compressQuality: 0.75
  };

  const HAS_GM = typeof GM_getValue === 'function' && typeof GM_setValue === 'function';

  function storeGet(key, fallback) {
    try {
      if (HAS_GM) return GM_getValue(key, fallback);
      const raw = localStorage.getItem(key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch { return fallback; }
  }
  function storeSet(key, value) {
    try {
      if (HAS_GM) GM_setValue(key, value);
      else localStorage.setItem(key, JSON.stringify(value));
    } catch {}
  }

  let cfgCache = null;
  function readCfg() {
    if (!cfgCache) {
      const raw = storeGet(STORE_KEY, null);
      cfgCache = Object.assign({}, DEFAULT_CFG, (raw && typeof raw === 'object') ? raw : {});
      const q = Number(cfgCache.compressQuality);
      cfgCache.compressQuality = (q > 0 && q <= 1) ? q : DEFAULT_CFG.compressQuality;
    }
    return Object.assign({}, cfgCache);
  }
  function writeCfg(cfg) {
    cfgCache = Object.assign({}, DEFAULT_CFG, cfg);
    storeSet(STORE_KEY, cfgCache);
  }
  function hasValidCfg() { return !!readCfg().apiUrl; }

  let historyCache = null;
  function readHistory() {
    if (!historyCache) {
      const raw = storeGet(HISTORY_KEY, []);
      historyCache = (Array.isArray(raw) ? raw : [])
        .map((item) => typeof item === 'string'
          ? { url: item, hash: '', name: '', size: 0, ts: 0 }
          : item)
        .filter((item) => item && typeof item.url === 'string');
    }
    return historyCache;
  }
  function writeHistory(list) {
    historyCache = list;
    storeSet(HISTORY_KEY, list);
  }
  // defer=true 时只改内存，整批上传结束后统一落盘一次
  function pushHistory(entry, defer) {
    const list = readHistory();
    const idx = list.findIndex((x) =>
      (entry.hash && x.hash) ? x.hash === entry.hash : x.url === entry.url);
    if (idx !== -1) list.splice(idx, 1);
    list.unshift(entry);
    if (list.length > HISTORY_MAX) list.length = HISTORY_MAX;
    if (!defer) storeSet(HISTORY_KEY, list);
  }
  function flushHistory() { storeSet(HISTORY_KEY, readHistory()); }

  function readPos() { return storeGet(POS_KEY, null); }
  function writePos(pos) { storeSet(POS_KEY, pos); }

  /* =========================================================
     压缩
     - FileReader 解码（与旧版一致，兼容 X/Via 的 WebView）
     - 透明 PNG 先铺白底再转 JPEG，不再变黑底
     - 超大图最长边限 4096
     ========================================================= */
  const COMPRESS_MIN_BYTES = 0; // 与旧版一致：可压缩图片一律压缩，上传体积保持旧版水平
  const COMPRESS_MAX_DIM = 4096;

  function shouldCompressFile(file, cfg) {
    if (!cfg.compress || !file || file.size <= COMPRESS_MIN_BYTES) return false;
    const type = file.type || '';
    if (!type.startsWith('image/')) return false;
    if (type === 'image/gif' || type === 'image/svg+xml') return false;
    const ext = fileExt(file.name);
    if (ext && !COMPRESSIBLE_EXT.has(ext)) return false;
    return true;
  }

  function decodeImage(file) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('图片解码失败'));
      const reader = new FileReader();
      reader.onload = (e) => { image.src = e.target.result; };
      reader.onerror = () => reject(new Error('文件读取失败'));
      reader.readAsDataURL(file);
    });
  }

  async function compressImage(file, quality) {
    const src = await decodeImage(file);
    try {
      const sw = src.naturalWidth || src.width;
      const sh = src.naturalHeight || src.height;
      if (!sw || !sh) throw new Error('图片解码失败');
      const scale = Math.min(1, COMPRESS_MAX_DIM / Math.max(sw, sh));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(sw * scale));
      canvas.height = Math.max(1, Math.round(sh * scale));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', quality));
      if (!blob) throw new Error('压缩失败');
      const baseName = file.name.replace(/\.[^.]+$/, '') || 'image';
      return new File([blob], baseName + '.jpg', { type: 'image/jpeg' });
    } finally {}
  }

  async function maybeCompress(file, cfg) {
    if (!shouldCompressFile(file, cfg)) return { file, compressed: false };
    try {
      const out = await compressImage(file, cfg.compressQuality);
      if (out.size >= file.size) return { file, compressed: false };
      return { file: out, compressed: true };
    } catch (e) {
      console.warn('[R2] 压缩失败，使用原图:', e);
      return { file, compressed: false };
    }
  }

  /* =========================================================
     文件指纹（SHA-256，只算内容）
     - 不再拼文件名：同一张图改名也能命中缓存
     - 不再把整个文件复制一份拼前缀：峰值内存减半
     注意：与旧版 hash 不兼容，升级后旧缓存会一次性失效，重新上传一遍后恢复
     ========================================================= */
  async function fileHash(file) {
    if (!file || !file.size) return '';
    try {
      if (!(window.crypto && window.crypto.subtle)) return '';
      const buf = await file.arrayBuffer();
      const digest = await window.crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    } catch (e) {
      console.warn('[R2] 计算文件指纹失败:', e);
      return '';
    }
  }

  function isImageFile(file) {
    return (file.type || '').startsWith('image/') || IMAGE_EXT.has(fileExt(file.name));
  }
  function shouldCacheFile(file) { return isImageFile(file); }

  /* =========================================================
     可编辑元素追踪
     ========================================================= */
  let lastFocusedEditable = null;

  function isEditable(el) {
    if (!el || !el.isConnected || el.disabled || el.readOnly) return false;
    if (el.tagName === 'TEXTAREA') return true;
    if (el.tagName === 'INPUT') {
      // 只认纯文本框，避免把图片链接插进搜索框/密码框
      const type = (el.type || 'text').toLowerCase();
      return type === 'text' || type === '';
    }
    return !!el.isContentEditable;
  }
  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }
  function pickTarget() {
    const active = document.activeElement;
    if (isEditable(active) && isVisible(active)) return active;
    if (isEditable(lastFocusedEditable) && isVisible(lastFocusedEditable)) return lastFocusedEditable;
    return null;
  }

  function dispatchInput(el, text) {
    try {
      el.dispatchEvent(new InputEvent('input', {
        bubbles: true, inputType: 'insertText', data: text
      }));
    } catch {
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  function insertIntoEditable(el, text) {
    if (!el || !el.isConnected) return false;
    try { el.focus({ preventScroll: false }); } catch { try { el.focus(); } catch {} }

    // execCommand 能保留撤销栈、触发框架的原生 input 事件，优先用
    try {
      if (document.execCommand('insertText', false, text)) return true;
    } catch {}

    const tag = el.tagName;
    if (tag === 'TEXTAREA' || tag === 'INPUT') {
      const proto = tag === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
      const value = el.value || '';
      const start = typeof el.selectionStart === 'number' ? el.selectionStart : value.length;
      const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : value.length;
      const newValue = value.slice(0, start) + text + value.slice(end);
      // 用原生 setter，React/Vue 受控组件才能感知到变化
      if (descriptor && descriptor.set) descriptor.set.call(el, newValue);
      else el.value = newValue;
      const caret = start + text.length;
      try { el.selectionStart = el.selectionEnd = caret; } catch {}
      dispatchInput(el, text);
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }

    if (el.isContentEditable) {
      try {
        const sel = window.getSelection();
        let range;
        if (sel && sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).commonAncestorContainer)) {
          range = sel.getRangeAt(0);
        } else {
          range = document.createRange();
          range.selectNodeContents(el);
          range.collapse(false);
        }
        range.deleteContents();
        const node = document.createTextNode(text);
        range.insertNode(node);
        range.setStartAfter(node);
        range.setEndAfter(node);
        sel.removeAllRanges();
        sel.addRange(range);
        dispatchInput(el, text);
        return true;
      } catch {}
    }
    return false;
  }

  /* =========================================================
     样式
     ========================================================= */
  const STYLE_ID = 'r2-upload-styles';
  const CSS = `
  .r2-fab-wrap, .r2-fab-wrap *, .r2-panel, .r2-panel *, .r2-toast, .r2-toast * {
    box-sizing:border-box;
  }

  .r2-fab-wrap{
    position:fixed;
    right:calc(20px + env(safe-area-inset-right, 0px));
    bottom:calc(90px + env(safe-area-inset-bottom, 0px));
    width:52px;height:52px;
    z-index:2147483000;
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
    font-size:14px;-webkit-tap-highlight-color:transparent;
    touch-action:none;
    transition:left .28s cubic-bezier(.22,1,.36,1),top .28s cubic-bezier(.22,1,.36,1);
  }
  .r2-fab-wrap.r2-fab-wrap--dragging{
    transition:none !important;
    will-change:transform;
  }
  .r2-fab-wrap.r2-fab-wrap--dragging .r2-fab{
    box-shadow:0 18px 42px -12px rgba(99,102,241,.8),
      inset 0 1px 0 rgba(255,255,255,.95),
      inset 0 0 0 2px rgba(129,140,248,.7);
  }

  .r2-fab{
    position:absolute;inset:0;
    width:100%;height:100%;border-radius:50%;border:none;cursor:pointer;
    display:flex;align-items:center;justify-content:center;color:#4338ca;
    padding:0;outline:none;
    background:linear-gradient(140deg,rgba(255,255,255,.9),rgba(255,255,255,.55));
    backdrop-filter:blur(16px) saturate(180%);-webkit-backdrop-filter:blur(16px) saturate(180%);
    box-shadow:0 12px 30px -10px rgba(15,23,42,.45),inset 0 1px 0 rgba(255,255,255,.95),
      inset 0 0 0 1px rgba(255,255,255,.6);
    transition:box-shadow .25s ease;
    touch-action:manipulation;-webkit-user-select:none;user-select:none;
    -webkit-touch-callout:none;-webkit-tap-highlight-color:transparent;
  }
  .r2-fab:hover{
    box-shadow:0 16px 38px -10px rgba(99,102,241,.7),
      inset 0 1px 0 rgba(255,255,255,.95),
      inset 0 0 0 1px rgba(255,255,255,.7);
  }
  .r2-fab:focus-visible{box-shadow:0 0 0 3px rgba(129,140,248,.55);}
  .r2-fab svg{width:24px;height:24px;display:block;pointer-events:none;}
  .r2-fab.r2-fab--busy{pointer-events:none;color:#6366f1;}
  .r2-fab.r2-fab--busy svg{animation:r2Spin 1.2s linear infinite;}
  @keyframes r2Spin{from{transform:rotate(0);}to{transform:rotate(360deg);}}
  /* 未配置提醒：只动 transform/opacity（合成器动画），不再逐帧重绘 box-shadow */
  .r2-fab.r2-fab--attention::after{
    content:'';position:absolute;inset:0;border-radius:50%;
    border:2px solid rgba(129,140,248,.75);pointer-events:none;
    animation:r2Pulse 1.8s ease-out infinite;
  }
  @keyframes r2Pulse{
    0%{transform:scale(1);opacity:.8;}
    100%{transform:scale(1.35);opacity:0;}
  }

  .r2-import-btn{
    position:absolute;top:50%;
    display:inline-flex;align-items:center;gap:7px;
    height:44px;padding:0 18px 0 16px;border-radius:22px;border:none;cursor:pointer;
    font-size:13.5px;font-weight:700;font-family:inherit;letter-spacing:.2px;color:#4338ca;
    white-space:nowrap;opacity:0;visibility:hidden;pointer-events:none;
    background:linear-gradient(140deg,rgba(255,255,255,.9),rgba(255,255,255,.55));
    backdrop-filter:blur(16px) saturate(180%);-webkit-backdrop-filter:blur(16px) saturate(180%);
    box-shadow:0 12px 30px -10px rgba(15,23,42,.45),inset 0 1px 0 rgba(255,255,255,.95),
      inset 0 0 0 1px rgba(255,255,255,.6);
    transition:opacity .32s ease,transform .42s cubic-bezier(.22,1,.36,1),box-shadow .25s ease,visibility 0s linear .42s;
    touch-action:manipulation;-webkit-tap-highlight-color:transparent;
    -webkit-user-select:none;user-select:none;
  }
  .r2-import-btn.show{opacity:1;visibility:visible;pointer-events:auto;transition-delay:0s;}
  .r2-fab-wrap[data-side="right"] .r2-import-btn{
    right:calc(100% + 10px);
    transform:translateY(-50%) translateX(14px) scale(.9);
    transform-origin:right center;
  }
  .r2-fab-wrap[data-side="right"] .r2-import-btn.show{
    transform:translateY(-50%) translateX(0) scale(1);
  }
  .r2-fab-wrap[data-side="left"] .r2-import-btn{
    left:calc(100% + 10px);
    transform:translateY(-50%) translateX(-14px) scale(.9);
    transform-origin:left center;
  }
  .r2-fab-wrap[data-side="left"] .r2-import-btn.show{
    transform:translateY(-50%) translateX(0) scale(1);
  }
  .r2-import-btn__icon{width:16px;height:16px;display:block;flex:0 0 auto;color:#4f46e5;}

  .r2-hidden-input{
    position:absolute !important;
    left:-9999px !important;top:0 !important;
    width:1px !important;height:1px !important;
    opacity:0 !important;
    pointer-events:none !important;
  }
  .r2-panel{
    position:fixed;right:calc(20px + env(safe-area-inset-right, 0px));
    bottom:calc(160px + env(safe-area-inset-bottom, 0px));width:340px;
    max-width:calc(100vw - 28px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px));
    max-height:calc(100vh - 240px);overflow-y:auto;-webkit-overflow-scrolling:touch;
    overscroll-behavior:contain;border-radius:22px;padding:16px;color:#1e293b;
    background:linear-gradient(140deg,rgba(255,255,255,.92),rgba(255,255,255,.66));
    backdrop-filter:blur(20px) saturate(180%);-webkit-backdrop-filter:blur(20px) saturate(180%);
    box-shadow:0 24px 60px -20px rgba(15,23,42,.55),inset 0 1px 0 rgba(255,255,255,.95),
      inset 0 -1px 0 rgba(255,255,255,.3),inset 0 0 0 1px rgba(255,255,255,.5);
    opacity:0;visibility:hidden;transform:translateY(10px) scale(.96);transform-origin:bottom right;pointer-events:none;
    transition:opacity .28s ease,transform .34s cubic-bezier(.22,1,.36,1),visibility 0s linear .34s;
    box-sizing:border-box;z-index:2147483000;
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
    font-size:14px;
  }
  .r2-panel.show{opacity:1;visibility:visible;transform:translateY(0) scale(1);pointer-events:auto;transition-delay:0s;}
  .r2-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;}
  .r2-title{font-weight:700;font-size:15px;color:#312e81;letter-spacing:.3px;}
  .r2-actions{display:flex;gap:6px;}
  .r2-mini{width:30px;height:30px;border-radius:10px;border:none;cursor:pointer;
    display:inline-flex;align-items:center;justify-content:center;color:#4338ca;padding:0;
    background:rgba(255,255,255,.72);
    box-shadow:inset 0 0 0 1px rgba(255,255,255,.7),0 4px 10px -6px rgba(15,23,42,.5);
    transition:transform .2s ease,background .2s ease;touch-action:manipulation;
    -webkit-tap-highlight-color:transparent;-webkit-user-select:none;user-select:none;}
  .r2-mini:hover{transform:translateY(-1px);background:rgba(255,255,255,.92);}
  .r2-mini svg{width:16px;height:16px;display:block;pointer-events:none;}
  .r2-form{display:flex;flex-direction:column;gap:10px;}
  .r2-field{display:flex;flex-direction:column;gap:4px;}
  .r2-label{font-size:12px;color:#475569;font-weight:600;}
  .r2-input{width:100%;padding:10px 12px;border-radius:12px;
    border:1px solid rgba(255,255,255,.72);background:rgba(255,255,255,.7);
    font-size:14px;font-family:inherit;color:#1e293b;outline:none;
    transition:border-color .2s,box-shadow .2s;box-sizing:border-box;-webkit-appearance:none;}
  .r2-input:focus{border-color:#818cf8;box-shadow:0 0 0 3px rgba(129,140,248,.25);}

  .r2-switch-row{
    display:flex;align-items:center;justify-content:space-between;
    padding:10px 12px;border-radius:12px;
    border:1px solid rgba(255,255,255,.72);background:rgba(255,255,255,.5);
    gap:10px;
  }
  .r2-switch-row .r2-switch-label{
    display:flex;flex-direction:column;gap:2px;flex:1;min-width:0;
  }
  .r2-switch-row .r2-switch-title{font-size:13px;font-weight:700;color:#334155;}
  .r2-switch-row .r2-switch-sub{font-size:11.5px;color:#64748b;line-height:1.4;}
  .r2-switch{
    position:relative;flex:0 0 auto;
    width:44px;height:26px;border-radius:999px;cursor:pointer;
    background:rgba(148,163,184,.5);
    box-shadow:inset 0 0 0 1px rgba(15,23,42,.08);
    transition:background .25s ease;
    -webkit-tap-highlight-color:transparent;
    -webkit-user-select:none;user-select:none;
  }
  .r2-switch::after{
    content:'';position:absolute;top:3px;left:3px;
    width:20px;height:20px;border-radius:50%;
    background:#ffffff;
    box-shadow:0 2px 6px rgba(15,23,42,.3);
    transition:transform .25s cubic-bezier(.22,1,.36,1);
  }
  .r2-switch.on{background:linear-gradient(135deg,#6366f1,#8b5cf6);}
  .r2-switch.on::after{transform:translateX(18px);}

  .r2-quality{
    display:flex;align-items:center;gap:6px;
    padding:8px 12px;border-radius:12px;
    border:1px solid rgba(255,255,255,.72);background:rgba(255,255,255,.5);
    opacity:0.45;pointer-events:none;transition:opacity .2s ease;
  }
  .r2-quality.enabled{opacity:1;pointer-events:auto;}
  .r2-quality-label{
    font-size:12px;font-weight:700;color:#475569;flex:0 0 auto;margin-right:2px;
  }
  .r2-quality-seg{flex:1;display:flex;gap:4px;}
  .r2-quality-seg button{
    flex:1;padding:6px 0;border:none;border-radius:8px;
    font-size:12px;font-weight:600;font-family:inherit;
    color:#475569;background:rgba(255,255,255,.7);
    box-shadow:inset 0 0 0 1px rgba(255,255,255,.7);
    cursor:pointer;transition:all .18s ease;
    -webkit-tap-highlight-color:transparent;
  }
  .r2-quality-seg button.active{
    color:#ffffff;
    background:linear-gradient(135deg,#6366f1,#8b5cf6);
    box-shadow:0 4px 10px -4px rgba(99,102,241,.8);
  }

  .r2-actions-row{display:flex;gap:8px;margin-top:6px;}
  .r2-btn{display:inline-flex;align-items:center;justify-content:center;
    padding:10px 16px;border:none;border-radius:12px;font-size:13px;font-weight:600;
    cursor:pointer;font-family:inherit;color:#3730a3;
    background:linear-gradient(140deg,rgba(255,255,255,.85),rgba(255,255,255,.5));
    box-shadow:inset 0 0 0 1px rgba(255,255,255,.7),0 6px 14px -10px rgba(15,23,42,.6);
    transition:transform .2s ease,color .2s ease;touch-action:manipulation;
    -webkit-tap-highlight-color:transparent;-webkit-user-select:none;user-select:none;}
  .r2-btn:hover{transform:translateY(-1px);color:#6d28d9;}
  .r2-btn:active{transform:translateY(0) scale(.97);}
  .r2-btn--primary{color:#fff;background:linear-gradient(135deg,#6366f1,#8b5cf6);
    box-shadow:0 10px 20px -10px rgba(99,102,241,.9);}
  .r2-btn--primary:hover{color:#fff;}

  .r2-toast-stack{position:fixed;top:calc(22px + env(safe-area-inset-top, 0px));
    right:calc(22px + env(safe-area-inset-right, 0px));z-index:2147483647;
    display:flex;flex-direction:column;align-items:flex-end;gap:10px;pointer-events:none;
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;}
  .r2-toast{display:flex;align-items:center;gap:10px;padding:11px 18px;border-radius:14px;
    font-size:13.5px;font-weight:600;color:#1e293b;max-width:min(80vw,320px);
    opacity:0;transform:translateY(-10px) scale(.96);
    transition:opacity .34s ease,transform .42s cubic-bezier(.22,1,.36,1);
    background:linear-gradient(140deg,rgba(255,255,255,.92),rgba(255,255,255,.62));
    backdrop-filter:blur(16px) saturate(180%);-webkit-backdrop-filter:blur(16px) saturate(180%);
    box-shadow:0 18px 44px -22px rgba(15,23,42,.6),inset 0 1px 0 rgba(255,255,255,.96),
      inset 0 0 0 1px rgba(255,255,255,.6);}
  .r2-toast.is-in{opacity:1;transform:translateY(0) scale(1);}
  .r2-toast.is-out{opacity:0;transform:translateY(-8px) scale(.97);}
  .r2-toast__dot{width:8px;height:8px;border-radius:50%;background:#3b82f6;
    box-shadow:0 0 9px 1px rgba(59,130,246,.85);flex:0 0 auto;}
  .r2-toast--success{color:#065f46;} .r2-toast--success .r2-toast__dot{background:#10b981;box-shadow:0 0 9px 1px rgba(16,185,129,.9);}
  .r2-toast--error{color:#991b1b;} .r2-toast--error .r2-toast__dot{background:#ef4444;box-shadow:0 0 9px 1px rgba(239,68,68,.9);}
  .r2-toast--warning{color:#92400e;} .r2-toast--warning .r2-toast__dot{background:#f59e0b;box-shadow:0 0 9px 1px rgba(245,158,11,.9);}

  @media (max-width:560px){
    .r2-fab-wrap{right:calc(14px + env(safe-area-inset-right, 0px));
      bottom:calc(78px + env(safe-area-inset-bottom, 0px));
      width:50px;height:50px;}
    .r2-fab svg{width:22px;height:22px;}
    .r2-import-btn{height:42px;padding:0 15px 0 13px;font-size:13px;border-radius:21px;}
    .r2-import-btn__icon{width:15px;height:15px;}
    .r2-panel{right:calc(14px + env(safe-area-inset-right, 0px));
      bottom:calc(148px + env(safe-area-inset-bottom, 0px));
      width:calc(100vw - 28px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px));
      max-width:none;max-height:calc(100vh - 220px);padding:14px;border-radius:20px;}
    .r2-toast-stack{top:calc(14px + env(safe-area-inset-top, 0px));
      right:calc(14px + env(safe-area-inset-right, 0px));
      left:calc(14px + env(safe-area-inset-left, 0px));align-items:stretch;}
    .r2-toast{max-width:none;}
  }
  @supports (height: 100dvh){
    .r2-panel{max-height:calc(100dvh - 240px);}
    @media (max-width:560px){ .r2-panel{max-height:calc(100dvh - 220px);} }
  }`;

  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  /* =========================================================
     Toast（最多同时 3 条，多的顶掉旧的）
     ========================================================= */
  let toastStack = null;
  function toast(text, type, duration) {
    if (!toastStack || !toastStack.isConnected) {
      toastStack = document.createElement('div');
      toastStack.className = 'r2-toast-stack';
      toastStack.setAttribute('role', 'status');
      toastStack.setAttribute('aria-live', 'polite');
      document.body.appendChild(toastStack);
    }
    while (toastStack.children.length >= 3) toastStack.firstElementChild.remove();

    const t = ['success', 'error', 'warning', 'info'].includes(type) ? type : 'info';
    const d = typeof duration === 'number' ? duration : 1800;
    const el = document.createElement('div');
    el.className = 'r2-toast r2-toast--' + t;
    const dot = document.createElement('i'); dot.className = 'r2-toast__dot';
    const span = document.createElement('span');
    span.textContent = String(text == null ? '' : text);
    el.append(dot, span);
    toastStack.appendChild(el);
    requestAnimationFrame(() => el.classList.add('is-in'));
    if (d > 0) {
      setTimeout(() => {
        el.classList.remove('is-in');
        el.classList.add('is-out');
        setTimeout(() => el.remove(), 380);
      }, d);
    }
  }

  /* =========================================================
     上传
     ========================================================= */
  const UPLOAD_TIMEOUT_MS = 120000;

  function uploadUrl(apiUrl) {
    const base = String(apiUrl).replace(/\/+$/, '');
    return base.endsWith('/upload') ? base : base + '/upload';
  }

  function parseResponse(resText, status) {
    let data = null;
    try { data = JSON.parse(resText); } catch {}
    if (status >= 200 && status < 300) {
      const payload = data && (data.data != null ? data.data : data.url);
      const url = typeof payload === 'string' ? payload
        : (payload && typeof payload === 'object' ? (payload.url || payload.link) : '');
      if (url) return { ok: true, url: String(url).trim() };
      return { ok: false, msg: (data && data.error) || '响应异常' };
    }
    return { ok: false, msg: (data && (data.error || data.message)) || ('HTTP ' + status) };
  }

  function uploadFile(file, cfg) {
    return new Promise((resolve, reject) => {
      const url = uploadUrl(cfg.apiUrl);
      const fd = new FormData();
      fd.append('file', file, file.name || 'file');
      fd.append('_u', cfg.username || '');
      fd.append('_p', cfg.password || '');

      let settled = false;
      const done = (fn, arg) => { if (!settled) { settled = true; fn(arg); } };
      const handle = (text, status) => {
        const parsed = parseResponse(text, status);
        if (parsed.ok) done(resolve, parsed.url);
        else done(reject, new Error(parsed.msg));
      };

      function doXHR() {
        if (settled) return;
        const xhr = new XMLHttpRequest();
        xhr.open('POST', url);
        xhr.timeout = UPLOAD_TIMEOUT_MS;
        xhr.onload = () => handle(xhr.responseText, xhr.status);
        xhr.onerror = () => done(reject, new Error('网络错误'));
        xhr.ontimeout = () => done(reject, new Error('上传超时'));
        xhr.onabort = () => done(reject, new Error('上传已取消'));
        xhr.send(fd);
      }

      if (typeof GM_xmlhttpRequest === 'function') {
        try {
          // 只传 X/Via 内置管理器文档明确支持的参数：
          // responseType:'text' 和 ontimeout 都不在支持列表里，可能导致 GM 通道直接失败
          GM_xmlhttpRequest({
            method: 'POST', url, data: fd,
            onload: (res) => handle(res.responseText, res.status),
            // GM 失败时静默退回页面 XHR 兜底，不弹失败提示
            onerror: (res) => {
              console.warn('[R2] GM 通道失败，退回页面 XHR:', res && res.status, res && res.statusText);
              doXHR();
            }
          });
          return;
        } catch {}
      }
      doXHR();
    });
  }

  /* =========================================================
     短按 / 长按 / 拖动 + 左右吸附
     拖动中只改 transform（合成器），不逐帧改 left/top 触发布局；move 用 rAF 合并
     ========================================================= */
  const LONG_PRESS_MS = 600;
  const DRAG_THRESHOLD = 8;
  const SNAP_LEFT_RATIO = 0.35;
  const SNAP_RIGHT_RATIO = 0.65;

  function getMargin() { return window.innerWidth <= 560 ? 14 : 20; }
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function bindFabInteract(wrap, fab, { onShort, onLong, onDragEnd }) {
    let timer = null;
    let longFired = false;
    let dragging = false;
    let activePointer = false;
    let rafId = 0;
    let pendingMove = null;

    let startX = 0, startY = 0;
    let originX = 0, originY = 0;
    let wrapW = 0, wrapH = 0;

    function clearTimer() { if (timer) { clearTimeout(timer); timer = null; } }
    function cancelRaf() { if (rafId) { cancelAnimationFrame(rafId); rafId = 0; } pendingMove = null; }

    // 把位移夹在视口内，返回夹完的 dx/dy
    function clampedDelta(clientX, clientY) {
      const margin = getMargin();
      return {
        dx: clamp(clientX - startX, margin - originX, window.innerWidth - wrapW - margin - originX),
        dy: clamp(clientY - startY, margin - originY, window.innerHeight - wrapH - margin - originY)
      };
    }

    function applyDrag() {
      rafId = 0;
      if (!dragging || !pendingMove) return;
      const { dx, dy } = clampedDelta(pendingMove.x, pendingMove.y);
      wrap.style.transform = `translate3d(${dx}px,${dy}px,0)`;
    }

    function onPointerDown(e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      activePointer = true;
      longFired = false;
      dragging = false;
      startX = e.clientX;
      startY = e.clientY;
      const rect = wrap.getBoundingClientRect();
      originX = rect.left;
      originY = rect.top;
      wrapW = rect.width;
      wrapH = rect.height;
      clearTimer();
      timer = setTimeout(() => {
        timer = null;
        longFired = true;
        if (navigator.vibrate) { try { navigator.vibrate(30); } catch {} }
        if (onLong) onLong(e);
      }, LONG_PRESS_MS);
      try { fab.setPointerCapture(e.pointerId); } catch {}
    }

    function onPointerMove(e) {
      if (!activePointer || longFired) return;
      if (e.pointerType === 'mouse' && (e.buttons & 1) === 0) {
        // 鼠标已松开但没收到 pointerup（移出窗口等），收尾
        activePointer = false;
        clearTimer();
        cancelRaf();
        if (dragging) {
          dragging = false;
          wrap.classList.remove('r2-fab-wrap--dragging');
          wrap.style.transform = '';
        }
        return;
      }
      if (!dragging) {
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (dx * dx + dy * dy <= DRAG_THRESHOLD * DRAG_THRESHOLD) return;
        clearTimer();
        dragging = true;
        wrap.classList.add('r2-fab-wrap--dragging');
      }
      pendingMove = { x: e.clientX, y: e.clientY };
      if (!rafId) rafId = requestAnimationFrame(applyDrag);
    }

    function onPointerUp(e) {
      if (!activePointer) return;
      activePointer = false;
      clearTimer();
      cancelRaf();
      try { fab.releasePointerCapture(e.pointerId); } catch {}

      if (dragging) {
        dragging = false;
        const { dx, dy } = clampedDelta(e.clientX, e.clientY);
        const currentX = originX + dx;
        const currentY = originY + dy;
        const margin = getMargin();
        const centerX = currentX + wrapW / 2;
        let finalX = currentX;
        if (centerX < window.innerWidth * SNAP_LEFT_RATIO) finalX = margin;
        else if (centerX > window.innerWidth * SNAP_RIGHT_RATIO) {
          finalX = window.innerWidth - wrapW - margin;
        }

        // 先无动画落到当前位置，再让 CSS transition 把吸附那一段滑过去
        wrap.style.transition = 'none';
        wrap.style.transform = '';
        wrap.style.left = currentX + 'px';
        wrap.style.top = currentY + 'px';
        void wrap.offsetWidth;
        wrap.classList.remove('r2-fab-wrap--dragging');
        wrap.style.transition = '';
        if (finalX !== currentX) wrap.style.left = finalX + 'px';

        const rangeX = Math.max(1, window.innerWidth - wrapW - margin * 2);
        const rangeY = Math.max(1, window.innerHeight - wrapH - margin * 2);
        writePos({
          x: finalX, y: currentY,
          xRatio: clamp((finalX - margin) / rangeX, 0, 1),
          yRatio: clamp((currentY - margin) / rangeY, 0, 1)
        });
        if (onDragEnd) onDragEnd(finalX, currentY);
        return;
      }

      if (!longFired && onShort) onShort(e);
    }

    function onPointerCancel() {
      if (!activePointer) return;
      activePointer = false;
      clearTimer();
      cancelRaf();
      if (dragging) {
        dragging = false;
        wrap.classList.remove('r2-fab-wrap--dragging');
        wrap.style.transform = '';
      }
    }

    fab.addEventListener('pointerdown', onPointerDown);
    fab.addEventListener('pointermove', onPointerMove);
    fab.addEventListener('pointerup', onPointerUp);
    fab.addEventListener('pointercancel', onPointerCancel);
    fab.addEventListener('contextmenu', (e) => e.preventDefault());
    fab.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (e.shiftKey) { if (onLong) onLong(e); }
        else if (onShort) onShort(e);
      }
    });
  }

  /* =========================================================
     面板 HTML（只构建一次，之后复用 DOM 和事件绑定）
     ========================================================= */
  const PANEL_HTML = `
    <div class="r2-head">
      <div class="r2-title">R2 图床设置</div>
      <div class="r2-actions">
        <div class="r2-mini" data-act="close" title="关闭" role="button" tabindex="0" aria-label="关闭">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
               stroke-linecap="round" stroke-linejoin="round">
            <line x1="18" y1="6" x2="6" y2="18"/>
            <line x1="6" y1="6" x2="18" y2="18"/>
          </svg>
        </div>
      </div>
    </div>
    <div class="r2-form">
      <div class="r2-field">
        <label class="r2-label">图床地址</label>
        <input type="url" class="r2-input" data-cfg="apiUrl"
               placeholder="https://img.example.com"
               autocomplete="off" autocapitalize="off" spellcheck="false">
      </div>
      <div class="r2-field">
        <label class="r2-label">用户名</label>
        <input type="text" class="r2-input" data-cfg="username"
               placeholder="admin" autocomplete="off" autocapitalize="off" spellcheck="false">
      </div>
      <div class="r2-field">
        <label class="r2-label">密码</label>
        <input type="password" class="r2-input" data-cfg="password"
               placeholder="password" autocomplete="off">
      </div>

      <div class="r2-switch-row">
        <div class="r2-switch-label">
          <div class="r2-switch-title">上传前压缩图片</div>
          <div class="r2-switch-sub">JPG / PNG / WebP / BMP，转 JPEG；GIF、SVG 保持原样</div>
        </div>
        <div class="r2-switch" id="r2CompressSwitch" role="switch" tabindex="0" aria-label="上传前压缩图片"></div>
      </div>

      <div class="r2-quality" id="r2QualityWrap">
        <span class="r2-quality-label">质量</span>
        <div class="r2-quality-seg" id="r2QualitySeg">
          <button type="button" data-q="0.6">小</button>
          <button type="button" data-q="0.75">中</button>
          <button type="button" data-q="0.85">大</button>
          <button type="button" data-q="0.92">原</button>
        </div>
      </div>

      <div class="r2-actions-row">
        <div class="r2-btn r2-btn--primary" data-act="save" role="button" tabindex="0" style="flex:1">保存</div>
        <div class="r2-btn" data-act="clearHistory" role="button" tabindex="0" style="flex:1">清空记录</div>
      </div>
      <div style="font-size:11.5px;color:#64748b;text-align:center;margin-top:6px;line-height:1.5">
        单击上传 · 长按设置 · 拖动换位（左右吸附）<br>
        上传成功后双击悬浮按钮可收起/恢复导入按钮<br>
        相同图片自动从本地缓存读取
      </div>
    </div>
  `;

  /* =========================================================
     UI
     ========================================================= */
  function buildUI() {
    injectStyles();

    const panel = document.createElement('div');
    panel.className = 'r2-panel';
    document.body.appendChild(panel);

    const wrap = document.createElement('div');
    wrap.className = 'r2-fab-wrap';
    wrap.dataset.side = 'right';

    const importBtn = document.createElement('div');
    importBtn.className = 'r2-import-btn';
    importBtn.setAttribute('role', 'button');
    importBtn.setAttribute('tabindex', '0');
    importBtn.title = '把链接导入到输入框';
    importBtn.setAttribute('aria-label', '把链接导入到输入框');
    importBtn.innerHTML = `
      <svg class="r2-import-btn__icon" viewBox="0 0 24 24" fill="none"
           stroke="currentColor" stroke-width="2.2"
           stroke-linecap="round" stroke-linejoin="round">
        <path d="M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/>
        <polyline points="16 8 12 4 8 8"/>
        <line x1="12" y1="4" x2="12" y2="16"/>
      </svg>
      <span data-import-label>导入</span>
    `;

    const fab = document.createElement('div');
    fab.className = 'r2-fab';
    fab.setAttribute('role', 'button');
    fab.setAttribute('tabindex', '0');
    fab.title = '单击上传 · 长按设置 · 拖动换位';
    fab.setAttribute('aria-label', '单击上传文件，长按进入设置，拖动调整位置');
    fab.innerHTML = `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
           stroke-linecap="round" stroke-linejoin="round">
        <rect x="3" y="3" width="18" height="18" rx="3" ry="3"/>
        <circle cx="8.5" cy="8.5" r="1.5"/>
        <polyline points="21 15 16 10 5 21"/>
      </svg>`;
    if (!hasValidCfg()) fab.classList.add('r2-fab--attention');

    wrap.append(importBtn, fab);
    document.body.appendChild(wrap);


    const importLabel = importBtn.querySelector('[data-import-label]');
    const panelOpen = () => panel.classList.contains('show');

    /* ---------- 位置：存比例，旋转屏幕 / 换窗口大小后相对位置不变 ---------- */
    let posRatio = null;

    function updateSide(centerX) {
      const rect = wrap.getBoundingClientRect();
      const center = typeof centerX === 'number' ? centerX : rect.left + rect.width / 2;
      wrap.dataset.side = center < window.innerWidth / 2 ? 'left' : 'right';
    }

    function setFabPosition(x, y, animate) {
      if (!animate) wrap.style.transition = 'none';
      wrap.style.right = 'auto';
      wrap.style.bottom = 'auto';
      wrap.style.left = x + 'px';
      wrap.style.top = y + 'px';
      if (!animate) {
        void wrap.offsetWidth;
        wrap.style.transition = '';
      }
    }

    function positionFromRatio() {
      const margin = getMargin();
      const w = wrap.offsetWidth;
      const h = wrap.offsetHeight;
      const rangeX = Math.max(0, window.innerWidth - w - margin * 2);
      const rangeY = Math.max(0, window.innerHeight - h - margin * 2);
      return {
        x: margin + posRatio.xRatio * rangeX,
        y: margin + posRatio.yRatio * rangeY
      };
    }

    (function initPosition() {
      const saved = readPos();
      const margin = getMargin();
      const maxX = window.innerWidth - wrap.offsetWidth - margin;
      const maxY = window.innerHeight - wrap.offsetHeight - margin;
      let x, y;
      if (saved && typeof saved.xRatio === 'number' && typeof saved.yRatio === 'number') {
        posRatio = { xRatio: clamp(saved.xRatio, 0, 1), yRatio: clamp(saved.yRatio, 0, 1) };
        ({ x, y } = positionFromRatio());
      } else if (saved && typeof saved.x === 'number' && typeof saved.y === 'number') {
        x = clamp(saved.x, margin, maxX);
        y = clamp(saved.y, margin, maxY);
      } else {
        const rect = wrap.getBoundingClientRect();
        x = rect.left;
        y = rect.top;
      }
      if (!posRatio) {
        const rangeX = Math.max(1, window.innerWidth - wrap.offsetWidth - margin * 2);
        const rangeY = Math.max(1, window.innerHeight - wrap.offsetHeight - margin * 2);
        posRatio = {
          xRatio: clamp((x - margin) / rangeX, 0, 1),
          yRatio: clamp((y - margin) / rangeY, 0, 1)
        };
      }
      setFabPosition(x, y, false);
      updateSide();
    })();

    let lastWinW = window.innerWidth;
    let lastWinH = window.innerHeight;
    let resizeRaf = 0;
    window.addEventListener('resize', () => {
      if (resizeRaf) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        const dw = Math.abs(window.innerWidth - lastWinW);
        const dh = Math.abs(window.innerHeight - lastWinH);
        lastWinW = window.innerWidth;
        lastWinH = window.innerHeight;
        // 宽度变化或高度大变（旋转/键盘）才按比例复位；
        // 移动端地址栏伸缩那种小变化只做夹取，避免按钮跟着抖
        if (dw > 0 || dh > 120) {
          const { x, y } = positionFromRatio();
          setFabPosition(x, y, false);
        } else {
          const rect = wrap.getBoundingClientRect();
          const margin = getMargin();
          const x = clamp(rect.left, margin, window.innerWidth - rect.width - margin);
          const y = clamp(rect.top, margin, window.innerHeight - rect.height - margin);
          if (x !== rect.left || y !== rect.top) setFabPosition(x, y, false);
        }
        updateSide();
      });
    }, { passive: true });

    /* ---------- 设置面板（构建一次，复用） ---------- */
    let panelEls = null;

    function syncCompressUI(cfg) {
      if (!panelEls) return;
      panelEls.sw.classList.toggle('on', !!cfg.compress);
      panelEls.sw.setAttribute('aria-checked', cfg.compress ? 'true' : 'false');
      panelEls.qWrap.classList.toggle('enabled', !!cfg.compress);
      panelEls.qBtns.forEach((b) => {
        b.classList.toggle('active', Math.abs(parseFloat(b.dataset.q) - cfg.compressQuality) < 0.001);
      });
    }

    function buildPanel() {
      panel.innerHTML = PANEL_HTML;
      panelEls = {
        api: panel.querySelector('[data-cfg="apiUrl"]'),
        user: panel.querySelector('[data-cfg="username"]'),
        pass: panel.querySelector('[data-cfg="password"]'),
        sw: panel.querySelector('#r2CompressSwitch'),
        qWrap: panel.querySelector('#r2QualityWrap'),
        qBtns: Array.from(panel.querySelectorAll('#r2QualitySeg button'))
      };

      panelEls.sw.addEventListener('click', () => {
        const cfg = readCfg();
        cfg.compress = !cfg.compress;
        writeCfg(cfg);
        syncCompressUI(cfg);
        toast(cfg.compress ? '已开启压缩' : '已关闭压缩', 'info');
      });
      panelEls.sw.addEventListener('keydown', (e) => {
        if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); panelEls.sw.click(); }
      });

      panelEls.qBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
          const cfg = readCfg();
          cfg.compressQuality = parseFloat(btn.dataset.q);
          writeCfg(cfg);
          syncCompressUI(cfg);
        });
      });

      panel.querySelectorAll('[data-act]').forEach((el) => {
        const act = () => {
          if (el.dataset.act === 'close') closePanel();
          else if (el.dataset.act === 'save') saveSettings();
          else if (el.dataset.act === 'clearHistory') {
            writeHistory([]);
            toast('已清空记录', 'success');
          }
        };
        el.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); act(); });
        el.addEventListener('keydown', (e) => {
          if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); act(); }
        });
      });
    }

    function onPanelKeydown(e) { if (e.key === 'Escape') closePanel(); }

    function openPanel() {
      if (!panelEls) buildPanel();
      const cfg = readCfg();
      panelEls.api.value = cfg.apiUrl || '';
      panelEls.user.value = cfg.username || '';
      panelEls.pass.value = cfg.password || '';
      syncCompressUI(cfg);
      panel.classList.add('show');
      document.addEventListener('keydown', onPanelKeydown);
    }

    function closePanel() {
      if (!panelOpen()) return;
      const ae = document.activeElement;
      if (ae && panel.contains(ae)) { try { ae.blur(); } catch {} }
      panel.classList.remove('show');
      document.removeEventListener('keydown', onPanelKeydown);
    }

    function saveSettings() {
      const apiUrl = panelEls.api.value.trim().replace(/\/+$/, '');
      let valid = false;
      try {
        const u = new URL(apiUrl);
        valid = u.protocol === 'http:' || u.protocol === 'https:';
      } catch {}
      if (!apiUrl) { toast('请填写图床地址', 'warning'); return; }
      if (!valid) { toast('地址需要 http(s):// 开头', 'warning'); return; }

      const cfg = readCfg();
      cfg.apiUrl = apiUrl;
      cfg.username = panelEls.user.value.trim();
      cfg.password = panelEls.pass.value;
      writeCfg(cfg);

      fab.classList.remove('r2-fab--attention');
      toast('设置已保存', 'success');
      closePanel();
    }

    document.addEventListener('focusin', (e) => {
      const el = e.target;
      if (!el || wrap.contains(el) || panel.contains(el)) return;
      if (isEditable(el)) lastFocusedEditable = el;
    }, { passive: true });

    window.addEventListener('click', (e) => {
      if (!panelOpen()) return;
      if (panel.contains(e.target) || wrap.contains(e.target)) return;
      closePanel();
    }, { passive: true });

    /* ---------- 待导入链接 ---------- */
    let pendingItems = []; // [{url, isImage}]，顺序与选择顺序一致

    let importHidden = false; // 双击悬浮按钮收起导入按钮后为 true

    function showImportBtn() {
      const n = pendingItems.length;
      importLabel.textContent = n > 1 ? ('导入 ' + n + ' 条') : '导入';
      if (!importHidden) importBtn.classList.add('show');
    }
    function hideImportBtn(clear) {
      importBtn.classList.remove('show');
      if (clear) { pendingItems = []; importHidden = false; }
    }
    // 双击悬浮按钮：在收起 / 显示导入按钮之间切换（仅上传成功、有待导入链接时）
    function toggleImportBtn() {
      if (pendingItems.length === 0) return;
      importHidden = !importHidden;
      if (importHidden) {
        importBtn.classList.remove('show');
      } else {
        showImportBtn();
      }
    }

    function doImport() {
      if (pendingItems.length === 0) { toast('没有可导入的内容', 'warning'); return; }
      const target = pickTarget();
      if (!target) { toast('请先点击要插入的输入框', 'warning'); return; }
      const payload = pendingItems.map((it) => formatForSite(it.url, it.isImage)).join('\n\n');
      if (insertIntoEditable(target, payload)) {
        toast('已导入 ' + pendingItems.length + ' 条', 'success');
        hideImportBtn(true);
      } else {
        toast('导入失败，请重试', 'error');
      }
    }
    importBtn.addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation(); doImport();
    });
    importBtn.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); doImport(); }
    });

    /* ---------- 文件选择 ---------- */
    let hiddenInput = null;
    let focusBackEl = null;
    let uploading = false;

    function destroyHiddenInput() {
      if (hiddenInput) { hiddenInput.remove(); hiddenInput = null; }
    }
    function restoreFocus() {
      if (focusBackEl && focusBackEl.isConnected && isVisible(focusBackEl)) {
        try { focusBackEl.focus({ preventScroll: true }); } catch {}
      }
      focusBackEl = null;
    }

    function triggerFilePicker() {
      focusBackEl = pickTarget();
      hideImportBtn(false); // 先藏起来，取消选择时还能恢复
      destroyHiddenInput();
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      // 不设置 accept，与旧版一致：设置后安卓会弹相机/相册选择
      input.className = 'r2-hidden-input';
      input.setAttribute('aria-hidden', 'true');
      input.setAttribute('tabindex', '-1');
      input.addEventListener('change', () => {
        const files = Array.from(input.files || []);
        destroyHiddenInput();
        restoreFocus();
        if (files.length > 0) handleFiles(files);
        else if (pendingItems.length > 0) showImportBtn();
      });
      input.addEventListener('cancel', () => {
        destroyHiddenInput();
        restoreFocus();
        if (pendingItems.length > 0) showImportBtn();
      });
      document.body.appendChild(input);
      hiddenInput = input;
      input.click();

      // 兜底清理：部分浏览器不发 cancel。等久一点且确认没选文件才销毁，
      // 避免 focus 先于 change 到达时把已选文件弄丢
      const cleanupOnce = () => {
        window.removeEventListener('focus', cleanupOnce, true);
        setTimeout(() => {
          if (hiddenInput === input && (!input.files || input.files.length === 0)) {
            destroyHiddenInput();
            focusBackEl = null;
            if (pendingItems.length > 0) showImportBtn();
          }
        }, 1000);
      };
      window.addEventListener('focus', cleanupOnce, true);
    }

    let tapTimer = null;
    let lastTapAt = 0;

    bindFabInteract(wrap, fab, {
      onShort() {
        if (panelOpen()) { closePanel(); return; }
        if (!hasValidCfg()) {
          openPanel();
          toast('请先配置图床信息', 'warning');
          return;
        }
        if (pendingItems.length === 0) { triggerFilePicker(); return; }
        const now = Date.now();
        if (tapTimer && now - lastTapAt < 350) {
          clearTimeout(tapTimer);
          tapTimer = null;
          toggleImportBtn();
          return;
        }
        lastTapAt = now;
        tapTimer = setTimeout(() => {
          tapTimer = null;
          triggerFilePicker();
        }, 320);
      },
      onLong() { if (tapTimer) { clearTimeout(tapTimer); tapTimer = null; } openPanel(); },
      onDragEnd(finalX, finalY) {
        if (tapTimer) { clearTimeout(tapTimer); tapTimer = null; }
        const margin = getMargin();
        const rangeX = Math.max(1, window.innerWidth - wrap.offsetWidth - margin * 2);
        const rangeY = Math.max(1, window.innerHeight - wrap.offsetHeight - margin * 2);
        posRatio = {
          xRatio: clamp((finalX - margin) / rangeX, 0, 1),
          yRatio: clamp((finalY - margin) / rangeY, 0, 1)
        };
        updateSide(finalX + wrap.offsetWidth / 2);
      }
    });

    /* ---------- 上传主流程 ----------
       1) 原文件算 hash → 查缓存（Map 一次建好）
       2) 同批相同文件只上传一次，其余等同一个 Promise
       3) 结果按选择顺序回填，导入顺序不被并发完成顺序打乱
       4) 历史记录整批只落盘一次
    */
    async function handleFiles(files) {
      if (uploading) { toast('正在上传，请稍候', 'warning'); return; }
      if (!hasValidCfg()) {
        toast('请先配置图床信息', 'warning');
        openPanel();
        return;
      }
      const cfg = readCfg();

      const unsupported = [];
      const queue = files.filter((f) => {
        const ext = fileExt(f.name);
        const ok = ext ? ALLOWED_EXT.has(ext)
          : ((f.type || '').startsWith('image/') || (f.type || '').startsWith('video/'));
        if (!ok) unsupported.push(ext || f.name || '未知类型');
        return ok;
      });
      if (unsupported.length > 0) {
        toast('不支持：' + Array.from(new Set(unsupported)).join('、'), 'error');
      }
      if (queue.length === 0) {
        if (pendingItems.length > 0) showImportBtn();
        return;
      }

      uploading = true;
      fab.classList.add('r2-fab--busy');

      const total = queue.length;
      const results = new Array(total).fill(null);
      let failed = 0, cached = 0, uploaded = 0, compressed = 0;

      const historyByHash = new Map();
      for (const entry of readHistory()) {
        if (entry.hash) historyByHash.set(entry.hash, entry);
      }
      const inFlight = new Map(); // hash -> Promise<item>
      let nextIndex = 0;

      async function uploadOne(rawFile, hash) {
        const { file, compressed: didCompress } = await maybeCompress(rawFile, cfg);
        if (didCompress) compressed++;
        const url = await uploadFile(file, cfg);
        const entry = {
          url, hash: hash || '',
          name: rawFile.name || '', size: rawFile.size || 0, ts: Date.now()
        };
        pushHistory(entry, true);
        if (hash) historyByHash.set(hash, entry);
        return { url, isImage: isImageFile(rawFile) };
      }

      async function worker() {
        while (nextIndex < total) {
          const i = nextIndex++;
          const rawFile = queue[i];
          try {
            const hash = shouldCacheFile(rawFile) ? await fileHash(rawFile) : '';

            const hit = hash ? historyByHash.get(hash) : null;
            if (hit && hit.url) {
              cached++;
              results[i] = { url: hit.url, isImage: true };
              pushHistory({
                url: hit.url, hash,
                name: rawFile.name || hit.name || '',
                size: rawFile.size || hit.size || 0, ts: Date.now()
              }, true);
              continue;
            }

            if (hash && inFlight.has(hash)) {
              // 同批重复文件：等第一个传完直接复用，不重复上传
              try {
                results[i] = await inFlight.get(hash);
                cached++;
              } catch {
                failed++;
              }
              continue;
            }

            const task = uploadOne(rawFile, hash);
            if (hash) inFlight.set(hash, task);
            try {
              results[i] = await task;
              uploaded++;
            } finally {
              if (hash) inFlight.delete(hash);
            }
          } catch (err) {
            failed++;
            console.error('[R2] 上传失败:', rawFile.name, err);
            toast('上传失败：' + ((err && err.message) || '未知错误'), 'error');
          }
        }
      }

      try {
        const concurrency = Math.min(2, total);
        await Promise.all(Array.from({ length: concurrency }, worker));
      } finally {
        flushHistory();
        uploading = false;
        fab.classList.remove('r2-fab--busy');
      }

      const items = results.filter(Boolean);
      if (items.length === 0) {
        if (pendingItems.length > 0) showImportBtn();
        return;
      }

      const parts = [];
      if (uploaded > 0) parts.push('上传 ' + uploaded);
      if (cached > 0) parts.push('缓存 ' + cached);
      if (compressed > 0) parts.push('压缩 ' + compressed);
      if (failed > 0) parts.push('失败 ' + failed);
      const summary = parts.length ? ('成功（' + parts.join(' · ') + '）') : '成功';

      pendingItems = items;
      importHidden = false;
      toast(summary, failed > 0 ? 'warning' : 'success', 2200);
      showImportBtn();
    }

  }

  function start() {
    if (document.querySelector('.r2-fab-wrap')) return;
    buildUI();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();
