import {execFile} from "node:child_process";
import {fileURLToPath} from "node:url";
import {existsSync} from "node:fs";
const exe=fileURLToPath(new URL("../../keys/bin/switchboard-keys.exe",import.meta.url));
export const installed=()=>process.platform==="win32" && existsSync(exe);

// No secrets in arguments, environment variables or error messages.
export async function worker(job) {
  if(!installed() || !["protect","unprotect"].includes(job.op)) throw Error("密钥组件不可用");
  return new Promise((resolve,reject)=>{
    const fail=()=>reject(Error("Windows 密钥操作失败"));
    const child=execFile(exe,[],{encoding:"utf8",windowsHide:true,timeout:10000,maxBuffer:128*1024},
      (error,stdout)=>{
        if(error) return fail();
        try { resolve(JSON.parse(stdout)); } catch { fail(); }
      });
    child.stdin?.on("error",fail);
    child.stdin?.end(JSON.stringify(job)+"\n");
  });
}
