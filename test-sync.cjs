// Runs the original app and the sync extension together with an in-memory DOM and network.
process.env.TZ='Asia/Seoul';
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
const date='2026-12-21';
const old={todos:{[date]:Array.from({length:7},(_,i)=>({id:String(i+1),text:'Test routine '+i,difficulty:i===3?'medium':'easy',completed:i<6,repeat:true}))},points:{'2026-12-20':12270,[date]:75},unlocked:[],streak:{current:1,max:10,lastDate:date},totalCompleted:6,hardCompleted:0,perfectDays:0,totalRepeatSet:7,totalRepeatCopied:0,earlyBird:0,activeDates:[date]};
const recs=[{date,id:'test-1',title:'Draft one paragraph',difficulty:'medium',parentId:'123'},{date,id:'test-2',title:'Optional task',difficulty:'easy'},{date,id:'test-3',title:'Test routine 0',difficulty:'easy'}];
class Node {
  constructor(){this.style={};this.classList={add(){},remove(){},toggle(){}};this.children=[];this.value='';this.checked=false;}
  replaceChildren(){this.children=[];} append(...a){this.children.push(...a);} click(){this.onclick?.();} focus(){}
  set textContent(v){this.t=String(v);} get textContent(){return this.t||'';}
  set innerHTML(v){this.h=v;} get innerHTML(){return this.h??this.textContent.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');}
}
const storage=new Map([['dailyquest',JSON.stringify(old)]]), requests=[];let fail=false, exported;
const fixed=new Date('2026-12-21T07:00:00+09:00');
class Clock extends Date{constructor(...a){super(...(a.length?a:[fixed]));}static now(){return +fixed;}}
function boot(){
  const nodes=new Map(), callbacks={};const get=id=>{if(!nodes.has(id))nodes.set(id,new Node());return nodes.get(id);};
  const document={getElementById:get,querySelectorAll:()=>[],querySelector:()=>null,createElement:()=>new Node(),addEventListener:(name,cb)=>{callbacks[name]=cb;}};
  const timers=new Map();let timerId=0;
  const ctx={document,Date:Clock,crypto:require('node:crypto').webcrypto,console,confirm:()=>true,Blob,URL:{createObjectURL(b){exported=b;return 'blob:x';},revokeObjectURL(){}},AbortSignal,localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)},setTimeout:fn=>{timers.set(++timerId,fn);return timerId;},clearTimeout:i=>timers.delete(i),addEventListener(){},fetch:async(url,options)=>{requests.push(JSON.parse(options.body));if(fail)throw Error('offline');return {ok:true,json:async()=>({ok:true,recommendations:recs})};}};
  ctx.window=ctx;vm.createContext(ctx);
  const script=fs.readFileSync(__dirname+'/index.html','utf8').match(/<script>\s*([\s\S]*?)<\/script>/)[1];vm.runInContext(script,ctx);vm.runInContext(fs.readFileSync(__dirname+'/sync.js','utf8'),ctx);
  return {ctx,get,timers};
}
const tick=()=>new Promise(r=>setImmediate(r));
(async()=>{
  let {ctx,get,timers}=boot();
  assert.equal(get('levelNum').textContent,'62');assert.equal(get('dayPoints').textContent,'75');assert.equal(get('dayProgress').textContent,'6/7');
  get('dqEndpoint').value='https://script.google.com/macros/s/test/exec';get('dqToken').value='a'.repeat(96);get('dqConnect').click();await tick();
  assert.match(get('dqSyncStatus').textContent,/최근 동기화/);assert.equal(get('dayProgress').textContent,'6/7');assert.equal(requests[0].days[0].quests[0].title,undefined);
  const row=title=>get('dqRecommendations').children.find(n=>n.children[0]?.textContent.includes(title));
  row('Draft one paragraph').children[1].click();assert.equal(get('dayProgress').textContent,'6/8');assert.equal(get('dayPoints').textContent,'75');
  row('Test routine 0').children[1].click();assert.equal(get('dayProgress').textContent,'6/8');
  row('Optional task').children[2].click();assert.equal(get('dqRecommendations').hidden,true);
  const questId=vm.runInContext('state.todos[selectedDate].find(t=>t.sourceId===\'test-1\').id',ctx);ctx.toggleTodo(questId);assert.equal(get('dayPoints').textContent,'100');
  get('dqRefresh').click();await tick();let saved=requests.filter(r=>r.days.length).at(-1).days[0];assert.equal(saved.quests.find(q=>q.sourceId==='test-1').completed,true);assert.equal(saved.decisions['test-2'],'excluded');assert.equal(saved.quests.find(q=>q.sourceId==='test-3').completed,true);
  fail=true;ctx.toggleTodo(questId);get('dqRefresh').click();await tick();assert.match(get('dqSyncStatus').textContent,/연결 실패/);assert.equal(get('dayPoints').textContent,'75');assert.ok(Object.keys(JSON.parse(storage.get('dailyquest.sync.v1')).pending).length);
  fail=false;({ctx,get,timers}=boot());await tick();assert.equal(get('dayProgress').textContent,'6/8');assert.equal(get('dqRecommendations').hidden,true);assert.equal(Object.keys(JSON.parse(storage.get('dailyquest.sync.v1')).pending).length,0);
  get('dqBackup').click();const b=JSON.parse(await exported.text());assert.equal(b.state.points[date],75);assert.equal(b.state.points['2026-12-20'],12270);assert.ok(!JSON.stringify(b).includes('a'.repeat(96)));
  get('dqRestore').onchange({target:{files:[new Blob(['{"version":1,"state":{}}'])]}});await tick();assert.match(get('dqSyncStatus').textContent,/복원 실패/);assert.equal(get('levelNum').textContent,'62');
  // Restore a validated backup and preserve the current state before replacing it.
  get('dqRestore').onchange({target:{files:[new Blob([JSON.stringify({version:1,state:old})])]}});await tick();assert.match(get('dqSyncStatus').textContent,/복원 완료/);assert.equal(get('dayProgress').textContent,'6/7');assert.equal(JSON.parse(storage.get('dailyquest.backup.previous')).todos[date].length,8);
  // Clipboard-only mode works for an existing device with no cloud connection.
  storage.clear();storage.set('dailyquest',JSON.stringify(old));requests.length=0;
  ({ctx,get,timers}=boot());
  const packet={format:'daily-quest-recommendations',version:1,date,quests:[{id:'local-1',title:'Review draft',difficulty:'medium'},{id:'local-2',title:'Optional idea',difficulty:'easy'},{id:'local-3',title:'Test routine 0',difficulty:'easy'}]};
  const manualImport=p=>{get('dqImportText').value=JSON.stringify(p);get('dqImport').click();};
  manualImport({...packet,date:'2026-12-22'});assert.match(get('dqManualStatus').textContent,/날짜를/);assert.equal(get('dqRecommendations').hidden,true);
  manualImport({...packet,quests:[{...packet.quests[0],id:'__proto__'}]});assert.match(get('dqManualStatus').textContent,/가져오지 못했습니다/);
  manualImport(packet);assert.match(get('dqManualStatus').textContent,/추천 3개/);assert.equal(get('dayProgress').textContent,'6/7');assert.equal(get('dayPoints').textContent,'75');assert.equal(requests.length,0);
  const localRow=title=>get('dqRecommendations').children.find(n=>n.children[0]?.textContent.includes(title));
  localRow('Review draft').children[1].click();localRow('Optional idea').children[2].click();localRow('Test routine 0').children[1].click();
  assert.equal(get('dayProgress').textContent,'6/8');assert.equal(get('dayPoints').textContent,'75');assert.equal(get('dqRecommendations').hidden,true);
  manualImport(packet);assert.match(get('dqManualStatus').textContent,/이미 가져왔거나/);
  ({ctx,get,timers}=boot());assert.equal(get('dqRecommendations').hidden,true);assert.equal(get('dayProgress').textContent,'6/8');assert.equal(get('levelNum').textContent,'62');
  get('dqCopyDay').click();await tick();const progress=JSON.parse(get('dqExportText').value);assert.equal(progress.format,'daily-quest-progress');assert.equal(progress.day.points,75);assert.equal(progress.day.completed,6);assert.equal(progress.day.quests[0].title,undefined);assert.equal(progress.day.decisions['local-2'],'excluded');
  get('dqExportTitles').checked=true;get('dqCopyDay').click();await tick();assert.equal(JSON.parse(get('dqExportText').value).day.quests[0].title,'Test routine 0');assert.equal(requests.length,0);
  console.log('PASS: no-login import, wrong date/invalid ID protection, accept/exclude/dedupe, restart persistence, privacy-controlled summary, zero network requests');
  console.log('PASS: existing level 62/points/history, title privacy, accept/exclude/dedupe, completion/undo, offline retry/reload, export, invalid restore, safe valid restore');
})().catch(e=>{console.error(e);process.exitCode=1;});
