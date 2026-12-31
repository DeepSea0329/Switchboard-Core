import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {accountStore} from "../apps/gateway/src/providers.mjs";

test("Core accepts only API channel actions, rejects private profiles",async t=>{
  const data=mkdtempSync(join(tmpdir(),"sb-core-"));
  t.after(()=>rmSync(data,{force:true,recursive:true}));
  const options={data,port:()=>17444,fetcher:()=>assert.fail("unexpected fetch")};
  const store=accountStore(options);
  const {management}=store.snapshot();
  assert.equal(management.component,false);
  for(const action of ["login","importWildWork","checkin","renew","balance","schedule"])
    await assert.rejects(store.manage({action}),{status:403});
  const file=join(data,"clients","providers.json");
  const raw=JSON.stringify({version:1,accounts:[{uid:"synthetic"}],custom_channels:[]});
  writeFileSync(file,raw);
  assert.throws(()=>accountStore(options));
  assert.equal(readFileSync(file,"utf8"),raw);
});

test("A failed key save never persists plaintext or replaces an existing channel",async t=>{
  const data=mkdtempSync(join(tmpdir(),"sb-core-"));
  t.after(()=>rmSync(data,{force:true,recursive:true}));
  const options={data,port:()=>17444,run:async()=>({ok:false})};
  const store=accountStore(options);
  const request={action:"addModels",existing:false,models:["m"],base:"https://example.org/v1",key:"",name:"test"};
  await store.manage({...request,revision:store.snapshot().management.revision});
  const file=join(data,"clients","providers.json"),saved=readFileSync(file,"utf8");
  await assert.rejects(store.manage({...request,name:"two",key:"sample",revision:store.snapshot().management.revision}));
  assert.equal(readFileSync(file,"utf8"),saved);
  assert.equal(accountStore(options).snapshot().management.channels.length,1);
});
