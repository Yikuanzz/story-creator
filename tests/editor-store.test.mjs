import test from 'node:test';
import assert from 'node:assert/strict';
import { BookStore, getBuffer } from '../web/store.js';
import { newBook, updateDraft } from '../web/model.js';

const response=(status,body)=>({ok:status>=200&&status<300,status,json:async()=>body});
const turn=()=>new Promise(resolve=>setImmediate(resolve));
function storage() {
  const map=new Map();
  globalThis.localStorage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
}
test('停笔后定时保存，状态在落盘后才变为已保存',async t=>{
  storage();t.mock.timers.enable({apis:['setTimeout']});
  let calls=0;globalThis.fetch=async()=>{calls++;return response(200,{version:1,book:{id:'a'}});};
  const states=[],s=new BookStore(x=>states.push(x));
  updateDraft(s.book,'中文。');s.changed();
  t.mock.timers.tick(649);assert.equal(calls,0);
  t.mock.timers.tick(1);await turn();assert.equal(calls,1);
  assert.deepEqual(states,['dirty','saving','saved']);assert.equal(s.book.id,'a');
});
test('延迟写入串行，新输入不会被旧响应覆盖',async()=>{
  storage();const calls=[];let release;
  globalThis.fetch=async(path,opts)=>{
    calls.push({path,body:JSON.parse(opts.body)});
    if(calls.length===1) return new Promise(resolve=>{release=()=>resolve(response(200,{version:1,book:{id:'a'}}));});
    return response(200,{version:2,book:{id:'a'}});
  };
  const s=new BookStore(()=>{});updateDraft(s.book,'第一句。');s.changed();
  const saving=s.flush();updateDraft(s.book,'第一句。第二句。');s.changed();release();
  assert.equal(await saving,true);assert.equal(calls.length,2);
  assert.equal(calls[1].body.version,1);assert.equal(calls[1].body.book.draft.text,'第一句。第二句。');
  assert.equal(s.book.draft.text,'第一句。第二句。');assert.equal(s.dirty,false);
});
test('保存失败保留缓冲，重试成功；冲突不覆盖服务器',async()=>{
  storage();const states=[];let attempt=0;
  globalThis.fetch=async()=>++attempt===1?response(503,{error:'磁盘不可写'}):response(200,{version:2,book:{id:'b'}});
  const s=new BookStore((state,error)=>states.push([state,error?.status]));
  const b=newBook();b.id='b';s.load(b,1);updateDraft(b,'最后一句。');s.changed();
  assert.equal(await s.flush(),false);assert.equal(getBuffer('b').book.draft.text,'最后一句。');
  assert.equal(await s.flush(),true);assert.equal(getBuffer('b'),null);
  globalThis.fetch=async()=>response(409,{error:'版本冲突',version:3});
  updateDraft(b,'最后一句。新句。');s.changed();assert.equal(await s.flush(),false);
  assert.equal(s.version,2);assert.equal(getBuffer('b').book.draft.text,'最后一句。新句。');
  assert.ok(states.some(([state,status])=>state==='failed'&&status===409));
});
test('缓冲空间不足时提示风险，服务写入仍可继续',async()=>{
  globalThis.localStorage={setItem(){throw Error('quota');},removeItem(){}};
  globalThis.fetch=async()=>response(200,{version:1,book:{id:'a'}});
  const bufferStates=[],s=new BookStore(()=>{},v=>bufferStates.push(v));
  updateDraft(s.book,'保留。');s.changed();assert.equal(s.buffer(),false);
  assert.equal(await s.flush(),true);assert.deepEqual(bufferStates,[false,true]);
});
