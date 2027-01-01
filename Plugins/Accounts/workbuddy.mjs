// Adapted from WildWork's MIT WorkBuddy login and resource adapters. See LICENSE.providers.
import { randomUUID } from 'node:crypto';

const sites = new Map([
  ['cn', {api: 'https://copilot.tencent.com', billing: 'https://www.codebuddy.cn', platform: 'workbuddy'}],
  ['global', {api: 'https://www.workbuddy.ai', billing: 'https://www.workbuddy.ai', platform: 'workbuddy-ai'}]
]);

export class Problem extends Error {
  constructor(code) { super(code); this.code = code; }
}
function requireValue(value, code = 'format') {
  if (!value) throw new Problem(code);
}
const safeString = s => typeof s === 'string' && /^[\x21-\x7e]{1,8192}$/.test(s);
function session(region, token, now, previous = {}) {
  requireValue(safeString(token?.accessToken));
  const ttl = Number(token.expiresIn);
  requireValue(Number.isSafeInteger(ttl) && ttl > 0 && ttl <= 366 * 86400);
  const refresh = token.refreshToken || previous.refresh || '';
  requireValue(!refresh || safeString(refresh));
  const domain = token.domain || previous.domain || new URL(sites.get(region).api).hostname;
  requireValue(/^[a-z0-9.-]{1,253}$/i.test(domain));
  return {...previous, region, domain, access: token.accessToken, refresh,
    expires: now + ttl * 1000, renewAt: now + ttl * 1000 - Math.min(300000, ttl * 200)};
}

function identity(s) {
  return {'X-Domain': s.domain, ...(s.tenant ? {'X-Enterprise-Id': s.tenant, 'X-Tenant-Id': s.tenant} : {})};
}
function billing(s) {
  return {...identity(s), Authorization: 'Bearer ' + s.access, 'X-User-Id': s.uid,
    ...(s.region === 'cn' ? {'X-Product': 'SaaS', 'X-IDE-Type': 'WorkBuddy'} : {})};
}
const wall = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
export function parsePackages(rows) {
  requireValue(Array.isArray(rows) && rows.length <= 100);
  return rows.map(row => {
    const cycle = row.CycleCapacitySize > 0 || row.CycleCapacityRemain > 0 || row.CycleCapacityUsed > 0;
    const n = row[cycle ? 'CycleCapacityRemain' : 'CapacityRemain'];
    const size = row[cycle ? 'CycleCapacitySize' : 'CapacitySize'];
    const used = row[cycle ? 'CycleCapacityUsed' : 'CapacityUsed'];
    requireValue(Number.isSafeInteger(n));
    const left = Math.max(0, n);
    const total = Number.isSafeInteger(size) && size > 0 ? size : left + (Number.isSafeInteger(used) ? Math.max(0, used) : 0);
    const ends = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(row.CycleEndTime) ?
      Date.parse(row.CycleEndTime.replace(' ', 'T') + '+08:00') : null;
    return {left, total, ends: ends || null};
  });
}

async function readJson(response) {
  const parts = [];
  let bytes = 0;
  for await (const part of response.body) {
    bytes += part.byteLength;
    requireValue(bytes <= 1024 * 1024);
    parts.push(part);
  }
  try { return JSON.parse(Buffer.concat(parts).toString()); }
  catch { throw new Problem('format'); }
}

