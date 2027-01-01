import {readFile} from 'node:fs/promises';
import {manager} from './accounts.mjs';
import {adapters} from './adapters.mjs';
import {Problem} from './workbuddy.mjs';
import {vault} from './vault.mjs';

const base = '/plugins/accounts';
const extension = '<a class="nav" style="display:flex;align-items:center;text-decoration:none" href="/plugins/accounts/" title="账号与签到"><svg class="icon" aria-hidden="true"><use href="#i-calendar"/></svg><span>账号与签到</span></a>';
const allowed = new Set(['auth','storage','input','missing','busy','expired','offline','rejected','format','rate']);

export async function mount({data, worker, home, admin, port, api = adapters()}) {
  const service = manager({store: vault(data, worker), api});
  const pages = new Map();
  for (const [file, mime] of [['index.html','text/html'],['catalog.mjs','text/javascript'],['panel.js','text/javascript'],['panel.css','text/css']]) {
    pages.set(base + '/' + (file === 'index.html' ? '' : file),
      [mime, await readFile(new URL('./ui/' + file, import.meta.url))]);
  }
  const marker = '<button class="nav" data-view="routing"';
  if (!home.includes(marker)) throw new Error('Version mismatch');
  const dashboard = home.replace(marker, extension + marker);
  let timer;
  async function cycle() {
    try { await service.tick(); }
    catch { console.warn('[accounts] 本地账号库不可用，已停止自动任务。'); return; }
    timer = setTimeout(cycle, 60000);
    timer.unref();
  }
  return {
    start() { if (!timer) { timer = setTimeout(cycle, 500); timer.unref(); } },
    async handle(req, res, path) {
      function send(status, mime, body, strict = true) {
        const headers = {
          'content-type': mime + '; charset=utf-8', 'cache-control': 'no-store',
          'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
          'x-frame-options': 'DENY', 'cross-origin-resource-policy': 'same-origin'
        };
        if (strict) headers['content-security-policy'] =
          "default-src 'none'; connect-src 'self'; script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
        res.writeHead(status, headers);
        res.end(body);
      }
      const json = (status, fields) => send(status, 'application/json', JSON.stringify(fields));
      const h = req.headers;
      const hostOK = ['127.0.0.1', 'localhost', '[::1]'].some(name => h.host === name + ':' + port());
      if (!hostOK || !['127.0.0.1','::1'].includes(req.socket.remoteAddress?.replace(/^::ffff:/, '')))
        return json(403, {error: 'local'});
      if (req.method === 'GET') {
        if (path === '/' || path === '/index.html') return send(200, 'text/html', dashboard, false);
        if (pages.has(path)) return send(200, ...pages.get(path));
      }
      if (path !== base + '/api' || req.method !== 'POST') return json(404, {error: 'missing'});
      if (h.origin !== 'http://' + h.host || (h['sec-fetch-site'] && h['sec-fetch-site'] !== 'same-origin') ||
          h['x-switchboard-action'] !== 'accounts' || !admin || h['x-sb-admin'] !== admin ||
          !/^application\/json(?:;|$)/i.test(h['content-type'] || '')) return json(403, {error:'local'});
      try {
        const pieces = [];
        let length = 0;
        for await (const bytes of req) {
          if ((length += bytes.length) > 20480) return json(413, {error:'input'});
          pieces.push(bytes);
        }
        const raw = Buffer.concat(pieces).toString();
        let command;
        try { command = JSON.parse(raw); }
        catch { return json(length>4096 ? 413 : 400,{error:'input'}); }
        if (length > 4096 && command?.op !== 'authorize') return json(413, {error:'input'});
        return json(200, await service.run(command));
      } catch (e) {
        const code = e instanceof Problem && allowed.has(e.code) ? e.code : e instanceof SyntaxError ? 'input' : 'offline';
        return json(code === 'storage' ? 503 : 400, {error:code});
      }
    }
  };
}
