import {randomUUID} from 'node:crypto';
import {catalog, known} from './ui/catalog.mjs';
import {Problem} from './workbuddy.mjs';

const minute = 60000;
const dayTime = ms => new Date(ms + 8 * 3600000).toISOString();
const day = ms => dayTime(ms).slice(0, 10);
const hhmm = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const fail = code => { throw new Problem(code); };

function publicView(a, now) {
  const {id, label, auto, time, renewed, synced, issue, sessionIssue, checkIssue, blocked} = a;
  const today = day(now);
  const checked = a.done === today;
  const packages = a.packages?.filter(p => !p.ends || p.ends > now);
  return {id, label, region: a.auth.region, expires: a.auth.expires, renewable: !!a.auth.refresh,
    auto, time, renewed, synced, issue, sessionIssue, blocked,
    balance: packages?.reduce((sum, p) => sum + p.left, 0) ?? null, packages,
    checked, reward: checked ? a.reward : null, checkIssue: a.checkedOn === today ? checkIssue : '',
    uncertain: !checked && a.attempt === today};
}

// All writes (including scheduled jobs and credential rotation) share one queue.
// No provider errors or API payloads are ever sent to the browser.
export function manager({store, api, clock = Date.now}) {
  const records = new Map();
  let ready = false;
  let frozen = false;
  let login;
  let queue = Promise.resolve();
  function exclusive(fn) {
    const work = queue.then(async () => {
      if (frozen) fail('storage');
      if (!ready) {
        try {
          for (const entry of await store.read()) records.set(entry.id, entry);
          ready = true;
        } catch { frozen = true; fail('storage'); }
      }
      if (login?.until <= clock()) finishLogin();
      return fn();
    });
    queue = work.catch(() => {});
    return work;
  }
  const snapshot = () => ({accounts: [...records.values()].map(a => publicView(a, clock()))});
  async function save(a) {
    try { await store.save(a); records.set(a.id, a); }
    catch { frozen = true; fail('storage'); }
  }
  function failure(e) {
    if (e?.code === 'storage') fail('storage');
    return e instanceof Problem ? e.code : 'offline';
  }
  function due(a, now) {
    if (['minimax','raccoon'].includes(a.auth.region) && a.attempt===day(now)) return false;
    return a.auto && a.done !== day(now) && dayTime(now).slice(11, 16) >= a.time && (a.checkedOn !== day(now) || now >= a.nextCheck);
  }
  function needsRenew(a, now) {
    return a.auth.refresh ? a.auth.renewAt > 0 && now >= a.auth.renewAt : a.auth.expires > 0 && now >= a.auth.expires;
  }
  async function renew(a) {
    try {
      if (!a.auth.refresh) fail('auth');
      a.auth = await api.renew(a.auth);
      a.renewed = clock();
      a.sessionIssue = '';
      a.nextRenew = 0;
      a.blocked = false;
      // The previous refresh token may no longer work. Commit before any further I/O.
      await save(a);
      return true;
    } catch (e) {
      a.sessionIssue = failure(e);
      a.blocked = a.sessionIssue === 'auth';
      a.nextRenew = clock() + (a.sessionIssue === 'rate' ? 30 : 5) * minute;
      await save(a);
      return false;
    }
  }
  async function update(a, op) {
    const now = clock();
    if (a.blocked) return;
    const automatic = op === 'tick';
    const sign = op === 'check' || (automatic && due(a, now));
    const sync = !automatic || now >= a.nextSync;
    let rotated = false;
    if (op === 'renew' || needsRenew(a, now) || a.sessionIssue) {
      if (automatic && now < a.nextRenew) return;
      if (!await renew(a)) return;
      rotated = true;
    }
    // A revoked access token can be renewed once for a read, never replay a claim.
    async function read(fn) {
      try { return await fn(a.auth); }
      catch (e) {
        if (e?.code !== 'auth' || rotated) throw e;
        if (!await renew(a)) fail(a.sessionIssue);
        rotated = true;
        return fn(a.auth);
      }
    }

    const oneShot=['minimax','raccoon'].includes(a.auth.region);
    if (sign && a.done !== day(now) && !(oneShot && a.attempt===day(now))) {
      a.checkedOn = day(now);
      a.checkIssue = '';
      a.nextCheck = now + 15 * minute;
      try {
        const status = await read(api.activity);
        if (day(clock()) !== a.checkedOn) fail('retry');
        if (status.done) {
          a.done = a.checkedOn;
          a.reward = null;
        } else if (!status.active) {
          a.checkIssue = 'inactive';
          a.nextCheck = now + 60 * minute;
        } else if (a.attempt === a.checkedOn) {
          // An interrupted claim may have succeeded. Only query status until tomorrow.
          a.checkIssue = 'unknown';
        } else {
          a.attempt = a.checkedOn;
          await save(a);
          if (day(clock()) !== a.checkedOn) fail('retry');
          a.reward = await api.claim(a.auth, status);
          a.done = a.checkedOn;
        }
      } catch (e) {
        a.checkIssue = failure(e);
        if (a.checkIssue === 'rate') a.nextCheck = now + 60 * minute;
      }
      await save(a);
    }
    if ((sync || sign || rotated) && !a.blocked && !a.sessionIssue) {
      try {
        a.packages = await read(api.balance);
        a.synced = clock();
        a.issue = '';
        a.nextSync = a.synced + 60 * minute;
      } catch (e) {
        a.issue = failure(e);
        a.nextSync = clock() + (a.issue === 'rate' ? 60 : 10) * minute;
        if (a.issue === 'auth' && rotated) a.blocked = true;
      }
      await save(a);
    }
  }

  function nextLabel(region) {
    const prefix = catalog[region].family + ' ';
    const labels = new Set([...records.values()].map(a => a.label));
    let i = 1;
    while (labels.has(prefix + i)) i++;
    return prefix + i;
  }
  function finishLogin() {
    login?.close?.();
    login = undefined;
  }
  async function accept(auth, request) {
    if (!auth || auth.region!==request.region || !auth.uid || !auth.access) fail('format');
    const prev = [...records.values()].find(a => a.auth.region === auth.region &&
      a.auth.uid === auth.uid && a.auth.tenant === auth.tenant);
    const a = {version: 1, id: randomUUID(), auto: false, time: '10:00', nextCheck: 0, ...prev,
      label: request.label || prev?.label || nextLabel(auth.region),
      auth, nextSync: 0, nextRenew: 0, sessionIssue: '', blocked: false};
    await save(a);
    await update(a, 'sync');
    return snapshot();
  }
  async function action(body) {
    if (!body || typeof body.op !== 'string') fail('input');
    const {op, id} = body;
    if (op === 'list') return snapshot();
    if (op === 'start' || op === 'authorize') {
      if (login) fail('busy');
      const {region}=body;
      const label = body.label ?? '';
      if (!known(region) || typeof label !== 'string' || label.length>24 || /[\u0000-\u001f]/.test(label)) fail('input');
      const request={region,label:label.trim()};
      const manual = ['refresh','session'].includes(catalog[region].kind);
      if (manual !== (op === 'authorize')) fail('input');
      if (manual) {
        if (typeof body.value!=='string' || !body.value.trim() || label.includes(body.value.trim())) fail('input');
        const auth=await api.authorize(region,body.value.trim());
        return accept(auth,request);
      }
      const {state,url,interval=3000,ttl=5*minute,close,userCode} = await api.start(region);
      login={...request,id:randomUUID(),state,close,interval,until:clock()+ttl,after:clock()+interval};
      return {id:login.id,until:login.until,url,userCode,interval};
    }
    if (op === 'cancel' || op === 'poll') {
      if (!login || login.id !== id) fail('expired');
      if (op === 'cancel') { finishLogin(); return snapshot(); }
      const pending=()=>({pending:true,interval:login.interval});
      if (clock() < login.after) return pending();
      let auth;
      try {
        auth=await api.poll(login.region,login.state);
      } catch(e) {
        if (e?.code==='slow') login.interval+=5000;
        else if (e?.code==='offline' && login.region!=='traework') login.interval=Math.min(60000,login.interval*2);
        else if (e?.code!=='pending') { finishLogin(); throw e; }
      }
      if (login.until <= clock()) { finishLogin(); fail('expired'); }
      login.after=clock()+login.interval;
      if(!auth) return pending();
      const request=login;
      finishLogin();
      return accept(auth,request);
    }
    const a = records.get(id);
    if (!a) fail('missing');
    if (op === 'remove') {
      try { await store.remove(id); } catch { fail('storage'); }
      records.delete(id);
    } else if (op === 'settings') {
      if (typeof body.auto !== 'boolean' || typeof body.time !== 'string' || !hhmm.test(body.time)) fail('input');
      a.auto = body.auto;
      a.time = body.time;
      a.nextCheck = 0;
      await save(a);
    } else if (['sync', 'check', 'renew'].includes(op)) {
      if (a.blocked || (op === 'renew' && !a.auth.refresh)) fail('auth');
      await update(a, op);
    } else fail('input');
    return snapshot();
  }

  async function tick() {
    const ids = await exclusive(() => [...records.keys()]);
    for (const id of ids) await exclusive(async () => {
      const a = records.get(id);
      const now = clock();
      if (a && !a.blocked && (a.sessionIssue || needsRenew(a, now) || due(a, now) || a.nextSync <= now)) await update(a, 'tick');
    });
  }
  return {run: body => exclusive(() => action(body)), tick};
}
