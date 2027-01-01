import {catalog} from './catalog.mjs';
const $ = s => document.querySelector(s);
const messages = {
  local: '请从本机控制台打开，刷新后重试。', input: '请检查地区、备注和时间。', auth: '授权失效，请重新添加同一账号。',
  offline: '连接超时或暂不可用，请稍后重试。', storage: '本机账号库无法安全读写。请检查 Windows 用户、加密组件与目录权限，修复后重启。',
  rejected: '平台未接受请求，请在官网确认账号状态。', rate: '操作过于频繁，请稍后再试。', missing: '找不到此账号，请刷新。',
  expired: '授权已过期，请重新获取链接。', busy: '已有登录在进行，请在原页面取消或等待 5 分钟。',
  inactive: '平台当前没有签到活动。', format: '平台返回的数据不完整，已停止此次操作。', retry: '日期已变化，请重试。',
  unknown: '提交结果待确认，今天不会再次领取。'
};
try { document.documentElement.dataset.theme = localStorage.getItem('switchboard.theme') || 'light'; } catch {}
const fmt = n => n == null ? '待同步' : n.toLocaleString('zh-CN');
const when = ms => ms ? new Date(ms).toLocaleString('zh-CN', {hour12:false, dateStyle:'short', timeStyle:'short'}) : '未知';
function note(s = '', error = false) {
  $('#status').textContent = s;
  $('#status').classList.toggle('bad', error);
  $('#status').hidden = !s;
}
for(const [id,info] of Object.entries(catalog)) $('#region').add(new Option(info.name,id));
function configure() {
  const info=catalog[$('#region').value];
  const manual=!!info.site;
  $('#manual').hidden=$('#credential').disabled=$('#site').hidden=!manual;
  $('#credential').required=manual;
  $('#credential').value='';
  $('#field').textContent=info.kind==='refresh'?'个人刷新令牌':'个人会话令牌';
  $('#submit').textContent=manual?'验证并保存':'获取登录链接';
  $('#auth').textContent='打开 '+info.name+' 登录页 ↗';
  if(manual) $('#site').href=info.site;
  else $('#site').removeAttribute('href');
  $('#hint').textContent=({
    web:'在新页面完成平台授权。请保留本页，登录结果会自动显示。',
    device:'请在 MiniMax 官网页面核对设备码后授权。不要向他人发送设备码。',
    callback:'在这台电脑的浏览器中完成 TRAE 授权。仅接受一次性授权码，取消或超时后回调关闭。',
    refresh:'仅填写小浣熊为你签发的刷新令牌。验证会刷新登录，原令牌可能失效。请勿输入密码或其他平台密钥。',
    session:'仅填写你本人获授权的 Loomy 会话令牌。当前不支持短信登录或自动续期，到期需重新授权。'
  })[info.kind];
}
$('#region').onchange=configure;
configure();

let busy = false, session, timer, dirty = false, pendingHeaders;
async function request(body) {
  const {token} = await (await fetch('/api/admin-token', {cache:'no-store'})).json();
  const headers = {
    'Content-Type':'application/json','X-SB-Admin':token, 'X-Switchboard-Action':'accounts'
  };
  const r = await fetch('/plugins/accounts/api', {method:'POST', cache:'no-store', redirect:'error', headers, body:JSON.stringify(body)});
  if (body.op === 'start' && r.ok) pendingHeaders = headers;
  const result = await r.json();
  if (!r.ok) throw new Error(result.error);
  return result;
}
function reset() {
  clearTimeout(timer);
  session = pendingHeaders = null;
  $('#waiting').hidden = $('#setup').hidden = true;
  $('#auth').removeAttribute('href');
  $('#cards').inert = false;
  $('#start').hidden = $('#add').hidden = false;
  $('#start').reset();
  $('#device').hidden=true;
  $('#device').textContent='';
  configure();
  $('#empty').hidden = !!$('#cards').children.length;
}
function render({accounts}) {
  dirty = false;
  $('#summary').hidden = !accounts.length;
  $('#empty').hidden = accounts.length > 0 || !$('#setup').hidden;
  $('#points').textContent = new Set(accounts.map(a=>a.region)).size;
  $('#signed').textContent = accounts.filter(a => a.checked).length + ' / ' + accounts.length;
  $('#expired').textContent = accounts.filter(a => a.blocked).length;
  $('#cards').replaceChildren();
  for (const a of accounts) {
    const node = $('#card').content.cloneNode(true);
    const field = s => node.querySelector(s);
    field('.name').textContent = a.label;
    field('.region').textContent = catalog[a.region].name;
    field('.badge').textContent = a.blocked ? '请重新登录' : a.auto ? '自动签到 · ' + a.time : '手动签到';
    field('.balance').textContent = fmt(a.balance);
    field('.expiry').textContent = a.expires ? when(a.expires) : '平台未提供';
    field('.check').textContent = a.checked ? (a.reward ? '已签 +' + fmt(a.reward) : a.region==='raccoon' ? '已检查发放' : '已签到') :
      a.uncertain ? '等待确认' : a.checkIssue === 'inactive' ? '无活动' : '未签到';
    field('details').hidden = !a.packages?.length;
    for (const p of a.packages || []) {
      const li = document.createElement('li');
      li.textContent = (p.kind ? p.kind+' · ' : '') + fmt(p.left) + (p.total==null ? '' : ' / '+fmt(p.total)) + ' 积分' + (p.ends?' · 到期 '+when(p.ends):'');
      field('ul').append(li);
    }
    field('.info').textContent = (a.synced ? '上次同步 ' + when(a.synced) : '余额未同步') +
      (a.renewed ? ' · 上次续期 ' + when(a.renewed) : '') + (a.renewable ? '' : ' · 到期后请重新登录');
    const text = [a.blocked ? 'auth' : a.sessionIssue, a.issue, a.uncertain ? 'unknown' : a.checkIssue]
      .filter(Boolean).map(code => messages[code] || messages.offline);
    field('.warning').textContent = [...new Set(text)].join(' ');
    field('.warning').hidden = !text.length;
    const auto = field('input[type=checkbox]'), time = field('input[type=time]');
    auto.checked = a.auto;
    time.value = a.time;
    const save = field('.schedule');
    save.oninput = () => { dirty = true; };
    save.onsubmit = e => {
      e.preventDefault();
      action({op:'settings', id:a.id, auto:auto.checked, time:time.value});
    };
    for (const [selector, op] of [['.sync','sync'],['.renew','renew'],['.claim','check'],['.remove','remove']]) {
      const b = field(selector);
      if (op === 'check' && a.region==='raccoon') b.textContent = '检查发放';
      if (op === 'check' && a.uncertain) {
        b.textContent = ['raccoon','minimax'].includes(a.region) ? '今日已提交' : '复查状态';
        if (['raccoon','minimax'].includes(a.region)) b.disabled=true;
      }
      if(op==='renew' && !a.renewable) b.hidden=true;
      if ((a.blocked && op !== 'remove') || (op === 'renew' && !a.renewable) || (op === 'check' && a.checked)) b.disabled = true;
      b.onclick = () => {
        if (op === 'remove' && !confirm('移除“' + a.label + '”的本机登录、余额记录与自动任务？')) return;
        action({op, id:a.id});
      };
    }
    $('#cards').append(node);
  }
}

