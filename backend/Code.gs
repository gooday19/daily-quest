// Optional Daily Quest sync, installed once in the account owner's Apps Script.
// Never put the actual connection key or spreadsheet ID into the public repository.
const REC_HEADERS = ['date','id','title','difficulty','parent_id'];
const PROGRESS_HEADERS = ['date','device','updated_at','day_points','completed','total','total_points','level','snapshot_json'];

function setupDailyQuest() {
  const props = PropertiesService.getScriptProperties();
  let sheetId = props.getProperty('DQ_SHEET_ID');
  let ss;
  if (sheetId) ss = SpreadsheetApp.openById(sheetId);
  else {
    ss = SpreadsheetApp.create('Daily Quest 비공개 연동');
    props.setProperty('DQ_SHEET_ID', ss.getId());
  }
  ss.setSpreadsheetTimeZone('Asia/Seoul');
  ensureTab_(ss, 'Recommendations', REC_HEADERS);
  ensureTab_(ss, 'Progress', PROGRESS_HEADERS);
  let token = props.getProperty('DQ_KEY');
  if (!token) {
    token = (Utilities.getUuid()+Utilities.getUuid()+Utilities.getUuid()).replace(/-/g,'');
    props.setProperty('DQ_KEY',token);
  }
  console.log('비공개 시트: ' + ss.getUrl());
  console.log('연결 키 (본인 기기에만 입력): ' + token);
}

function ensureTab_(ss,name,headers) {
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1,1,1,headers.length).setValues([headers]);
    sh.setFrozenRows(1);
    sh.getRange(1,1,1,headers.length).setFontWeight('bold').setBackground('#20213a').setFontColor('#f0e6d3');
    sh.getRange('A:B').setNumberFormat('@');
    sh.setColumnWidth(1,120); sh.setColumnWidth(2,180); sh.setColumnWidth(3,300);
  } else if (JSON.stringify(sh.getRange(1,1,1,headers.length).getDisplayValues()[0]) !== JSON.stringify(headers)) {
    throw new Error('Unexpected headers: ' + name);
  }
  return sh;
}
function json_(x) { return ContentService.createTextOutput(JSON.stringify(x)).setMimeType(ContentService.MimeType.JSON); }
function date_(s) {return typeof s==='string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10)===s;}
function id_(s) {return typeof s==='string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(s) && !['__proto__','constructor','prototype'].includes(s);}
function diff_(s) {return ['easy','medium','hard'].includes(s);}
function secureEqual_(a,b) {
  if (typeof a!=='string'||typeof b!=='string'||a.length!==b.length) return false;
  let mismatch=0; for(let i=0;i<a.length;i++) mismatch |= a.charCodeAt(i)^b.charCodeAt(i); return mismatch===0;
}
function validDay_(d) {
  const nn = n=>Number.isSafeInteger(n)&&n>=0;
  if (!d || !date_(d.date) || ![d.points,d.total,d.completed,d.totalPoints,d.level].every(nn) || !Array.isArray(d.quests) || d.quests.length>300 || d.total!==d.quests.length || d.level!==Math.floor(d.totalPoints/200)+1) return false;
  if (d.completed !== d.quests.filter(q=>q&&q.completed===true).length || new Set(d.quests.map(q=>q&&q.id)).size!==d.quests.length) return false;
  if (!d.quests.every(q=>q&&id_(q.id)&&(q.sourceId===''||id_(q.sourceId))&&diff_(q.difficulty)&&typeof q.completed==='boolean'&&typeof q.repeat==='boolean'&&(q.title===undefined||(typeof q.title==='string'&&q.title.length<=1000)))) return false;
  if (!d.decisions || typeof d.decisions!=='object'||Array.isArray(d.decisions)||!Object.entries(d.decisions).every(([id,v])=>id_(id)&&['accepted','excluded'].includes(v))) return false;
  return JSON.stringify(d).length<=45000;
}
function doPost(e) {
  let lock;
  try {
    const raw=e && e.postData && e.postData.contents;
    if (!raw||raw.length>350000) return json_({ok:false,error:'invalid_request'});
    const req=JSON.parse(raw), props=PropertiesService.getScriptProperties();
    if (!secureEqual_(req.token,props.getProperty('DQ_KEY'))) return json_({ok:false,error:'unauthorized'});
    if (req.version!==1 || !id_(req.device)||!date_(req.date)||!Array.isArray(req.days)||req.days.length>7||!req.days.every(validDay_)||new Set(req.days.map(d=>d.date)).size!==req.days.length) return json_({ok:false,error:'invalid_request'});
    lock=LockService.getScriptLock(); if(!lock.tryLock(15000)) return json_({ok:false,error:'busy'});
    const ss=SpreadsheetApp.openById(props.getProperty('DQ_SHEET_ID'));
    const rec=ss.getSheetByName('Recommendations'), progress=ss.getSheetByName('Progress');
    if (!rec || !progress) return json_({ok:false,error:'not_configured'});
    const rows=progress.getLastRow()>1?progress.getRange(2,1,progress.getLastRow()-1,2).getDisplayValues():[];
    const byKey=new Map(rows.map((r,i)=>[r[0]+'|'+r[1],i+2]));
    let next=progress.getLastRow()+1;
    // One current snapshot per device/day: repeated requests replace the same row.
    for (const d of req.days) {
      const row=byKey.get(d.date+'|'+req.device)||next++;
      if (row>progress.getMaxRows()) progress.insertRowsAfter(progress.getMaxRows(),Math.max(100,row-progress.getMaxRows()));
      const range=progress.getRange(row,1,1,PROGRESS_HEADERS.length);
      progress.getRange(row,1,1,2).setNumberFormat('@');
      range.setValues([[d.date,req.device,new Date().toISOString(),d.points,d.completed,d.total,d.totalPoints,d.level,JSON.stringify(d)]]);
    }
    const suggestions=rec.getLastRow()>1?rec.getRange(2,1,rec.getLastRow()-1,REC_HEADERS.length).getDisplayValues():[];
    const seen=new Set(), results=[];
    for (const [date,id,title,difficulty,parentId] of suggestions) {
      if(date!==req.date || !id_(id) || !title.trim() || title.length>300 || !diff_(difficulty) || seen.has(id)) continue;
      seen.add(id);results.push({date,id,title,difficulty,parentId});
      if(results.length>=100) break;
    }
    SpreadsheetApp.flush();
    return json_({ok:true,recommendations:results});
  } catch(e) { return json_({ok:false,error:'server_error'}); }
  finally { if(lock&&lock.hasLock()) lock.releaseLock(); }
}
function doGet() { return json_({ok:false,error:'post_required'}); }
