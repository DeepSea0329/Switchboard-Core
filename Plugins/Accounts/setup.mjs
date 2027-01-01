import {readFile, writeFile, rename, unlink, lstat, realpath} from 'node:fs/promises';
import {join, resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash, randomUUID} from 'node:crypto';

const original = 'd3a0d72b7b3218f0dee5ae2bde555b41f7bb52a9e077644c64c58678dbac64ed';
const intro = `// Switchboard Accounts v1
let accountsPlugin;
if (!fixtureMode) {
  try {
    const {mount} = await import("../../../../Plugins/Accounts/plugin.mjs");
    const {worker} = await import("./account-worker.mjs");
    accountsPlugin = await mount({data: DATA, worker, admin: ADMIN_TOKEN, port: () => ACTUAL_PORT,
      home: await readFile(join(PUBLIC, "index.html"), "utf8")});
  } catch { console.warn("[accounts] Plugin unavailable. Core will continue."); }
}
`;
const handler = `    if (accountsPlugin && isLoopback(req) &&
        (p.startsWith("/plugins/accounts/") || ((p === "/" || p === "/index.html") && req.method === "GET" &&
          ["127.0.0.1", "localhost", "[::1]"].some(host => req.headers.host === host + ":" + ACTUAL_PORT))))
      return await accountsPlugin.handle(req, res, p);
`;
const patches = [
  ['const server = createServer(async (req, res) => {', intro],
  ['    if (p === "/api/providers") {', handler],
  ['  providers.start?.();', '  accountsPlugin?.start();\n']
];
const hash = text => createHash('sha256').update(text).digest('hex');
function ensure(condition) {
  if (!condition) throw new Error('Version mismatch');
}
export function transform(text, enable) {
  let clean = text;
  for (const [, addition] of patches) clean = clean.replace(addition, '');
  ensure(hash(clean) === original);
  let installed = clean;
  for (const [marker, addition] of patches) {
    ensure(installed.split(marker).length === 2);
    installed = installed.replace(marker, addition + marker);
  }
  ensure(text === clean || text === installed);
  return enable ? installed : clean;
}

async function setup(op) {
  ensure(['install','remove'].includes(op));
  const here = dirname(fileURLToPath(import.meta.url));
  const root = resolve(here, '../..');
  ensure(join(root,'Plugins','Accounts').toLowerCase() === here.toLowerCase());
  const apps = join(root, 'Source', 'apps');
  const file = join(apps, 'gateway', 'src', 'main.mjs');
  ensure((await lstat(file)).isFile());
  ensure((await realpath(file)).toLowerCase() === join(await realpath(root), 'Source','apps','gateway','src','main.mjs').toLowerCase());
  const input = await readFile(file, 'utf8');
  const output = transform(input, op === 'install');
  if (op === 'install') {
    for (const [part, expected] of [
      ['gateway/public/index.html','80fe04b4f916e088e64acdb5525eb91a673772414823999103cd34bf587e3a83'],
      ['gateway/src/account-worker.mjs','4e4bd883a9ace6076f4a618341e3ae8902e9ec0d8b9d75128ff6193eb94aa7e1'],
      ['keys/bin/switchboard-keys.exe','74cef710b65f3a3fd14edcf3ba87088893b8d54a72b57184217273fb5295cc98']
    ]) ensure(hash(await readFile(join(apps, part))) === expected);
    for (const item of ['plugin.mjs','vault.mjs','accounts.mjs','workbuddy.mjs','adapters.mjs','device.mjs','sessions.mjs','trae.mjs','transport.mjs','ui/catalog.mjs','ui/index.html','ui/panel.css','ui/panel.js'])
      ensure((await lstat(join(here, item))).isFile());
  }
  if (input !== output) {
    const tmp = file + '.' + randomUUID() + '.tmp';
    await writeFile(tmp, output, {flag:'wx', flush:true});
    try {
      ensure(await readFile(file, 'utf8') === input);
      await rename(tmp, file);
    } catch (e) { await unlink(tmp).catch(() => {}); throw e; }
  }
  console.log(op === 'install' ? 'Accounts enabled. Restart Switchboard Core.' :
    'Accounts disabled. Restart Switchboard Core. Encrypted data retained.');
}
if (import.meta.main) setup(process.argv[2]).catch(() => {
  console.error('No changes. Extract the complete plugin into an unmodified Windows x64 Switchboard Core v0.3.0-preview.1 folder with write access.');
  process.exitCode = 1;
});
