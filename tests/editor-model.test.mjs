import test from 'node:test';
import assert from 'node:assert/strict';
import { newBook, updateDraft, makeAnchor, rebaseAnchor, setCuts, ensureChapters, snapshot, exportText, compareText, wordDiff } from '../web/model.js';

test('定位随前插移动，删除来源后不跳到另一处同句', () => {
  const before='甲段。她拆信。乙段。她拆信。';
  const a=makeAnchor(before,3,7,1);
  const inserted='前言。'+before;
  const b=rebaseAnchor(a,before,inserted,2);
  assert.equal(b.start,6); assert.equal(b.quote,'她拆信。');
  const deleted=inserted.slice(0,6)+inserted.slice(10);
  assert.equal(rebaseAnchor(b,inserted,deleted,3).status,'unlocated');
});
test('分章覆盖原文，去重，保留合并前的选定版本', () => {
  const b=newBook(); updateDraft(b,'第一段。\n\n第二段。\n第三段。');
  setCuts(b,[{id:'c1',offset:6},{id:'dup',offset:6},{id:'c2',offset:11}]);
  assert.equal(b.cuts.length,2); assert.equal(b.chapters.map(c=>c.source).join(''),b.draft.text);
  const v=snapshot(b.chapters[0],'定稿','第一章正文。'); b.chapters[0].selectedVersionId=v.id;
  setCuts(b,[]);
  assert.equal(b.chapters.length,1); assert.equal(exportText(b).included.length,0);
  assert.equal(b.archivedChapters.find(c=>c.selectedVersionId===v.id).versions[0].text,'第一章正文。');
});
test('原稿输入不会改写已选正文，导出只使用选定快照', () => {
  const b=newBook();updateDraft(b,'初稿。');ensureChapters(b);
  const c=b.chapters[0], v=snapshot(c,'初版','正文。\n\n下一段。');c.selectedVersionId=v.id;
  c.working={id:'w',text:'新正文。'};updateDraft(b,'初稿。再写。');
  assert.equal(b.chapters[0].selectedVersionId,v.id);
  assert.equal(exportText(b,true).text,'## 第 1 章\n\n正文。\n\n下一段。');
});
test('段句差异覆盖新增、删除、替换、移动和相同', () => {
  for(const [a,b] of [['甲。乙。','乙。甲。'],['','新增。'],['删除。',''],['她关火。','她拆信。']]) {
    const diff=compareText(a,b); assert.equal(diff.identical,false);
    assert.equal(diff.pairs.map(p=>p.same??p.before).join(''),a);
    assert.equal(diff.pairs.map(p=>p.same??p.after).join(''),b);
  }
  assert.equal(compareText('一样。','一样。').identical,true);
  const d=wordDiff('她轻轻关火。','她立刻拆信。');
  assert.equal(d.before.map(x=>x.text).join(''),'她轻轻关火。');
  assert.equal(d.after.map(x=>x.text).join(''),'她立刻拆信。');
});
test('AI 边注同步定位并在来源删除时待重连', () => {
  const b=newBook();updateDraft(b,'甲。乙。');b.ai.annotations=[{anchor:makeAnchor(b.draft.text,2,4,1)}];
  updateDraft(b,'前。甲。乙。');assert.equal(b.ai.annotations[0].start,4);
  updateDraft(b,'前。甲。');assert.equal(b.ai.annotations[0].anchor.status,'unlocated');
  assert.equal(b.ai.annotations[0].start,null);
});
test('重复句的删除使用输入选区，不把已删除依据指向另一句',()=>{
  const b=newBook();updateDraft(b,'她走了。她走了。');
  b.ai.annotations=[{anchor:makeAnchor(b.draft.text,0,4,1)}];
  updateDraft(b,'她走了。',{start:0,end:4,type:'deleteContentForward'});
  assert.equal(b.ai.annotations[0].anchor.status,'unlocated');
});