function schedule() {
  if (!session) return;
  const seconds = Math.ceil((session.until - Date.now())/1000);
  if (seconds <= 0) { reset(); note(messages.expired,true); return; }
  $('#countdown').textContent = '请在新页面完成登录，授权后自动返回结果。剩余 ' + seconds + ' 秒';
  timer = setTimeout(() => action({op:'poll', id:session.id}), (session.interval || 3000) + 250);
}
async function action(body, silent = false) {
  if (busy) { if (body.op === 'poll') schedule(); return; }
  busy = true;
  const op = body.op;
  if (!silent && op !== 'poll') note('正在处理…');
  if (!silent) $('#cards').inert = true;
  $('#start').inert=true;
  $('main').setAttribute('aria-busy','true');
  try {
    const result = await request(body);
    if (op === 'start') {
      session = result;
      $('#device').hidden=!result.userCode;
      $('#device').textContent=result.userCode?'设备码 '+result.userCode:'';
      $('#start').hidden = true;
      $('#waiting').hidden = false;
      $('#auth').href = result.url;
      $('#auth').focus();
      note();
    } else if (result.pending) {
      session.interval=result.interval;
    } else {
      if (op === 'poll' || op === 'cancel' || op === 'authorize') reset();
      if (!silent || (!dirty && !$('#cards details[open]') && !$('#cards').contains(document.activeElement))) render(result);
      if (!silent) note((op === 'poll' || op === 'authorize') ? '登录完成，已加密保存。' : op === 'settings' ? '签到计划已保存。' :
        op === 'remove' ? '已移除本机账号。' : '');
    }
  } catch (e) {
    if (op === 'poll' && !['offline','expired'].includes(e.message)) {
      await request({op:'cancel',id:body.id}).catch(() => {});
    }
    if (op === 'cancel' || (op === 'poll' && e.message !== 'offline')) reset();
    note(messages[e.message] || messages.offline, true);
  } finally {
    $('main').removeAttribute('aria-busy');
    busy = false;
    $('#start').inert=false;
    $('#cards').inert = !!session;
    if (op === 'start' || op === 'poll') schedule();
  }
}
$('#first').onclick = $('#add').onclick = () => {
  if (busy) return;
  note();
  $('#setup').hidden = false;
  $('#empty').hidden = $('#add').hidden = true;
  $('#region').focus();
};
$('#start').onsubmit = e => {
  e.preventDefault();
  if (busy) return;
  const region=$('#region').value;
  const label=$('#label').value;
  if(catalog[region].site) {
    const value=$('#credential').value.trim();
    $('#credential').value='';
    action({op:'authorize',region,label,value});
  } else action({op:'start',region,label});
};
$('#cancel').onclick = () => {
  if (!busy) {
    clearTimeout(timer);
    if (session) action({op:'cancel', id:session.id});
    else reset();
  }
};
window.addEventListener('pagehide', () => {
  $('#credential').value='';
  if (!session) return;
  clearTimeout(timer);
  $('#auth').removeAttribute('href');
  fetch('/plugins/accounts/api', {method:'POST', cache:'no-store', keepalive:true, redirect:'error',
    headers:pendingHeaders, body:JSON.stringify({op:'cancel', id:session.id})}).catch(() => {});
});
window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
function refreshView() {
  if (!document.hidden && !dirty && $('#setup').hidden && !$('#cards details[open]') &&
      !$('#cards').contains(document.activeElement)) action({op:'list'}, true);
}
document.addEventListener('visibilitychange', refreshView);
window.addEventListener('focus', refreshView);
setInterval(refreshView, 30000);
action({op:'list'});