export function workbuddy(send = globalThis.fetch, clock = Date.now) {
  async function call(base, path, headers = {}, body = {}, mode = '') {
    // Fixed destinations only. Upstream domain metadata never sets the request URL.
    try {
      const r = await send(base + path, {
        method: body === null ? 'GET' : 'POST', redirect: 'error',
        signal: AbortSignal.timeout(12000), credentials: 'omit',
        headers: {Accept: 'application/json', 'Content-Type': 'application/json',
          'User-Agent': 'Switchboard-Accounts/0.1', ...headers},
        body: body === null ? undefined : JSON.stringify(body)
      });
      if (r.status === 429) throw new Problem('rate');
      if (r.status === 401 || r.status === 403) throw new Problem('auth');
      if (r.status >= 500) throw new Problem('offline');
      const env = await readJson(r);
      if (mode === 'claim' && /今天已签到|今日已签到|already checked/i.test(env?.msg)) return {today_checked_in: true};
      if (mode === 'poll' && r.ok && env?.code !== 0 && /login ing|pending|waiting|未登录|等待登录/i.test(env?.msg)) return null;
      if (!r.ok || env?.code !== 0) {
        if (/invalid_grant|invalid .*token|token expired|登录失效|登录已过期|请重新登录/i.test(env?.msg)) throw new Problem('auth');
        throw new Problem('rejected');
      }
      return env.data;
    } catch (e) { throw e instanceof Problem ? e : new Problem('offline'); }
  }

  const flags = {'X-No-User-Id': 'true', 'X-No-Enterprise-Id': 'true', 'X-No-Department-Info': 'true'};
  const meter = (s, name, body, mode) => call(sites.get(s.region).billing,
    '/v2/billing/meter/' + name, billing(s), body, mode);

  return {
    async start(region) {
      const site = sites.get(region);
      requireValue(site, 'input');
      const data = await call(site.api, '/v2/plugin/auth/state?platform=' + site.platform,
        {...flags, 'X-No-Authorization': 'true'});
      requireValue(safeString(data?.state) && URL.canParse(data.authUrl));
      const url = new URL(data.authUrl);
      requireValue([site.api, site.billing].includes(url.origin) && !url.username && !url.password);
      if (!url.searchParams.has('loginSessionId')) url.searchParams.set('loginSessionId', randomUUID().replaceAll('-', ''));
      return {state: data.state, url: url.href};
    },
    async poll(region, state) {
      const {api} = sites.get(region);
      const query = '?state=' + encodeURIComponent(state);
      const token = await call(api, '/v2/plugin/auth/token' + query, {}, null, 'poll');
      if (!token?.accessToken) return null;
      const s = session(region, token, clock());
      const account = await call(api, '/v2/plugin/login/account' + query,
        {...flags, 'X-Domain': s.domain, Authorization: 'Bearer ' + s.access}, null);
      requireValue(safeString(account?.uid) && (!account.enterpriseId || safeString(account.enterpriseId)));
      return {...s, uid: account.uid, tenant: account.enterpriseId || ''};
    },
    async renew(s) {
      requireValue(s.refresh, 'auth');
      const token = await call(sites.get(s.region).api, '/v2/plugin/auth/token/refresh',
        {...identity(s), 'X-Refresh-Token': s.refresh, 'X-Auth-Refresh-Source': 'plugin'});
      return session(s.region, token, clock(), s);
    },
    async balance(s) {
      const now = clock();
      const result = [];
      let previous;
      for (let page = 1; page <= 5; page++) {
        const reply = await meter(s, 'get-user-resource', {
          PageNumber: page, PageSize: 100, ProductCode: 'p_tcaca', Status: [0, 3],
          PackageEndTimeRangeBegin: wall(now), PackageEndTimeRangeEnd: wall(now + 101 * 365 * 86400000)
        });
        const rows = reply?.Response?.Data?.Accounts;
        const slice = parsePackages(rows);
        requireValue(JSON.stringify(rows) !== previous);
        result.push(...slice);
        if (rows.length < 100) return result;
        previous = JSON.stringify(rows);
      }
      throw new Problem('format');
    },
    async activity(s) {
      const v = await meter(s, 'checkin-activity-status');
      requireValue(typeof v?.active === 'boolean' && (!v.active || typeof v.today_checked_in === 'boolean'));
      return {active: v.active, done: v.today_checked_in === true};
    },
    async claim(s) {
      const r = await meter(s, 'daily-checkin', {}, 'claim');
      const credit = Number(r?.credit ?? r?.today_credit);
      requireValue(r?.today_checked_in === true || Number.isFinite(credit) && credit > 0, 'unknown');
      return Number.isFinite(credit) && credit > 0 ? Math.trunc(credit) : null;
    }
  };
}
