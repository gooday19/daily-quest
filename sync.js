/* Daily Quest: optional, single-device progress sync. No credentials in source. */
(() => {
  'use strict';
  const CONFIG = 'dailyquest.sync.v1';
  const BACKUP = 'dailyquest.backup.previous';
  const allowedId = s => typeof s === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(s) && !['__proto__','constructor','prototype'].includes(s);
  const validDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10) === s;
  const validDiff = s => ['easy','medium','hard'].includes(s);
  const own = (obj,key) => Object.prototype.hasOwnProperty.call(obj,key);
  const randomId = () => crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2,'0')).join('');
  const el = id => document.getElementById(id);
  const endpointOK = url => /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url);
  let cfg;
  try { cfg = JSON.parse(localStorage.getItem(CONFIG) || '{}') || {}; } catch { cfg = {}; }
  if (!allowedId(cfg.device)) cfg.device = randomId();
  cfg.pending = Object.fromEntries(Object.entries(cfg.pending || {}).filter(([date,rev]) => validDate(date) && typeof rev === 'string'));
  cfg.manualRecs = Array.isArray(cfg.manualRecs) ? cfg.manualRecs.filter(validateRec) : [];
  let recommendations = [], viewedDate = '', inFlight = false, timer = null, rerun = false;
  const connected = () => endpointOK(cfg.endpoint || '') && /^[a-f0-9]{64,128}$/i.test(cfg.token || '');
  function persist() { localStorage.setItem(CONFIG, JSON.stringify(cfg)); }
  function status(message) { el('dqSyncStatus').textContent = message; }
  function queue(date) {
    if (!connected() || !validDate(date)) return;
    cfg.pending[date] = randomId();
    try { persist(); } catch { status('동기화 대기 상태를 저장하지 못했습니다.'); return; }
    clearTimeout(timer);
    timer = setTimeout(sync, 700);
  }
  function decisionMap(date, create = false) {
    if (!state.syncDecisions) { if (!create) return {}; state.syncDecisions = {}; }
    if (!own(state.syncDecisions,date)) { if (!create) return {}; state.syncDecisions[date] = {}; }
    return state.syncDecisions[date];
  }
  function snapshot(date, shareTitles = cfg.shareTitles) {
    const todos = state.todos[date] || [];
    return {date, points: state.points[date] || 0, total: todos.length, completed: todos.filter(t => t.completed).length,
      totalPoints: getTotalPoints(), level: getLevel(getTotalPoints()),
      decisions: decisionMap(date),
      quests: todos.map(t => ({id:t.id, sourceId:t.sourceId || '', difficulty:t.difficulty, completed:t.completed, repeat:!!t.repeat,
        ...(shareTitles ? {title:t.text} : {})}))};
  }
  function render() {
    const box = el('dqRecommendations');
    box.replaceChildren();
    const seen = new Set();
    const items = [...cfg.manualRecs, ...recommendations].filter(r => r.date === selectedDate && !seen.has(r.id) && (seen.add(r.id), true) &&
      !own(decisionMap(r.date), r.id) && !(state.todos[r.date] || []).some(t => t.sourceId === r.id));
    box.hidden = items.length === 0;
    if (!items.length) return;
    const heading = document.createElement('strong'); heading.textContent = '추천 퀘스트 · 선택해서 추가'; box.append(heading);
    for (const item of items) {
      const row = document.createElement('div'); row.className = 'dq-sync-row';
      const title = document.createElement('span'); title.textContent = `${item.title} · ${DIFF[item.difficulty].points}pt`;
      const accept = document.createElement('button'); accept.textContent = '추가'; accept.className = 'dq-action';
      accept.onclick = () => decide(item, true);
      const decline = document.createElement('button'); decline.textContent = '제외'; decline.className = 'dq-action dq-muted';
      decline.onclick = () => decide(item, false);
      row.append(title, accept, decline); box.append(row);
    }
  }
  function decide(item, accept) {
    if (item.date !== selectedDate || own(decisionMap(item.date), item.id)) return;
    const map = decisionMap(item.date, true);
    if (accept) {
      const todos = state.todos[item.date] || (state.todos[item.date] = []);
      const exact = todos.find(t => t.sourceId === item.id) || todos.find(t => !t.sourceId && t.text === item.title && t.difficulty === item.difficulty);
      if (exact) { exact.sourceId = item.id; }
      else { todos.push({id:randomId(),text:item.title,difficulty:item.difficulty,completed:false,repeat:false,sourceId:item.id}); recountPerfectDays(); }
      map[item.id] = 'accepted';
      trackActiveDate();
    } else { map[item.id] = 'excluded'; }
    saveState(); renderQuest(); updateHeader();
  }
  function validateRec(r) { return r && validDate(r.date) && allowedId(r.id) && typeof r.title === 'string' && r.title.trim() && r.title.length <= 300 && validDiff(r.difficulty); }
  function manualStatus(message) { el('dqManualStatus').textContent = message; }
  function importRecommendations(raw) {
    try {
      if (typeof raw !== 'string' || raw.length > 50000) throw Error('size');
      const packet = JSON.parse(raw.trim());
      if (packet.format !== 'daily-quest-recommendations' || packet.version !== 1 || !validDate(packet.date) || !Array.isArray(packet.quests) || packet.quests.length < 1 || packet.quests.length > 50) throw Error('schema');
      const items = packet.quests.map(q=>({date:packet.date,id:q.id,title:q.title,difficulty:q.difficulty,parentId:q.parentId}));
      if (!items.every(validateRec) || new Set(items.map(r=>r.id)).size!==items.length) throw Error('quest');
      // Reject unexpected dates to avoid silently adding recommendations to the wrong day.
      if (packet.date !== selectedDate) { manualStatus(`${packet.date} 추천입니다. 날짜를 ${packet.date}로 이동한 후 다시 가져오세요.`); return; }
      const previous = cfg.manualRecs;
      const known = new Set(previous.map(r=>r.date+'|'+r.id));
      const newItems = items.filter(r=>!known.has(r.date+'|'+r.id) && !own(decisionMap(r.date),r.id) && !(state.todos[r.date]||[]).some(t=>t.sourceId===r.id));
      cfg.manualRecs = previous.concat(newItems);
      try { persist(); } catch (e) { cfg.manualRecs=previous; throw e; }
      render();
      manualStatus(newItems.length ? `추천 ${newItems.length}개를 가져왔습니다. 아래에서 추가 또는 제외하세요.` : '이미 가져왔거나 처리한 추천입니다.');
      el('dqImportText').value='';
    } catch { manualStatus('가져오지 못했습니다. ChatGPT가 제공한 추천 묶음 전체를 복사해 붙여넣으세요.'); }
  }
  async function pasteRecommendations() {
    try { importRecommendations(await navigator.clipboard.readText()); }
    catch { el('dqImportText').focus(); manualStatus('직접 붙여넣기 칸에 복사한 내용을 붙여넣고 가져오기를 누르세요.'); }
  }
  async function copyDay() {
    const day = snapshot(selectedDate,el('dqExportTitles').checked);
    // The user explicitly selects and copies only this day's record; no network request is made.
    const raw = JSON.stringify({format:'daily-quest-progress',version:1,day});
    el('dqExportText').value = raw;
    try { await navigator.clipboard.writeText(raw); manualStatus('기록을 복사했습니다. ChatGPT 대화에 붙여넣으세요.'); }
    catch { el('dqExportText').focus(); el('dqExportText').select?.(); manualStatus('아래 기록을 직접 복사한 후 ChatGPT 대화에 붙여넣으세요.'); }
  }
  async function sync() {
    if (!connected()) return;
    if (inFlight) { rerun = true; return; }
    inFlight = true;
    const session = cfg.endpoint + '|' + cfg.token;
    const requestedDate = selectedDate;
    const batch = Object.entries(cfg.pending).sort().slice(0, 7);
    status('동기화 중…');
    try {
      const response = await fetch(cfg.endpoint, {method:'POST', headers:{'Content-Type':'text/plain;charset=UTF-8'}, credentials:'omit', redirect:'follow', referrerPolicy:'no-referrer',
        signal:AbortSignal.timeout ? AbortSignal.timeout(25000) : undefined,
        body:JSON.stringify({version:1, token:cfg.token, device:cfg.device, date:requestedDate, days:batch.map(([date]) => snapshot(date))})});
      if (!response.ok) throw new Error('HTTP');
      const result = await response.json();
      if (result.ok !== true || !Array.isArray(result.recommendations)) throw new Error('서버 응답');
      if (session !== cfg.endpoint + '|' + cfg.token) return;
      for (const [date,rev] of batch) if (cfg.pending[date] === rev) delete cfg.pending[date];
      persist();
      recommendations = result.recommendations.filter(validateRec);
      render();
      status('최근 동기화: ' + new Date().toLocaleString('ko-KR') + (Object.keys(cfg.pending).length ? ' · 추가 전송 대기' : ''));
      if (Object.keys(cfg.pending).length || requestedDate !== selectedDate) rerun = true;
    } catch { if (session === cfg.endpoint + '|' + cfg.token) status('연결 실패 · 기록은 기기에 저장됩니다. 인터넷/연동 설정 확인 후 다시 시도하세요.'); }
    finally { inFlight = false; if (rerun) { rerun = false; clearTimeout(timer); timer = setTimeout(sync, 700); } }
  }
  function configure() {
    if (inFlight) { status('동기화 중입니다. 잠시 후 다시 시도하세요.'); return; }
    const endpoint = el('dqEndpoint').value.trim(), token = el('dqToken').value.trim();
    if (!endpointOK(endpoint) || !/^[a-f0-9]{64,128}$/i.test(token)) { status('Apps Script 웹 앱 URL과 연결 키를 확인하세요.'); return; }
    if (connected() && (cfg.endpoint !== endpoint || cfg.token !== token) && !confirm('연동 대상을 변경하시겠습니까? 기존 기기 기록은 유지됩니다.')) return;
    if (cfg.endpoint !== endpoint || cfg.token !== token) { cfg.pending = {}; recommendations = []; }
    cfg.endpoint = endpoint; cfg.token = token; cfg.shareTitles = el('dqShareTitles').checked;
    try { persist(); } catch { status('연동 설정을 저장하지 못했습니다.'); return; }
    render(); queue(getToday()); void sync();
  }
  function disconnect() {
    if (inFlight) { status('동기화 중입니다. 잠시 후 다시 시도하세요.'); return; }
    if (!confirm('연동을 해제하시겠습니까? 기기 기록과 시트의 기존 기록은 유지됩니다.')) return;
    delete cfg.endpoint; delete cfg.token; cfg.pending = {}; recommendations = [];
    try { persist(); } catch { status('연동 해제 설정 저장 실패'); return; }
    el('dqEndpoint').value = ''; el('dqToken').value = ''; render(); status('연동 해제됨');
  }
  function exportBackup() {
    const blob = new Blob([JSON.stringify({version:1,state},null,2)],{type:'application/json'});
    const url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = `daily-quest-${getToday()}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const obj = x => x && typeof x === 'object' && !Array.isArray(x);
  function validBackup(s) {
    if (!obj(s) || !obj(s.todos) || !obj(s.points) || !obj(s.streak) || !Array.isArray(s.unlocked) || !s.unlocked.every(x=>typeof x==='string')) return false;
    const nonneg = x => Number.isSafeInteger(x) && x >= 0;
    if (!['totalCompleted','hardCompleted','perfectDays'].every(k=>nonneg(s[k])) || !nonneg(s.streak.current) || !nonneg(s.streak.max) || !(s.streak.lastDate===null || validDate(s.streak.lastDate))) return false;
    if (!['totalRepeatSet','totalRepeatCopied','earlyBird'].every(k=>s[k]===undefined || nonneg(s[k]))) return false;
    if (s.activeDates !== undefined && (!Array.isArray(s.activeDates) || !s.activeDates.every(validDate))) return false;
    if (!Object.entries(s.points).every(([d,p])=>validDate(d)&&nonneg(p))) return false;
    if (!Object.entries(s.todos).every(([d,ts])=>validDate(d)&&Array.isArray(ts)&&new Set(ts.map(t=>t?.id)).size===ts.length && ts.every(t=>obj(t)&&allowedId(t.id)&&typeof t.text==='string'&&validDiff(t.difficulty)&&typeof t.completed==='boolean'&&(t.repeat===undefined||typeof t.repeat==='boolean')&&(t.sourceId===undefined||allowedId(t.sourceId))))) return false;
    if (s.syncDecisions !== undefined && (!obj(s.syncDecisions) || !Object.entries(s.syncDecisions).every(([d,ds])=>validDate(d)&&obj(ds)&&Object.entries(ds).every(([id,v])=>allowedId(id)&&['accepted','excluded'].includes(v))))) return false;
    return true;
  }
  async function restore(file) {
    if (!file) return;
    try {
      if (file.size > 5*1024*1024) throw new Error('size');
      const data = JSON.parse(await file.text());
      const incoming = data.version === 1 ? data.state : data;
      if (!validBackup(incoming)) throw new Error('schema');
      if (!confirm(`백업의 기록 ${Object.keys(incoming.todos).length}일을 복원할까요? 현재 기록은 기기에 별도 백업됩니다.`)) return;
      localStorage.setItem(BACKUP, JSON.stringify(state));
      const next = {...defaultState(),...incoming};
      localStorage.setItem('dailyquest',JSON.stringify(next));
      state = next; renderQuest(); updateHeader(); renderStats(); renderAchievements();
      queue(getToday()); status('백업 복원 완료. 이전 기록도 기기에 별도 보관했습니다.');
    } catch { status('복원 실패 · 올바른 Daily Quest 백업인지 확인하세요.'); }
    finally { el('dqRestore').value = ''; }
  }
  function downloadPrevious() {
    const raw = localStorage.getItem(BACKUP);
    if (!raw) { status('이전 복원 백업이 없습니다.'); return; }
    const blob = new Blob([JSON.stringify({version:1,state:JSON.parse(raw)},null,2)],{type:'application/json'});
    const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = 'daily-quest-before-restore.json'; a.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  window.DailyQuestSync = {
    onChange:queue,
    onRender() { render(); if (viewedDate !== selectedDate) { viewedDate = selectedDate; if (connected()) void sync(); } }
  };
  el('dqEndpoint').value = cfg.endpoint || ''; el('dqToken').value = cfg.token || ''; el('dqShareTitles').checked = !!cfg.shareTitles;
  el('dqPaste').onclick = () => void pasteRecommendations();
  el('dqImport').onclick = () => importRecommendations(el('dqImportText').value);
  el('dqCopyDay').onclick = () => void copyDay();
  el('dqConnect').onclick = configure; el('dqDisconnect').onclick = disconnect;
  el('dqRefresh').onclick = () => { queue(selectedDate); void sync(); };
  el('dqBackup').onclick = exportBackup; el('dqRestore').onchange = e => void restore(e.target.files[0]); el('dqPrevious').onclick = downloadPrevious;
  document.addEventListener('visibilitychange', () => { if (document.visibilityState==='visible' && connected()) { queue(getToday()); void sync(); } });
  window.addEventListener('online', () => { if (connected()) void sync(); });
  if (connected()) queue(getToday());
  window.DailyQuestSync.onRender();
})();
