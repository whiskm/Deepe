/**
 * Небольшие скрипты, которые протокол deepe-plugin:// отдаёт по служебным путям `/__deepe__/…`.
 * Они работают в странице плагина (не в Node), поэтому хранятся строками.
 *
 * runner.html + runner.js + start.js: страница песочницы локального плагина: CommonJS-обёртка,
 *   загрузка index.js и запуск с хостом из preload (src/preload/plugin-runner.ts).
 * view.js + view.css: мост HTML-окна плагина с окном Deepe через postMessage
 *   (вызовы deepe.call, сообщения deepe.on, тема и высота окна).
 */

export function runnerHtml(main: string): string {
  const entry = encodeURI(main.replace(/^\/+/, ''))
  return `<!doctype html><html><head><meta charset="utf-8"><title>plugin</title></head><body>
<script src="/__deepe__/runner.js"></script>
<script src="/${entry}"></script>
<script src="/__deepe__/start.js"></script>
</body></html>`
}

export const RUNNER_JS = `'use strict';
window.module = { exports: {} };
window.exports = window.module.exports;
window.require = function (name) { throw new Error('require недоступен в песочнице плагина: ' + name + '. Соберите плагин в один файл (pnpm plugins:build).'); };
window.addEventListener('error', function (e) { window.__deepeBridge && window.__deepeBridge.error(String(e.error && e.error.stack || e.message)); });
window.addEventListener('unhandledrejection', function (e) { window.__deepeBridge && window.__deepeBridge.error(String(e.reason && e.reason.stack || e.reason)); });
`

export const START_JS = `'use strict';
(function () {
  var bridge = window.__deepeBridge;
  var exported = window.module.exports;
  var entry = typeof exported === 'function' ? exported : (exported && typeof exported.default === 'function' ? exported.default : null);
  if (!entry) { bridge.failed('index.js должен экспортировать функцию: module.exports = async (host) => ({ deactivate })'); return; }
  var ctrl = new AbortController();
  var raw = bridge.host();
  // AbortSignal не переходит границу миров: хост присылает номер, сигнал создаётся здесь
  var signals = new Map();
  bridge.onAbort(function (id) { var c = signals.get(id); if (c) c.abort(); });
  var chat = Object.assign({}, raw.chat, {
    intercept: function (handler) {
      return raw.chat.intercept(function (ctx) {
        var c = new AbortController();
        if (ctx.aborted) c.abort();
        signals.set(ctx.abortId, c);
        var full = { sessionId: ctx.sessionId, text: ctx.text, attachment: ctx.attachment, signal: c.signal };
        return Promise.resolve().then(function () { return handler(full); }).finally(function () { signals.delete(ctx.abortId); });
      });
    }
  });
  var host = Object.assign({}, raw, { chat: chat, signal: ctrl.signal });
  bridge.onStop(function () { ctrl.abort(); });
  Promise.resolve().then(function () { return entry(host); }).then(function (life) {
    var stop = life && typeof life.deactivate === 'function' ? function () { return life.deactivate(); } : null;
    bridge.ready(stop);
  }, function (err) { bridge.failed(String(err && err.stack || err)); });
})();
`

export const VIEW_JS = `'use strict';
(function () {
  var seq = 0;
  var pending = new Map();
  var listeners = [];
  var info = { plugin: '', view: '', slot: 'tab' };
  function send(msg) { window.parent.postMessage(msg, '*'); }
  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    var msg = event.data;
    if (!msg || typeof msg !== 'object' || typeof msg.deepe !== 'string') return;
    if (msg.deepe === 'reply') {
      var p = pending.get(msg.seq);
      if (!p) return;
      pending.delete(msg.seq);
      if (msg.ok) p.resolve(msg.data); else p.reject(new Error(msg.error || 'Ошибка плагина'));
    } else if (msg.deepe === 'message') {
      listeners.slice().forEach(function (fn) { try { fn(msg.data); } catch (err) { console.error(err); } });
    } else if (msg.deepe === 'theme') {
      var root = document.documentElement;
      root.dataset.theme = msg.mode;
      Object.keys(msg.vars || {}).forEach(function (k) { root.style.setProperty(k, msg.vars[k]); });
    } else if (msg.deepe === 'init') {
      info = { plugin: msg.plugin, view: msg.view, slot: msg.slot };
      document.documentElement.dataset.slot = msg.slot;
    }
  });
  var last = 0;
  // высота по body: scrollHeight у html не бывает меньше самого фрейма, и окно не сжималось бы под содержимое
  function measure() {
    var h = Math.ceil(document.body ? document.body.scrollHeight : document.documentElement.scrollHeight);
    if (Math.abs(h - last) < 2) return;
    last = h;
    send({ deepe: 'height', height: h });
  }
  window.deepe = Object.freeze({
    call: function (method, data) {
      var id = ++seq;
      return new Promise(function (resolve, reject) {
        pending.set(id, { resolve: resolve, reject: reject });
        send({ deepe: 'call', seq: id, method: String(method), data: data === undefined ? null : JSON.parse(JSON.stringify(data)) });
      });
    },
    on: function (fn) { listeners.push(fn); return function () { listeners = listeners.filter(function (x) { return x !== fn; }); }; },
    get info() { return info; }
  });
  window.addEventListener('DOMContentLoaded', function () {
    var observer = new ResizeObserver(measure);
    observer.observe(document.documentElement);
    if (document.body) observer.observe(document.body);
    measure();
    send({ deepe: 'ready' });
  });
})();
`

export const VIEW_CSS = `:root {
  --bg: #120e24; --panel: rgba(255, 255, 255, 0.04); --text: #e9e5ff; --muted: #a9a2cc; --accent: #8b5cf6;
  --border: rgba(139, 92, 246, 0.3); --danger: #f87171; color-scheme: dark;
}
:root[data-theme='light'] {
  --bg: #f7f5ff; --panel: #ffffff; --text: #2e2a45; --muted: #5b5677; --accent: #6d4aff;
  --border: rgba(109, 74, 255, 0.3); color-scheme: light;
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: transparent; color: var(--text); font: calc(13px * var(--font-scale, 1))/1.45 'Segoe UI', system-ui, sans-serif; }
:root[data-slot='tab'] body { padding: 12px 14px; }
:root[data-slot='settings'] body, :root[data-slot='composer'] body { padding: 2px; }
h1, h2, h3 { margin: 0 0 8px; font-weight: 700; }
h1 { font-size: calc(16px * var(--font-scale, 1)); } h2 { font-size: calc(14px * var(--font-scale, 1)); } h3 { font-size: calc(13px * var(--font-scale, 1)); }
p { margin: 0 0 8px; }
.muted { color: var(--muted); }
.card { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; margin-bottom: 10px; }
button { font: inherit; color: var(--text); background: rgba(139, 92, 246, 0.14); border: 1px solid var(--border); border-radius: 8px; padding: 4px 12px; cursor: pointer; }
button.primary { background: linear-gradient(140deg, #5b8def, #6d4aff); color: #fff; border-color: transparent; }
button:disabled { opacity: 0.55; cursor: default; }
input, select, textarea { font: inherit; color: var(--text); background: rgba(12, 9, 26, 0.55); border: 1px solid var(--border); border-radius: 8px; padding: 4px 8px; min-width: 0; max-width: 100%; }
:root[data-theme='light'] input, :root[data-theme='light'] select, :root[data-theme='light'] textarea { background: #fff; }
a { color: var(--accent); }
`
