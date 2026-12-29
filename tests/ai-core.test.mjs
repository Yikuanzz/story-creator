import test from 'node:test';
import assert from 'node:assert/strict';
import {aiState,sourceRange,checkRange,MAX_SOURCE,resolveProfile,blocksToMessages,visibleText,parseOrganization,mergeAnnotations,selectExperiences,experienceText,saveExperiences} from '../web/ai-core.mjs';
import {newBook,updateDraft} from '../web/model.js';
import {matchModels} from '../web/ai-core.mjs';

test('模型搜索可组合关键词，精确型号优先，保持原列表顺序',()=>{
  const ids=['vendor/deepseek-flash','deepseek-pro','deepseek','deepseek-v4-flash-1214'];
  assert.deepEqual(matchModels(ids,'  DEEPseek  Flash '),[ids[3],ids[0]]);
  assert.deepEqual(matchModels(ids,'deepseek'),[ids[2],ids[1],ids[3],ids[0]]);
  assert.deepEqual(matchModels(ids,'flash 1214'),[ids[3]]);
  assert.deepEqual(matchModels(ids,'unknown'),[]);
  assert.deepEqual(matchModels(ids,' '),ids);
});

test('empty books initialize independent AI state',()=>{
  const a={ai:{}},b={ai:{}};
  aiState(a).experiences.push({id:'a'});
  assert.equal(aiState(b).experiences.length,0);
  assert.deepEqual(aiState(a).annotations,[]);
});
test('selected range takes precedence and stale or oversized input is rejected',()=>{
  const draft={text:'开头。早餐。结尾。',revision:4};
  assert.equal(sourceRange(draft,{documentId:'draft',start:3,end:6,text:'早餐。'}).text,'早餐。');
  assert.throws(()=>sourceRange(draft,{documentId:'draft',start:3,end:6,text:'旧稿'}),/选区/);
  assert.equal(sourceRange(draft,null).text,draft.text);
  assert.throws(()=>checkRange({text:'长'.repeat(MAX_SOURCE+1)}),/超过/);
});
test('explicit removed override does not fall back',()=>{
  const cfg={default:'a',overrides:{dialogue:'gone'},profiles:[{id:'a'},{id:'b'}]};
  assert.equal(resolveProfile(cfg,'dialogue'),null);
  assert.equal(resolveProfile(cfg,'draft','b').id,'b');
  assert.equal(resolveProfile(cfg,'draft').id,'a');
  assert.equal(cfg.default,'a');
});
test('preview edits and exclusions define the exact payload',()=>{
  const blocks=[{label:'要求',text:'试写'},{label:'原文',text:'父亲已死。早餐。'},{label:'素材',text:'不发送',enabled:false}];
  blocks[1].text='省略家庭背景。早餐。';
  assert.deepEqual(blocksToMessages(blocks),[{role:'user',content:'【要求】\n试写\n\n【原文】\n省略家庭背景。早餐。'}]);
});
test('organize can see a marked secret; reader draft excludes it',()=>{
  const raw='她吃早饭。父亲已死。她拆信。';
  const notes=[{type:'暂不揭晓',hidden:true,quote:'父亲已死。'}];
  assert.equal(visibleText(raw,notes,'作者'),raw);
  assert.equal(visibleText(raw,notes,'读者'),'她吃早饭。〔已隐藏〕她拆信。');
});
test('organization validates unique quotes and preserves human decisions',()=>{
  const source={text:'她吃饭。传闻。重复。重复。最后。',start:20,revision:3};
  const raw=JSON.stringify({annotations:[
    {type:'设定候选',quote:'传闻。',text:'父亲已死'},
    {type:'暂不揭晓',quote:'传闻。',text:'暂缓揭晓'},
    {type:'写法',quote:'不存在',text:'虚构'},
    {type:'情节',quote:'重复。',text:'歧义'}
  ],cuts:[{quote:'传闻。',reason:'停顿'},{quote:'最后。',reason:'末尾'},{quote:'重复。',reason:'歧义'}]});
  const p=parseOrganization(raw,source);
  assert.equal(p.annotations.filter(x=>x.valid).length,2);
  assert.equal(p.annotations[0].anchor.start,24);
  assert.equal(p.cuts.filter(x=>x.valid).length,1);
  p.annotations[0].text='只是传闻';p.annotations[0].dismissed=true;
  const merged=mergeAnnotations(p.annotations,parseOrganization(raw,source).annotations);
  assert.equal(merged[0].text,'只是传闻');
  assert.equal(merged[0].dismissed,true);
  assert.equal(parseOrganization('not json',source).annotations.length,0);
});
test('AI annotations follow edits and never jump to a remaining duplicate',()=>{
  const b=newBook();
  updateDraft(b,'开头。线索。结尾。');
  const p=parseOrganization(JSON.stringify({annotations:[{type:'情节',quote:'线索。',text:'核对线索'}],cuts:[]}),{text:b.draft.text,start:0,revision:b.draft.revision});
  aiState(b).annotations=p.annotations;
  const note=b.ai.annotations[0];
  updateDraft(b,'新段。开头。线索。结尾。',{start:0,end:0});
  assert.equal(note.anchor.status,'located');
  assert.equal(b.draft.text.slice(note.anchor.start,note.anchor.end),'线索。');
  const start=note.anchor.start,end=note.anchor.end;
  updateDraft(b,b.draft.text.slice(0,start)+b.draft.text.slice(end)+'线索。',{start,end});
  assert.equal(note.anchor.status,'unlocated');
  assert.equal(note.start,null);
});
test('only selected experience is stored and used after explicit enable, then stop gives 0-1-0',()=>{
  const candidates=[{id:'a',text:'少写手抖',selected:false},{id:'b',text:'核对线索',context:'悬疑',exception:'表演时',selected:true}];
  assert.deepEqual(saveExperiences([],[]),[]);
  const saved=saveExperiences([],candidates);
  assert.equal(saved.length,1);
  assert.equal(saveExperiences(saved,candidates).length,1);
  assert.equal(selectExperiences(saved).length,0);
  saved[0].enabled=true;
  assert.equal(selectExperiences(saved).length,1);
  assert.equal(experienceText(saved[0]),'核对线索\n适用情境：悬疑\n例外：表演时');
  assert.equal(selectExperiences(saved,['b']).length,0);
  saved[0].enabled=false;
  assert.equal(selectExperiences(saved).length,0);
  assert.equal(selectExperiences(aiState({ai:{}}).experiences).length,0);
});
