import {createHash,randomBytes} from 'node:crypto';
import {Problem} from './workbuddy.mjs';

export function ensure(ok,code='format') { if (!ok) throw new Problem(code); }
export const token = value => typeof value==='string' && /^[\x21-\x7e]{8,16384}$/.test(value);
export function number(value) {
  ensure(typeof value === 'number' || (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value)));
  const n = Number(value);
  ensure(Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER);
  return n;
}
export const points = n => Math.max(0,number(n));
export function pkce() {
  const verifier = randomBytes(48).toString('base64url');
  return {verifier, challenge:createHash('sha256').update(verifier).digest('base64url')};
}
export function millis(value) {
  if (!value) return 0;
  const t = Number(value);
  if (Number.isFinite(t) && t > 0) return t < 1e11 ? t * 1000 : t;
  return typeof value === 'string' ? Date.parse(value) || 0 : 0;
}
export function session(region, fields, now, previous={}) {
  const {access, refresh=previous.refresh||'', uid, expires} = fields;
  ensure(token(access) && (!refresh || token(refresh)));
  // JWT hints affect local scheduling only. They never authorize a request.
  let hints;
  if (access.split('.').length === 3) {
    try { hints = JSON.parse(Buffer.from(access.split('.')[1],'base64url').toString('utf8')); } catch {}
  }
  const until = expires || millis(hints?.exp);
  ensure(Number.isSafeInteger(until) && until >= 0 && until < 8640000000000000);
  const identity = previous.uid || uid || (typeof hints?.sub === 'string' ? hints.sub : '') ||
    createHash('sha256').update(region).update(access).digest('hex');
  ensure(typeof identity === 'string' && identity.length <= 512);
  return {region,uid:identity,tenant:'',access,refresh,expires:until,
    renewAt:until ? until - Math.min(300000, Math.max(0, Math.floor((until-now)/5))) : 0};
}

// No caller-controlled origins, cookies, redirects, upstream messages or debug dumps.
const allowedOrigins = new Set([
  'https://openapi.qoder.com.cn','https://openapi.qoder.sh','https://account.minimax.cn',
  'https://agent.minimax.cn','https://api.trae.cn','https://api.trae.com.cn',
  'https://loomy.xunfei.cn','https://loomyad.xunfei.cn','https://xiaohuanxiong.com'
]);
export function transport(send) {
  return async (url, {headers={},json,form,poll=false,oauth=false}={}) => {
    ensure(allowedOrigins.has(new URL(url).origin),'input');
    const body = form ? new URLSearchParams(form).toString() : JSON.stringify(json);
    const type = form ? 'application/x-www-form-urlencoded' : 'application/json';
    try {
      const r = await send(url, {
        method: body === undefined ? 'GET' : 'POST', redirect:'error', credentials:'omit',
        signal:AbortSignal.timeout(12000), body,
        headers:{Accept:'application/json','Content-Type':type,'User-Agent':'Switchboard-Accounts/0.2',...headers}
      });
      if (poll && [202,404].includes(r.status)) { await r.body?.cancel(); return null; }
      if (r.status === 429) throw new Problem('rate');
      if (r.status >= 500) throw new Problem('offline');
      if (!oauth && [401,403].includes(r.status)) throw new Problem('auth');
      if (!oauth && !r.ok) throw new Problem('rejected');
      const parts=[];
      let length=0;
      for await (const chunk of r.body || []) {
        ensure((length += chunk.byteLength) <= 1024*1024);
        parts.push(chunk);
      }
      let result;
      try { result = JSON.parse(Buffer.concat(parts).toString()); } catch { throw new Problem('format'); }
      ensure(result && typeof result === 'object' && !Array.isArray(result));
      if (oauth && result.error) {
        if (result.error === 'authorization_pending') throw new Problem('pending');
        if (result.error === 'slow_down') throw new Problem('slow');
        if (result.error === 'expired_token') throw new Problem('expired');
        if (['invalid_grant','access_denied','invalid_token'].includes(result.error)) throw new Problem('auth');
        throw new Problem('rejected');
      }
      if (!r.ok) throw new Problem([401,403].includes(r.status)?'auth':'rejected');
      return result;
    } catch (e) { throw e instanceof Problem ? e : new Problem('offline'); }
  };
}
export const bearer = s => ({Authorization:'Bearer '+s.access});
export function valid(r) {
  if (r && (r.success===false || (r.code != null && ![0,'0',200,'200'].includes(r.code)))) {
    throw new Problem([401,403,'401','403'].includes(r.code)?'auth':'rejected');
  }
  ensure(r && typeof r === 'object');
  return r;
}
