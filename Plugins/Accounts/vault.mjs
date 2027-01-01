import {known} from './ui/catalog.mjs';
import { mkdir, lstat, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Problem } from './workbuddy.mjs';

const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const check = b => { if (!b) throw new Problem('storage'); };

// Only opaque, scoped ciphertext is written, including during atomic replacement.
export function vault(data, worker) {
  const dir = join(data, 'AccountsPlugin');
  function filename(id) {
    check(idPattern.test(id));
    return join(dir, id + '.vault');
  }
  async function guard() {
    await mkdir(dir, {recursive: true});
    const entry = await lstat(dir);
    check(entry.isDirectory() && !entry.isSymbolicLink());
  }
  async function crypt(id, job) {
    const r = await worker({...job, group: 'accounts-plugin/v1/' + id});
    check(r?.ok);
    return r;
  }
  return {
    async read() {
      await guard();
      const records = [];
      for (const name of await readdir(dir)) {
        if (!name.endsWith('.vault')) continue;
        const id = name.slice(0, -6);
        const path = filename(id);
        const info = await lstat(path);
        check(info.isFile() && info.size > 0 && info.size < 120000);
        const sealed = await readFile(path, 'utf8');
        const {key} = await crypt(id, {op: 'unprotect', sealed});
        const account = JSON.parse(key);
        check(account?.id === id && account.version === 1 && account.auth?.uid && account.auth.access &&
          known(account.auth.region) && Number.isFinite(account.auth.expires));
        records.push(account);
      }
      return records;
    },
    async save(account) {
      const file = filename(account.id);
      await guard();
      const key = JSON.stringify(account);
      check(Buffer.byteLength(key) < 78000);
      const {sealed} = await crypt(account.id, {op: 'protect', key});
      check(typeof sealed === 'string' && sealed.length > 0 && sealed.length < 120000);
      const tmp = file + '.' + randomUUID() + '.tmp';
      await writeFile(tmp, sealed, {flag: 'wx', flush: true});
      try { await rename(tmp, file); }
      catch (e) { await unlink(tmp).catch(() => {}); throw e; }
    },
    async remove(id) {
      await guard();
      await unlink(filename(id));
    }
  };
}
