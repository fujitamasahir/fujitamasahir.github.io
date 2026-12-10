'use strict';
const $=id=>document.getElementById(id);let catalog=[],mazeIndex=0,objects=[],pedestrians=[],strategy='periodic',tool='object',cursor=[1,1],cellGeom=null,latestFrame=-1,lastResult=null,lastConfig=null,gamepadPrev=new Set(),lastPadAction=0,ws;
let difficulty='medium',difficultyRules={},pendingDifficulty='medium',settingsOpen=false;
const LEVELS=['easy','medium','hard'];
let pauseUndo=[];
let liveState=null,pausedDraft=null,pauseBusy=false,pauseTool='object',pauseCursor=[1,1];
let skipping=false,reviewSteps=[],reviewCursor=0,reviewRequest=0,reviewOpening=false;
let reviewHold={dir:0,since:0,next:0};
const rules=()=>difficultyRules[difficulty];
let specialChallenge=null;
const partyCode = new URLSearchParams(location.search).get('party');
let partySession = null;
const soloScoreModule = import('./party/scoring.js');
let scoreRun;
let soloResult = null;
let replayEdits = [];
let ownerReplay = null;
function recordReplayEdit(action, layout = pausedDraft) {
 replayEdits.push({ step: layout?.step ?? liveState?.step ?? 0, action, energy: quickPlay.energy(),
  objects: (layout?.objects ?? liveState?.objects ?? []).map(cell => [...cell]),
  people: (layout?.pedestrians ?? liveState?.people ?? []).map(cell => [...cell]) });
}
async function exportSoloReplay() {
 const edits = replayEdits;
 const replay = await api('/api/replay-export');
 return { ...replay, edits };
}
async function openOwnerReplay(key, token) {
 try {
  const { readLeaderReplay } = await import('./party/champions.js');
  ownerReplay = await readLeaderReplay(key, token);
  await openReview();
 } catch (error) {
  toast(error.message);
 }
}

async function showSoloRanking(submit, result = soloResult) {
 if (!result) return;
 try {
  const { openSoloLeaderboard } = await import('./party/leaderboard.js?v=2');
  await openSoloLeaderboard(result.config, result.points, submit, exportSoloReplay);
 } catch {
  toast('Ranking unavailable. Please try again.');
 }
}
let partyPlaying = false;
let partyScoreRequest = 0;

async function initializeParty() {
 const link = $('partyLink');
 const lobby = new URL('./party/', location.href);
 lobby.searchParams.set('join', partyCode);
 lobby.searchParams.set('view', 'lobby');
 link.href = lobby.href;
 link.textContent = 'Return to party lobby';
 try {
  const { connect } = await import('./party/game-session.js?v=5');
  const session = await connect(partyCode);
  const config = session.config;
  const index = config.maze_id === null ? mazeIndex : catalog.findIndex(maze => maze.id === config.maze_id);
  if (index < 0) throw Error('This party maze is unavailable.');
  if (config.maze_id !== null) setMaze(index);
  if (config.difficulty !== null) setDifficulty(config.difficulty);
  if (config.strategy !== null) selectHero(config.strategy);
  await validate();
  partySession = session;
  partyPlaying = true;
  document.body.classList.add('party-match');
  document.body.classList.toggle('party-fixed-maze', config.maze_id !== null);
  document.body.classList.toggle('party-fixed-robot', config.strategy !== null);
  if (config.strategy !== null) {
   for (const element of document.querySelectorAll('[data-character], [data-strategy]')) {
    element.hidden = (element.dataset.character ?? element.dataset.strategy) !== config.strategy;
   }
  }
  session.subscribe(playing => {
   partyPlaying = playing;
   if (!playing) $('partyStatus').textContent = 'The party has ended or is unavailable.';
  });
 } catch (error) {
  $('partyStatus').textContent = error.message;
 }
}

async function submitPartyResult(result, total) {
 const request = ++partyScoreRequest;
 const output = $('partyScore');
 const session = partySession;
 output.hidden = false;
 output.textContent = 'Saving score…';

 // Capture the completed run before a player can start another challenge.
 // The ranking code compresses and uploads it only if the score becomes first.
 const replay = exportSoloReplay().then(value => ({ value }), error => ({ error }));
 const sharedSave = (async () => {
  const { saveScoreWithReplay } = await import('./party/champions.js');
  await saveScoreWithReplay(result, session.playerName, total, async () => {
   const archived = await replay;
   if (archived.error) throw archived.error;
   return archived.value;
  });
 })();
 const [room, shared] = await Promise.allSettled([session.submit(result), sharedSave]);
 if (request !== partyScoreRequest) return;
 const messages = [];
 if (room.status === 'rejected') messages.push('Party standings could not be updated.');
 else if (room.value > total) messages.push('Party best: ' + room.value + ' pt');
 if (shared.status === 'rejected') messages.push('Public ranking could not be saved.');
 else void refreshMazeBest(true);
 output.textContent = messages.join(' ');
}
const quickConfig=()=>{const maze_id=current().id,selected=specialChallenge?.maze_id===maze_id&&specialChallenge.strategy===strategy&&specialChallenge.difficulty===difficulty;return {maze_id,strategy,difficulty,seed:partySession?.config.seed??(selected?specialChallenge.seed:quickPlay.seed(maze_id,strategy,difficulty)),day:selected?specialChallenge.day:undefined}};
function currentRankConfig() {
 const { maze_id, strategy, difficulty } = quickConfig();
 return { maze_id, strategy, difficulty, mazeLabel: 'Maze ' + (mazeIndex + 1), robotLabel: quickPlay.names[strategy] };
}
let mazeBestRequest = 0;
let mazeBestMatch = '';
async function refreshMazeBest(force) {
 const config = currentRankConfig(), match = JSON.stringify(config);
 if (!force && mazeBestMatch === match) return;
 mazeBestMatch = match;
 const request = ++mazeBestRequest;
 const score = $('mazeBestScore'), button = $('mazeRanking');
 score.textContent = '…';
 button.disabled = false;
 button.setAttribute('aria-label', 'Open ranking for ' + config.mazeLabel + ', ' + config.robotLabel + ', ' + config.difficulty);
 try {
  const { readSoloScores } = await import('./party/firebase.js?v=4');
  const [leader] = await readSoloScores(config);
  if (request === mazeBestRequest) score.textContent = leader ? leader.score + ' pt' : '—';
 } catch {
  if (request === mazeBestRequest) {
   score.textContent = '—';
   mazeBestMatch = '';
  }
 }
}
function refreshQuick(force = false) {
 if (!catalog.length) return;
 quickPlay.updateSetup(quickConfig(), catalog.length);
 if (!document.body.classList.contains('booting')) void refreshMazeBest(force);
}
const colors={wall:'#263647',free:'#101a26',unknown:'#5f6978',memoryFree:'#174247',memoryWall:'#60413a',object:'#f19a43',ped:'#f26970',cyan:'#49e0eb',gold:'#ffca63',robot:'#64b4ff'};
async function api(url,options={}){return browserGame.api(url,options)}
let toastTimer;
function toast(s){$('toast').textContent=s;$('toast').classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').classList.remove('show'),2300)}
function current(){return catalog[mazeIndex]}
function setTool(t){tool=t;for(const [id,v] of [['objectTool','object'],['pedTool','ped']]){const b=$(id);b.classList.toggle('active',t===v);b.setAttribute('aria-pressed',String(t===v))}}
const editorCanvas=$('editorCanvas');
const desktopEditorSize=[editorCanvas.width,editorCanvas.height];
const compactEditor=matchMedia('(max-width: 800px) and (orientation: portrait)');
compactEditor.addEventListener('change',()=>{if(current())renderEditor()});
function sizeEditorCanvas(maze){
 const [width,height]=compactEditor.matches?[maze.width*32,maze.height*32]:desktopEditorSize;
 if(editorCanvas.width!==width)editorCanvas.width=width;
 if(editorCanvas.height!==height)editorCanvas.height=height;
}
function dimensions(canvas,maze){const pad=canvas===editorCanvas&&compactEditor.matches?0:30,scale=Math.min((canvas.width-pad*2)/maze.width,(canvas.height-pad*2)/maze.height);const w=scale*maze.width,h=scale*maze.height;return {x:(canvas.width-w)/2,y:(canvas.height-h)/2,scale,w,h}}
function drawMap(canvas,maze,{memory=null,objects:obs=[],peds=[],robot=null,trajectory=[],cursorCell=null,editor=false,northUp=false,observedObjects=[],observedPeople=[]}={}){const ctx=canvas.getContext('2d',{alpha:false});ctx.fillStyle='#0b111a';ctx.fillRect(0,0,canvas.width,canvas.height);const d=dimensions(canvas,maze);cellGeom=d;const displayY=y=>northUp?maze.height-1-y:y;for(let y=0;y<maze.height;y++)for(let x=0;x<maze.width;x++){const bit=maze.wall_rows[y][x],v=memory?memory[y][x]:null;const wallColor=({R:'#355c88',BP:'#327d70',M:'#76529b'}[maze.mechanism]||colors.wall);ctx.fillStyle=memory?(v<0?(bit==='1'?wallColor:colors.free):v===1?wallColor:colors.memoryFree):(bit==='1'?wallColor:colors.free);ctx.globalAlpha=memory&&v<0?.23:1;ctx.fillRect(d.x+x*d.scale,d.y+displayY(y)*d.scale,d.scale-.7,d.scale-.7);ctx.globalAlpha=1;if((!memory||v===1)&&bit==='1'){const X=d.x+x*d.scale,Y=d.y+displayY(y)*d.scale,z=d.scale;ctx.fillStyle='#ffffff25';ctx.fillRect(X,Y,z-.7,z*.16);ctx.fillStyle='#00000055';ctx.fillRect(X,Y+z*.72,z-.7,z*.28);ctx.fillRect(X+z*.78,Y,z*.22,z*.72)}if(!memory&&bit==='0'){ctx.fillStyle='#ffffff08';ctx.fillRect(d.x+x*d.scale+1,d.y+displayY(y)*d.scale+1,d.scale-2,d.scale-2)}}
const detected=(cells,x,y)=>cells.some(p=>p[0]===x&&p[1]===y);
for(const [x,y] of obs){ctx.globalAlpha=memory?(detected(observedObjects,x,y)?1:.23):1;ctx.fillStyle=colors.object;ctx.beginPath();ctx.roundRect(d.x+x*d.scale+d.scale*.19,d.y+displayY(y)*d.scale+d.scale*.19,d.scale*.62,d.scale*.62,3);ctx.fill();ctx.globalAlpha=1}
for(const [x,y] of peds){ctx.globalAlpha=memory?(detected(observedPeople,x,y)?1:.23):1;ctx.fillStyle=colors.ped;ctx.beginPath();ctx.arc(d.x+(x+.5)*d.scale,d.y+(displayY(y)+.5)*d.scale,d.scale*.3,0,Math.PI*2);ctx.fill();ctx.strokeStyle='#ffd5d4';ctx.lineWidth=2;ctx.stroke();ctx.globalAlpha=1}
// Render the last detected pedestrian location at full opacity, even if the real person moved.
if(memory){for(const [x,y] of observedPeople){if(detected(peds,x,y))continue;ctx.globalAlpha=1;ctx.strokeStyle=colors.ped;ctx.lineWidth=2;ctx.beginPath();ctx.arc(d.x+(x+.5)*d.scale,d.y+(displayY(y)+.5)*d.scale,d.scale*.28,0,Math.PI*2);ctx.stroke()}}
const [sx,sy]=maze.start,[gx,gy]=maze.goal;ctx.save();ctx.translate(d.x+(sx+.5)*d.scale,d.y+(displayY(sy)+.5)*d.scale);ctx.scale(d.scale/20,d.scale/20);ctx.fillStyle='#a7d9ff';ctx.beginPath();ctx.roundRect(-4,-9,8,7,2);ctx.fill();ctx.fillRect(-5,-1,10,6);ctx.fillRect(-8,-1,2,7);ctx.fillRect(6,-1,2,7);ctx.fillRect(-4,5,3,5);ctx.fillRect(1,5,3,5);ctx.restore();ctx.save();ctx.translate(d.x+(gx+.5)*d.scale,d.y+(displayY(gy)+.5)*d.scale);const z=d.scale;ctx.shadowColor='#ffb72e';ctx.shadowBlur=z*.9;ctx.strokeStyle='#ffdc89';ctx.lineWidth=Math.max(1,z*.08);ctx.beginPath();ctx.ellipse(0,z*.26,z*.38,z*.14,0,0,Math.PI*2);ctx.stroke();ctx.fillStyle='#ffb932';ctx.beginPath();ctx.moveTo(0,z*.25);ctx.bezierCurveTo(-z*.7,-z*.48,-z*.23,-z*.75,0,-z*.75);ctx.bezierCurveTo(z*.55,-z*.75,z*.53,-z*.32,0,z*.25);ctx.fill();ctx.stroke();ctx.shadowBlur=0;ctx.fillStyle='#493017';ctx.beginPath();ctx.arc(0,-z*.36,z*.13,0,Math.PI*2);ctx.fill();ctx.restore();
if(trajectory.length>1){ctx.beginPath();trajectory.forEach((p,i)=>{const X=d.x+(p[0]+.5)*d.scale,Y=d.y+(displayY(p[1])+.5)*d.scale;i?ctx.lineTo(X,Y):ctx.moveTo(X,Y)});ctx.strokeStyle='#62bdffb0';ctx.lineWidth=Math.max(2,d.scale*.12);ctx.stroke()}
if(robot){const [x,y]=robot.position;const cx=d.x+(x+.5)*d.scale,cy=d.y+(displayY(y)+.5)*d.scale;ctx.save();ctx.translate(cx,cy);ctx.rotate((northUp?-1:1)*robot.heading_yaw);ctx.fillStyle=colors.robot;ctx.shadowColor=colors.robot;ctx.shadowBlur=d.scale*.8;ctx.beginPath();ctx.moveTo(d.scale*.4,0);ctx.lineTo(-d.scale*.25,-d.scale*.25);ctx.lineTo(-d.scale*.18,d.scale*.25);ctx.closePath();ctx.fill();ctx.restore()}
if(editor&&cursorCell){const[x,y]=cursorCell;ctx.strokeStyle='#eaf8ff';ctx.lineWidth=3;ctx.strokeRect(d.x+x*d.scale+1,d.y+displayY(y)*d.scale+1,d.scale-2,d.scale-2)} }
let stripIndex=-1,stripUnlocked=-1;
function updateMazeStrip(){
 const strip=$('mazeStrip');
 if(!strip.children.length){
  catalog.forEach((m,index)=>{
   const button=document.createElement('button');button.type='button';button.title='Maze '+(index+1)+' · '+m.mechanism;
   button.setAttribute('aria-label',button.title);button.onclick=()=>setMaze(index);
   const canvas=document.createElement('canvas');canvas.width=m.width;canvas.height=m.height;
   const ctx=canvas.getContext('2d');ctx.fillStyle='#0c1622';ctx.fillRect(0,0,m.width,m.height);
   ctx.fillStyle=({R:'#659fe0',BP:'#56c6aa',M:'#a58be7'}[m.mechanism]||'#94a6b8');
   for(let y=0;y<m.height;y++)for(let x=0;x<m.width;x++)if(m.wall_rows[y][x]==='1')ctx.fillRect(x,m.height-1-y,1,1);
   button.append(canvas);strip.append(button);
  });
 }
 const unlocked=quickPlay.unlocked(catalog.length);if(stripIndex===mazeIndex&&stripUnlocked===unlocked)return;stripIndex=mazeIndex;stripUnlocked=unlocked;
 Array.from(strip.children).forEach((b,index)=>{const locked=false;b.classList.toggle('selected',index===mazeIndex);b.classList.toggle('locked',locked);b.disabled=locked;b.setAttribute('aria-pressed',String(index===mazeIndex));b.setAttribute('aria-label','Maze '+(index+1)+(locked?' (locked)':''));});
}
function inventoryIcon(object){
 return object?'<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M3 12L20 3L37 12L20 22Z" fill="#ffd18b" stroke="#bc813e"/><path d="M3 12L20 22V38L3 28Z" fill="#bd7632"/><path d="M20 22L37 12V28L20 38Z" fill="#805020"/><path d="M12 7L29 17V32" fill="none" stroke="#fff1bd" stroke-width="3" opacity=".7"/></svg>':'<svg viewBox="0 0 40 48" aria-hidden="true"><ellipse cx="20" cy="45" rx="13" ry="2" fill="#0005"/><circle cx="20" cy="8" r="6" fill="#f0b78d"/><path d="M14 15Q20 12 26 15L29 29H11Z" fill="#e47775"/><path d="M14 18L7 29M26 18L33 29" stroke="#f0b78d" stroke-width="5" stroke-linecap="round"/><path d="M16 28L14 43M24 28L26 43" stroke="#526b8a" stroke-width="7" stroke-linecap="round"/><path d="M11 44H16M24 44H30" stroke="#222e40" stroke-width="4" stroke-linecap="round"/><path d="M16 16L14 26" stroke="#ffaaa0" stroke-width="2"/></svg>';
}
function renderEditor(){const m=current();sizeEditorCanvas(m);drawMap(editorCanvas,m,{northUp:true,objects,peds:pedestrians,editor:true,cursorCell:cursor});$('mazeIdentity').textContent=`MAZE ${String(mazeIndex+1).padStart(2,'0')} / ${catalog.length}`;$('mazeType').textContent='TYPE '+m.mechanism;$('mazeType').dataset.type=m.mechanism;updateMazeStrip();for(const [id,used,icon] of [['objectCount',objects.length,'◆'],['pedCount',pedestrians.length,'♟']]){const el=$(id);el.setAttribute('aria-label',`${Number(el.dataset.max)-used} remaining`);el.replaceChildren(...Array.from({length:Number(el.dataset.max)},(_,i)=>{const s=document.createElement('i');s.className=i<used?'spent':'';s.innerHTML=inventoryIcon(id==='objectCount');return s}))}}
async function validate(){const rev=revision;const v=await api('/api/validate',{method:'POST',body:JSON.stringify({maze_id:current().id,objects,pedestrians,difficulty})});if(rev!==revision||editing)return v;const el=$('validation');el.textContent=v.valid?'':v.errors.join(' ');el.hidden=v.valid;el.classList.toggle('error',!v.valid);$('startBtn').disabled=!v.valid;return v}
function clearEdits(){objects=[];pedestrians=[];validate().catch(e=>toast(e.message));renderEditor()}
let editing=false,starting=false,revision=0;
async function place(cell,remove=false,kind=tool){
 if(editing||starting||settingsOpen)return;
 const m=current(),[x,y]=cell;if(x<0||y<0||x>=m.width||y>=m.height)return;
 const same=p=>p[0]===x&&p[1]===y,hasO=objects.some(same),hasP=pedestrians.some(same);
 const o=objects.filter(p=>!same(p)),q=pedestrians.filter(p=>!same(p));
 if(!remove&&kind!=='remove'){
  const alreadyPlaced=kind==='object'?hasO:hasP;
  if(!alreadyPlaced&&browserGame.nearRobot(cell,m.start)){toast(browserGame.robotClearanceWarning);return}
  if(kind==='object'&&!hasO)o.push([x,y]);
  if(kind==='ped'&&!hasP)q.push([x,y]);
 }
 editing=true;$('startBtn').disabled=true;
 try{const v=await api('/api/validate',{method:'POST',body:JSON.stringify({maze_id:m.id,objects:o,pedestrians:q,difficulty})});if(!v.valid){toast(v.errors.join(' '));return}objects=o;pedestrians=q;renderEditor();quickPlay.feedback('tap')}catch(e){toast(e.message)}finally{editing=false;$('startBtn').disabled=false}
}
function moveCursor(dx,dy){const m=current();cursor=[Math.max(0,Math.min(m.width-1,cursor[0]+dx)),Math.max(0,Math.min(m.height-1,cursor[1]-dy))];renderEditor()}
function cycleStrategy(delta){const i=HERO_NAMES.indexOf(strategy);selectHero(HERO_NAMES[(i+delta+3)%3],delta)}
function setMaze(n,special=false){if(partySession?.config.maze_id||editing||starting||settingsOpen||!catalog.length)return;const next=(n+catalog.length)%catalog.length;specialChallenge=null;revision++;mazeIndex=next;cursor=[Math.min(cursor[0],current().width-1),Math.min(cursor[1],current().height-1)];clearEdits();refreshQuick()}
function cycleMaze(delta){const count=catalog.length;if(!count)return;setMaze(mazeIndex>=count?(delta>0?0:count-1):(mazeIndex+delta+count)%count)}
function pointerCell(e){
 const canvas=e.currentTarget,r=canvas.getBoundingClientRect(),d=dimensions(canvas,current());
 const scale=Math.min(r.width/canvas.width,r.height/canvas.height);
 const px=(e.clientX-r.left-(r.width-canvas.width*scale)/2)/scale;
 const py=(e.clientY-r.top-(r.height-canvas.height*scale)/2)/scale;
 return [Math.floor((px-d.x)/d.scale),current().height-1-Math.floor((py-d.y)/d.scale)];
}
$('editorCanvas').addEventListener('pointermove',e=>{if(e.pointerType==='touch')return;const [x,y]=pointerCell(e);cursor=[Math.max(0,Math.min(current().width-1,x)),Math.max(0,Math.min(current().height-1,y))];renderEditor()});
function editAtPointer(e){const [x,y]=pointerCell(e);if(x<0||y<0||x>=current().width||y>=current().height)return;cursor=[x,y];place(cursor,e.button===2)}
let touchStart=null;
$('editorCanvas').addEventListener('pointerdown',e=>{if(e.pointerType==='touch'){touchStart={id:e.pointerId,x:e.clientX,y:e.clientY};return}editAtPointer(e)});
$('editorCanvas').addEventListener('pointerup',e=>{if(e.pointerType==='touch'&&touchStart?.id===e.pointerId){const p=touchStart;touchStart=null;if(Math.hypot(e.clientX-p.x,e.clientY-p.y)<12)editAtPointer(e)}});
$('editorCanvas').addEventListener('pointercancel',()=>{touchStart=null});
$('editorCanvas').addEventListener('contextmenu',e=>e.preventDefault());$('prevMaze').onclick=()=>cycleMaze(-1);$('nextMaze').onclick=()=>cycleMaze(1);$('objectTool').onclick=()=>setTool('object');$('pedTool').onclick=()=>setTool('ped');document.querySelectorAll('.strategy').forEach(b=>b.onclick=()=>selectHero(b.dataset.strategy));
function screen(name){quickPlay.setMusicMode(name==='liveScreen'?'play':'menu');if(matchMedia('(max-width:800px)').matches)requestAnimationFrame(()=>window.scrollTo(0,0));g1View.hide();stopResultEffects();$('settingsBtn').hidden=name!=='setupScreen';document.querySelectorAll('.screen').forEach(s=>s.classList.remove('active'));$(name).classList.add('active');if(name==='setupScreen'){positionHeroRing(heroAngle);playHeroMotion(strategy)}else {++heroSpin;heroTarget=HERO_NAMES.indexOf(strategy);positionHeroRing(heroTarget);stopHeroMotion()}}
async function playLoadingPose(name) {
 const loading = $('challengeLoadingScreen');
 const still = $('challengeLoadingStill');
 const canvas = $('challengeLoadingMotion');
 const portrait = portraitView.still(name);
 if (portrait) still.src = portrait;
 else still.removeAttribute('src');
 still.hidden = !portrait;
 canvas.hidden = true;
 const token = motionToken;
 if (matchMedia('(prefers-reduced-motion: reduce)').matches || !await portraitView.load()) return;
 if (token !== motionToken || !loading.classList.contains('active')) return;
 let next = 0, index = 0;
 function tick(now) {
  if (token !== motionToken || !loading.classList.contains('active')) return;
  if (now >= next) {
   if (!portraitView.draw(name, index, canvas)) return;
   canvas.hidden = false;
   still.hidden = true;
   index = (index + 1) % 60;
   next = now + 50;
  }
  requestAnimationFrame(tick);
 }
 requestAnimationFrame(tick);
}
async function startChallenge(cfg=null) {
 if(starting||editing||settingsOpen||quickPlay.baselineBusy()||!$('tutorialModal').hidden||!$('localScoreModal').hidden||$('startBtn').disabled)return;
 starting = true;
 try {
  const payload=cfg||{...quickConfig(),objects,pedestrians,render_3d:$('render3d').checked,backend:'mujoco-wasm'};
  screen('challengeLoadingScreen');
  void playLoadingPose(payload.strategy);
  if (partyCode !== null) {
   if (!partySession || !partyPlaying) throw Error('Return to the party lobby to check the challenge status.');
   await partySession.assertPlaying();
  }
  const v=await api('/api/challenge',{method:'POST',body:JSON.stringify(payload)});
  if(!v.ok)throw Error(v.error);
  lastConfig=payload;quickPlay.start(payload);replayEdits=[];recordReplayEdit("Initial layout",{step:0,objects:payload.objects,pedestrians:payload.pedestrians});latestFrame=-1;skipping=false;liveState=null;pausedDraft=null;pauseUndo=[];pauseBusy=false;syncPauseControls();reviewSteps=[];reviewRequest++;$('skipBtn').disabled=false;$('skipBtn').innerHTML='<kbd class="a">A</kbd> FINISH';$('liveContact').hidden=true;$('liveContact').textContent='';$('stepValue').textContent='0';$('obsValue').textContent='0';$('liveMaze').textContent=`MAZE ${mazeIndex+1}`;$('liveStrategy').textContent=quickPlay.names[payload.strategy];$('liveDifficulty').textContent=(payload.difficulty||difficulty).toUpperCase();$('stepLimit').textContent='/ '+rules().step_limit;$('obsLimit').textContent='/ '+rules().max_observations;$('scene3d').hidden=true;$('truthCanvas').hidden=false;$('renderStatus').textContent='';
  connectWS();
 } catch (error) {
  screen('setupScreen');
  throw error;
 } finally {
  starting = false;
 }
}
$('startBtn').onclick=()=>startChallenge().catch(e=>toast(e.message));
function connectWS() {
 browserGame.play(s => {
  if ($('challengeLoadingScreen').classList.contains('active')) {
   if (!s.position && s.status !== 'finished') return;
   screen('liveScreen');
  }
  liveState = s;
  if (!skipping || s.status === 'finished') drawLive(s);
  if (s.status === 'finished' && $('liveScreen').classList.contains('active')) {
   lastResult = s.result;
   showResult(s.result, s);
  }
 }, e => {
  $('liveStatus').textContent = e.message;
  toast(e.message);
  console.error('Game engine:', e);
  screen('setupScreen');
  skipping = false;
 });
}
async function skipChallenge(){
 if(skipping||pauseBusy||liveState?.status!=='running'||!$('liveScreen').classList.contains('active'))return;
 skipping=true;$('skipBtn').disabled=true;$('skipBtn').textContent='FINISHING CHALLENGE…';
 try{await api('/api/skip',{method:'POST'})}
 catch(error){skipping=false;$('skipBtn').disabled=false;$('skipBtn').innerHTML='<kbd class="a">A</kbd> FINISH';toast(error.message)}
}
$('skipBtn').onclick=skipChallenge;
const sameCell=(a,b)=>!!a&&!!b&&a[0]===b[0]&&a[1]===b[1];
const paused=()=>liveState?.status==='paused'&&!!pausedDraft;
function setPauseTool(kind){pauseTool=kind;$('pauseObject').classList.toggle('active',kind==='object');$('pausePed').classList.toggle('active',kind==='ped')}
function syncPauseControls(){
 const status=liveState?.status||'loading',isPaused=status==='paused',pending=pauseBusy||status==='pausing'||status==='resuming';
 $('pauseBtn').innerHTML='<kbd class="b">B</kbd> '+(status==='pausing'?'PAUSING…':status==='resuming'?'RESUMING…':isPaused?'RESUME':'FREEZE <small>Cost: 1</small>');
 $('pauseBtn').disabled=pending||skipping||!['running','paused'].includes(status)||(!isPaused&&quickPlay.energy()<1);
 $('skipBtn').disabled=pending||isPaused||skipping||status!=='running';
 $('pauseTools').hidden=!isPaused;
 $('livePanelTitle').textContent=isPaused?'Tap the maze':' ';
 $('liveScreen').classList.toggle('paused',isPaused);
 $('undoPause').disabled=!isPaused||pauseBusy||pauseUndo.length===0;
 if(isPaused&&pausedDraft){const rule=difficultyRules[liveState.difficulty];$('pauseObjectCount').textContent='Cost: 1';$('pausePedCount').textContent='Cost: 2';$('pausePed').disabled=rule.max_pedestrians===0;}
}
function drawPauseEditor(){if(!paused())return;const s=liveState;drawMap($('truthCanvas'),current(),{northUp:true,objects:pausedDraft.objects,peds:pausedDraft.pedestrians,robot:{position:s.position,heading_yaw:s.heading_yaw||0},trajectory:s.trajectory||[],editor:true,cursorCell:pauseCursor});syncPauseControls()}
function movePauseCursor(dx,dy){if(!paused()||pauseBusy)return;const m=current();pauseCursor=[Math.max(0,Math.min(m.width-1,pauseCursor[0]+dx)),Math.max(0,Math.min(m.height-1,pauseCursor[1]-dy))];drawPauseEditor()}
function clonePauseDraft(d){return {step:d.step,objects:d.objects.map(p=>[...p]),pedestrians:d.pedestrians.map(p=>[...p])}}
function undoPaused(){if(!paused()||pauseBusy||!pauseUndo.length)return;const previous=pauseUndo.pop();pausedDraft=previous.draft;quickPlay.refund(previous.cost);recordReplayEdit("Undo edit");drawPauseEditor()}
$('undoPause').onclick=undoPaused;
async function editPaused(cell,kind=pauseTool,removeOnly=false){
 if(!paused()||pauseBusy)return;
 const m=current(),[x,y]=cell,rule=difficultyRules[liveState.difficulty],items=kind==='object'?pausedDraft.objects:pausedDraft.pedestrians,other=kind==='object'?pausedDraft.pedestrians:pausedDraft.objects,cap=kind==='object'?rule.max_static_objects:rule.max_pedestrians;
 const index=items.findIndex(p=>sameCell(p,cell));
 if(index>=0){pauseUndo.push({draft:clonePauseDraft(pausedDraft),cost:0});items.splice(index,1);recordReplayEdit("Remove "+kind+" at "+x+", "+y);drawPauseEditor();return}
 if(removeOnly)return;
 if(browserGame.nearRobot(cell,liveState.position)){toast(browserGame.robotClearanceWarning);return}
 const cost=kind==='object'?1:2;if(quickPlay.energy()<cost){toast('Not enough energy for this obstacle.');return}
 if(x<0||y<0||x>=m.width||y>=m.height||m.wall_rows[y][x]!=='0'||sameCell(cell,m.start)||sameCell(cell,m.goal)){toast('Choose an open cell away from Start and Goal.');return}
 if(other.some(p=>sameCell(p,cell))){toast('Remove the other hazard first.');return}
 if(items.length>=cap){toast('Placement limit reached. Remove an existing '+(kind==='object'?'object':'pedestrian')+' first.');return}
 const draft=pausedDraft;
 const candidate={step:draft.step,objects:draft.objects.map(p=>[...p]),pedestrians:draft.pedestrians.map(p=>[...p])};
 (kind==='object'?candidate.objects:candidate.pedestrians).push([...cell]);
 pauseBusy=true;syncPauseControls();
 try{
  const verdict=await api('/api/validate-paused',{method:'POST',body:JSON.stringify(candidate)});
  if(!paused()||pausedDraft!==draft)return;
  if(!verdict.valid){toast(verdict.errors.join(' '));return}
  if(!quickPlay.charge(cost))return;
  pauseUndo.push({draft:clonePauseDraft(draft),cost});pausedDraft=candidate;recordReplayEdit("Place "+kind+" at "+x+", "+y);drawPauseEditor();
 }catch(error){toast(error.message)}finally{pauseBusy=false;syncPauseControls()}
}
async function togglePause(){
 if(pauseBusy||skipping||!$('liveScreen').classList.contains('active')||!['running','paused'].includes(liveState?.status))return;
 const wasPaused=paused();if(!wasPaused&&quickPlay.energy()<1){toast('No energy left to freeze time.');return}pauseBusy=true;syncPauseControls();
 try{
  const options={method:'POST'};
  if(wasPaused)options.body=JSON.stringify({step:pausedDraft.step,objects:pausedDraft.objects,pedestrians:pausedDraft.pedestrians});
  await api(wasPaused?'/api/resume':'/api/pause',options);
  if(wasPaused)recordReplayEdit("Resume");
  if(wasPaused&&liveState?.status==='paused')liveState={...liveState,status:'resuming'};else if(!wasPaused){quickPlay.charge(1);recordReplayEdit('Freeze');if(liveState?.status==='running')liveState={...liveState,status:'pausing'}}
 }catch(error){toast(error.message)}finally{pauseBusy=false;syncPauseControls()}
}
$('pauseBtn').onclick=togglePause;$('pauseObject').onclick=()=>setPauseTool('object');$('pausePed').onclick=()=>setPauseTool('ped');
$('truthCanvas').addEventListener('pointermove',e=>{if(e.pointerType==='touch'||!paused()||pauseBusy)return;const [x,y]=pointerCell(e),m=current();if(x>=0&&y>=0&&x<m.width&&y<m.height){pauseCursor=[x,y];drawPauseEditor()}});
function editLivePointer(e){if(!paused()||pauseBusy)return;const [x,y]=pointerCell(e),m=current();if(x<0||y<0||x>=m.width||y>=m.height)return;pauseCursor=[x,y];if(e.button===2){const kind=pausedDraft.objects.some(p=>sameCell(p,pauseCursor))?'object':'ped';editPaused(pauseCursor,kind,true)}else if(e.button===0||e.pointerType==='touch')editPaused(pauseCursor)}
let liveTouch=null;
$('truthCanvas').addEventListener('pointerdown',e=>{if(e.pointerType==='touch'){liveTouch={id:e.pointerId,x:e.clientX,y:e.clientY};return}editLivePointer(e)});
$('truthCanvas').addEventListener('pointerup',e=>{if(e.pointerType==='touch'&&liveTouch?.id===e.pointerId){const p=liveTouch;liveTouch=null;if(Math.hypot(e.clientX-p.x,e.clientY-p.y)<12)editLivePointer(e)}});
$('truthCanvas').addEventListener('pointercancel',()=>{liveTouch=null});
$('truthCanvas').addEventListener('contextmenu',e=>{if(paused())e.preventDefault()});

function drawMemory(canvas,m,s){
 const robot=s.position?{position:s.position,heading_yaw:s.heading_yaw||0}:null;
 drawMap(canvas,m,{northUp:true,objects:s.objects||[],peds:s.people||[],robot,trajectory:s.trajectory||[],memory:s.memory||m.wall_rows.map(r=>r.split('').map(()=>-1)),observedObjects:s.observed_objects||[],observedPeople:s.observed_people||[]});
}
function drawLive(s){
 quickPlay.updateFrame(s);
 if(s.status==='paused'&&(!pausedDraft||pausedDraft.step!==s.step)){pauseUndo=[];pausedDraft={step:s.step,objects:(s.objects||[]).map(p=>[...p]),pedestrians:(s.people||[]).map(p=>[...p])};pauseCursor=[...(s.position||[1,1])];setPauseTool('object')}
 if(s.status==='running'){pausedDraft=null;pauseUndo=[]}
 syncPauseControls();
 $('truthCanvas').hidden=false;const show3d=s.status==='running'&&lastConfig?.render_3d; $('live3dPanel').hidden=!show3d; $('scene3d').hidden=true; if(!show3d)g1View.hide(); else if(s.render_png){g1View.hide();$('scene3d').src='data:image/png;base64,'+s.render_png;$('scene3d').hidden=false}
 $('renderStatus').textContent='';
 $('stepValue').textContent=s.result?.game_score??s.step??0;$('obsValue').textContent=s.observations??0;
 const m=current(),robot=s.position?{position:s.position,heading_yaw:s.heading_yaw||0}:null;
 const common={northUp:true,objects:s.objects||[],peds:s.people||[],robot,trajectory:s.trajectory||[]};
 if(s.status==='paused')drawPauseEditor();else drawMap($('truthCanvas'),m,common);
 if(show3d&&!s.render_png){const ok=g1View.draw($('live3dAnchor'),m,s);if(!ok){g1View.hide();$('live3dPanel').hidden=true;}}
 if(!$('memoryCanvas').closest('.map-card').classList.contains('hidden-live-memory'))drawMemory($('memoryCanvas'),m,s);
 if($('routeHint').checked&&!$('memoryCanvas').closest('.map-card').classList.contains('hidden-live-memory')){const canvas=$('memoryCanvas'),route=quickPlay.estimatedRoute(m,s),ctx=canvas.getContext('2d'),d=dimensions(canvas,m);if(route.length>1){ctx.save();ctx.strokeStyle='#ffd77b';ctx.lineWidth=Math.max(2,d.scale*.13);ctx.setLineDash([d.scale*.25,d.scale*.22]);ctx.beginPath();route.forEach(([x,y],i)=>{const X=d.x+(x+.5)*d.scale,Y=d.y+(m.height-y-.5)*d.scale;i?ctx.lineTo(X,Y):ctx.moveTo(X,Y)});ctx.stroke();ctx.restore()}}
 $('liveStatus').textContent=s.status==='pausing'?'Stopping at the next completed step…':s.status==='resuming'?'Resuming simulation…':'';
 const hits=s.contact_events||[];const last=hits[hits.length-1];
 $('liveContact').hidden=!last;if(last)$('liveContact').textContent='Contact ×' + hits.length + ' · +' + 5 * hits.length * (hits.length + 1) + ' pt'
}
function contactMessage(event){
 const labels={g1_pedestrian_contact_pairs:event.backend==='mujoco-wasm'?'PEDESTRIAN COLLISION':'PEDESTRIAN GRID CONTACT',g1_wall_contact_pairs:'WALL COLLISION',g1_persistent_obstacle_contact_pairs:'OBJECT COLLISION',g1_unwanted_floor_contact_pairs:'UNWANTED FLOOR CONTACT',g1_self_contact_pairs:'SELF COLLISION'};
 return 'STEP '+event.step+' · '+Object.keys(labels).filter(k=>event.contacts[k]>0).map(k=>labels[k]).join(' / ');
}
function showResult(r,finalState){
 skipping=false;
 screen('resultScreen');const w=$('winner'),human=r.winner==='HUMAN WINS';
 w.textContent=r.winner;w.classList.toggle('human',human);
 const caption=$('winnerCaption');
 caption.hidden=false;
 const m=catalog.find(x=>x.id===r.maze_id)||current();drawMemory($('finalMemoryCanvas'),m,finalState);
 quickPlay.score(r,mazeIndex,catalog.length);
 try {
  const points = scoreRun(r);
  caption.classList.remove('contact-alert', 'result-contact-alert');
  caption.textContent = points.steps + ' steps + ' + points.penalty + ' contact (' + points.contacts +
   ') + ' + points.observations + ' observations';
  $('scoreHeadline').textContent = points.total + ' pt';
  if (partySession) {
   void submitPartyResult(r, points.total);
  } else {
   soloResult = {
    config: { maze_id: r.maze_id, strategy: r.strategy, difficulty: r.difficulty,
     mazeLabel: 'Maze ' + (catalog.indexOf(m) + 1), robotLabel: quickPlay.names[r.strategy] },
    points: points.total
   };
   $('saveLocalScore').disabled = false;
   $('soloRanking').disabled = false;
  }
 } catch (error) {
  soloResult = null;
  $('saveLocalScore').disabled = $('soloRanking').disabled = true;
  caption.hidden = true;
  $('scoreHeadline').textContent = error.message;
 }
 showResultReaction(r.strategy,human,true);
}
async function backToEditor(keep){if(starting||quickPlay.baselineBusy())return;quickPlay.invalidate();starting=true;try{await api('/api/reset',{method:'POST'});if(ws){ws.onclose=null;ws.close()}screen('setupScreen');if(keep){renderEditor();await validate()}else clearEdits();refreshQuick(true)}catch(e){toast(e.message)}finally{starting=false}}
$('newBtn').onclick=()=>backToEditor(true);
let fullscreenPending=false;
function fullscreenElement(){return document.fullscreenElement||document.webkitFullscreenElement||null}
function syncFullscreen(){
 const active=!!fullscreenElement(),b=$('fullscreenBtn');
 b.setAttribute('aria-pressed',String(active));
 b.setAttribute('aria-label',active?'Exit fullscreen':'Enter fullscreen');
 b.title=(active?'Exit fullscreen':'Fullscreen')+' (Xbox View button)';
}
async function toggleFullscreen(){
 if(fullscreenPending)return;
 fullscreenPending=true;
 try{
  if(fullscreenElement()){
   const exit=document.exitFullscreen||document.webkitExitFullscreen;
   if(!exit)throw Error('Fullscreen exit unavailable');
   await exit.call(document);
  }else{
   const root=document.documentElement,enter=root.requestFullscreen||root.webkitRequestFullscreen;
   if(!enter)throw Error('Fullscreen unavailable');
   await enter.call(root);
  }
 }catch(error){toast('Fullscreen was blocked. Click the fullscreen icon in the top right.')}
 finally{fullscreenPending=false;syncFullscreen()}
}
$('fullscreenBtn').addEventListener('click',toggleFullscreen);
document.addEventListener('fullscreenchange',syncFullscreen);
document.addEventListener('webkitfullscreenchange',syncFullscreen);
syncFullscreen();
function pressed(pad,i){return !!pad.buttons[i]?.pressed||(pad.buttons[i]?.value||0)>.55}
const repeats={};let lastMove=0,heroStickDir=0,padReady=false;
function stickDirection(x,prev){return Math.abs(x)<.24?0:Math.abs(x)>.38?Math.sign(x):prev}
let difficultyStick={dir:0,next:0,armed:false};
function difficultyStickStep(state,x,y,now){
 const axis=Math.abs(y)>=Math.abs(x)?y:x;
 if(Math.max(Math.abs(x),Math.abs(y))<.24)return {state:{dir:0,next:0,armed:true},delta:0};
 if(!state.armed||Math.abs(axis)<.38)return {state,delta:0};
 const dir=Math.sign(axis);
 if(dir!==state.dir)return {state:{dir,next:now+350,armed:true},delta:dir};
 if(now>=state.next)return {state:{dir,next:now+180,armed:true},delta:dir};
 return {state,delta:0};
}
function resetDifficultyStick(){difficultyStick={dir:0,next:0,armed:false}}
function gamepadLoop(){const gp=[...(navigator.getGamepads?.()||[])].find(Boolean);const padStatus=$('padStatus');padStatus.classList.toggle('connected',!!gp);padStatus.setAttribute('aria-label',gp?'Controller connected':'Controller disconnected');const now=performance.now(),cur=new Set();
if(gp){for(let i=0;i<gp.buttons.length;i++)if(pressed(gp,i))cur.add(i);if(!padReady){gamepadPrev=cur;padReady=true}const edge=i=>cur.has(i)&&!gamepadPrev.has(i);
if(edge(8))toggleFullscreen();
const repeat=(i,fn)=>{if(!cur.has(i)){delete repeats[i];return}if(edge(i)||now>=(repeats[i]??0)){fn();repeats[i]=now+(edge(i)?350:140)}};
if(!$('tutorialModal').hidden){if(edge(0))$('tutorialNext').click();else if(edge(1))$('tutorialClose').click()}
else if(!$('localScoreModal').hidden){if(edge(1))$('localScoreClose').click()}
else if(settingsOpen){const s=difficultyStickStep(difficultyStick,gp.axes[0]||0,gp.axes[1]||0,now);difficultyStick=s.state;if(edge(0))applyDifficulty();else if(edge(1)||edge(9))closeSettings();else if(edge(12)||edge(14))moveDifficulty(-1);else if(edge(13)||edge(15))moveDifficulty(1);else if(s.delta&&!cur.has(12)&&!cur.has(13)&&!cur.has(14)&&!cur.has(15))moveDifficulty(s.delta)}
else if($('setupScreen').classList.contains('active')&&$('tutorialModal').hidden&&$('localScoreModal').hidden){if(edge(9)){openSettings()}else {let dx=Math.abs(gp.axes[0]||0)>.24?Math.sign(gp.axes[0]):0,dy=Math.abs(gp.axes[1]||0)>.24?Math.sign(gp.axes[1]):0;if((dx||dy)&&now-lastMove>125){moveCursor(dx,dy);lastMove=now}repeat(14,()=>cycleMaze(-1));repeat(15,()=>cycleMaze(1));if(edge(12))cycleMaze(-1);if(edge(13))cycleMaze(1);const dir=stickDirection(gp.axes[2]||0,heroStickDir);if(dir&&dir!==heroStickDir)cycleStrategy(dir);heroStickDir=dir;if(edge(6))changeDifficulty(-1);else if(edge(7))changeDifficulty(1);if(edge(2))place([...cursor],false,'object');else if(edge(3))place([...cursor],false,'ped');else if(edge(1))$('experimentReviewBtn').click();else if(edge(0))$('startBtn').click()}}
else if($('liveScreen').classList.contains('active')){if(edge(1))togglePause();else if(paused()&&!pauseBusy){const dx=Math.abs(gp.axes[0]||0)>.24?Math.sign(gp.axes[0]):(cur.has(15)?1:cur.has(14)?-1:0),dy=Math.abs(gp.axes[1]||0)>.24?Math.sign(gp.axes[1]):(cur.has(13)?1:cur.has(12)?-1:0);if((dx||dy)&&now-lastMove>125){movePauseCursor(dx,dy);lastMove=now}if(edge(2)){setPauseTool('object');editPaused([...pauseCursor],'object')}else if(edge(3)){setPauseTool('ped');editPaused([...pauseCursor],'ped')}}else if(edge(0))skipChallenge()}
else if($('resultScreen').classList.contains('active')){if(edge(0))$('newBtn').click();else if(edge(1))openReview()}
else if($('reviewScreen').classList.contains('active')){if(edge(1))closeReview();else if(edge(6)){resetReviewHold();renderReview(0)}else if(edge(7)){resetReviewHold();renderReview(reviewSteps.length-1)}else updateReviewSeek(gp,cur,now)}
}else{padReady=false;for(const k of Object.keys(repeats))delete repeats[k];resetReviewHold();resetDifficultyStick()}if(!$('reviewScreen').classList.contains('active'))resetReviewHold();if(!gp||settingsOpen||!$('setupScreen').classList.contains('active')){heroStickDir=0;delete repeats[14];delete repeats[15]}gamepadPrev=cur;requestAnimationFrame(gamepadLoop)}
window.addEventListener('keydown',e=>{if(document.body.classList.contains('booting')||!$('tutorialModal').hidden||!$('localScoreModal').hidden||e.target?.matches?.('input,select,textarea'))return;const k=e.key.toLowerCase();if($('liveScreen').classList.contains('active')){if(['b','x','y','arrowleft','arrowright','arrowup','arrowdown','enter','a'].includes(k))e.preventDefault();if(k==='b'&&!e.repeat)togglePause();else if(paused()&&!pauseBusy){if(k==='arrowleft')movePauseCursor(-1,0);else if(k==='arrowright')movePauseCursor(1,0);else if(k==='arrowup')movePauseCursor(0,-1);else if(k==='arrowdown')movePauseCursor(0,1);else if(k==='x'&&!e.repeat){setPauseTool('object');editPaused([...pauseCursor],'object')}else if(k==='y'&&!e.repeat){setPauseTool('ped');editPaused([...pauseCursor],'ped')}}else if((k==='enter'||k==='a')&&!e.repeat)skipChallenge();return}if($('resultScreen').classList.contains('active')){if(k==='b'){e.preventDefault();if(!e.repeat)openReview()}else if(k==='enter'||k==='a'){e.preventDefault();if(!e.repeat)$('newBtn').click()}return}if($('reviewScreen').classList.contains('active')){if(k==='arrowleft'||k==='arrowright'){e.preventDefault();moveReview(k==='arrowleft'?-1:1)}else if(k==='escape'||k==='b'){e.preventDefault();if(!e.repeat)closeReview()}return}if(!$('setupScreen').classList.contains('active'))return;if(settingsOpen){if(['arrowup','arrowleft','arrowdown','arrowright','enter','escape','b','m'].includes(k)){e.preventDefault();if(k==='arrowup'||k==='arrowleft')moveDifficulty(-1);else if(k==='arrowdown'||k==='arrowright')moveDifficulty(1);else if(k==='enter')applyDifficulty();else closeSettings()}return}if(k==='m'||k==='escape'){e.preventDefault();openSettings();return}if(k==='arrowleft')moveCursor(-1,0);else if(k==='arrowright')moveCursor(1,0);else if(k==='arrowup')moveCursor(0,-1);else if(k==='arrowdown')moveCursor(0,1);else if(k==='[')cycleMaze(-1);else if(k===']')cycleMaze(1);else if(k==='x')place([...cursor],false,'object');else if(k==='y')place([...cursor],false,'ped');else if(k==='b'){e.preventDefault();if(!e.repeat)$('experimentReviewBtn').click()}else if(k==='backspace')place(cursor,true);else if(k==='enter')$('startBtn').click();else if(k===' '){e.preventDefault();startChallenge().catch(e=>toast(e.message))}else if('123'.includes(k)){document.querySelector(`[data-strategy="${['','periodic','age','uncertainty'][+k]}"]`)?.click()}});
$('experimentReviewBtn').onclick=()=>{if(!settingsOpen&&!starting&&!editing)location.href='./h2-review.html'};


let motionToken=0;
const HERO_NAMES=['periodic','age','uncertainty'];
const heroCards=Array.from(document.querySelectorAll('.hero-card'));
const strategyCards=HERO_NAMES.map(name=>document.querySelector('.strategy[data-strategy="'+name+'"]'));
let heroAngle=0,heroTarget=0,heroSpin=0;
function updateStrategyTicker(){
 const button=strategyCards[HERO_NAMES.indexOf(strategy)];
 const name=button.querySelector('b').textContent;
 const description=button.querySelector('small').textContent;
 const text=document.createElement('span');
 text.textContent=name+': '+description;
 $('strategyTicker').replaceChildren(text);
}
updateStrategyTicker();
function positionHeroRing(angle){
 heroAngle=angle;
 heroCards.forEach((card,i)=>{
  const theta=(i-angle)*2*Math.PI/3;
  const depth=(Math.cos(theta)+1)/2;
  const left=(50+37*Math.sin(theta))+'%';
  const layer=String(1+Math.round(depth*100));
  const label=strategyCards[i];
  for(const element of [card,label]){
   element.style.setProperty('--orbit-left',left);
   element.style.setProperty('--orbit-layer',layer);
  }
  card.style.setProperty('--orbit-top',(48+5*depth)+'%');
  card.style.setProperty('--orbit-scale',.68+.32*depth);
  card.style.setProperty('--orbit-opacity',.55+.45*depth);
  label.setAttribute('aria-pressed',String(card.dataset.character===strategy));
 });
}
function stopHeroMotion(){
 ++motionToken;
 const canvas=$('heroMotion');
 canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height);
 canvas.hidden=true;
 heroCards.forEach(card=>card.classList.remove('motion-playing'));
}
function selectHero(name,direction=0){
 if (partySession?.config.strategy && name !== strategy) return;
 if(!HERO_NAMES.includes(name)||!$('setupScreen').classList.contains('active')||settingsOpen)return;
 if(name===strategy&&!direction){playHeroMotion(name);return}
 stopHeroMotion();
 const previous=HERO_NAMES.indexOf(strategy),next=HERO_NAMES.indexOf(name);
 const delta=direction||((next-previous+3)%3===1?1:-1);
 strategy=name;updateStrategyTicker();refreshQuick();heroTarget+=delta;$('hero').dataset.pose=name;$('portraitStatus').hidden=true;
 document.querySelectorAll('.strategy').forEach(b=>b.classList.toggle('active',b.dataset.strategy===name));
 const token=++heroSpin,from=heroAngle,to=heroTarget,start=performance.now();
 const reduceMotion=matchMedia('(prefers-reduced-motion: reduce)').matches;
 function turn(now){
  if(token!==heroSpin)return;
  const t=reduceMotion?1:Math.min(1,(now-start)/480),ease=t*t*(3-2*t);
  positionHeroRing(from+(to-from)*ease);
  if(t<1)requestAnimationFrame(turn);
  else {heroTarget=HERO_NAMES.indexOf(strategy);positionHeroRing(heroTarget);if($('setupScreen').classList.contains('active'))playHeroMotion(strategy)}
 }
 requestAnimationFrame(turn);
}
async function playHeroMotion(name){
 stopHeroMotion();
 const token=motionToken;
 if(!await portraitView.load()||token!==motionToken||strategy!==name||!$('setupScreen').classList.contains('active'))return;
 const card=heroCards[HERO_NAMES.indexOf(name)],canvas=$('heroMotion');
 card.appendChild(canvas);card.classList.add('motion-playing');canvas.hidden=false;
 let next=0,index=0;
 function tick(now){
  if(token!==motionToken)return;
  if(!$('setupScreen').classList.contains('active')||strategy!==name||index>=60){stopHeroMotion();return}
  if(now>=next){if(!portraitView.draw(name,index++,canvas)){stopHeroMotion();return}next=now+50}
  requestAnimationFrame(tick);
 }
 requestAnimationFrame(tick);
}
$('heroPrev').onclick=()=>cycleStrategy(-1);
$('heroNext').onclick=()=>cycleStrategy(1);
heroCards.forEach(card=>{
 const img=card.querySelector('img');
 img.addEventListener('error',()=>{if(card.dataset.character===strategy)$('portraitStatus').hidden=false});
 img.addEventListener('load',()=>{if(card.dataset.character===strategy)$('portraitStatus').hidden=true});
 card.onclick=()=>selectHero(card.dataset.character);
});
positionHeroRing(0);
$('bootRetry').onclick=()=>location.reload();
async function initializeGame(){
 try{
  ({ partyScore: scoreRun } = await soloScoreModule);
  const [d,ok]=await Promise.all([api('/api/catalog'),portraitView.load()]);
  if(!ok)throw Error('G1 characters could not be loaded');
  await Promise.all(heroCards.map(async card=>{
   const still=portraitView.still(card.dataset.character);
   if(!still)throw Error('Missing G1 portrait');
   const img=card.querySelector('img');img.src=still;await img.decode();
  }));
  catalog=d.mazes;difficultyRules=d.difficulties;syncDifficulty();renderEditor();await validate();
  if (partyCode !== null) {
   await initializeParty();
  } else {
   const friend=quickPlay.readFriend(catalog);if(friend)await applyQuickChallenge(friend);
  }
  $('portraitStatus').hidden=true;
  document.body.classList.remove('booting');$('bootLoading').hidden=true;
  refreshQuick();
  gamepadLoop();playHeroMotion(strategy);quickPlay.initialize();
  $('saveLocalScore').onclick = () => showSoloRanking(true);
  $('soloRanking').onclick = () => showSoloRanking(false);
  $('mazeRanking').onclick = () => showSoloRanking(false, { config: currentRankConfig() });
  const reviewQuery = new URLSearchParams(location.search);
  if (reviewQuery.has('replay')) void openOwnerReplay(reviewQuery.get('replay'), reviewQuery.get('token'));
 }catch(error){
  console.error('Game initialization failed',error);
  $('bootLoadingText').textContent='LOADING FAILED · PLEASE RETRY';
  $('bootLoadingText').title=String(error);
  $('bootRetry').hidden=false;$('bootLoading').classList.add('failed');
 }
}
// Shared header: each letter follows a short staggered wave as the phrase swaps.
let titleIndex = 0;
const titleMotion = matchMedia('(prefers-reduced-motion: reduce)');
function setTitle() {
 const text = titleIndex ? 'Stop the robot in ' + (rules()?.step_limit ?? 80) + ' steps!' : 'BEAT THE HUMANOID';
 const letters = $('titleLetters');
 $('gameTitle').classList.toggle('challenge-title', titleIndex === 1);
 let index = 0;
 letters.replaceChildren(...text.split(' ').flatMap((word, wordIndex) => {
  const group = document.createElement('span');
  group.className = 'title-word';
  group.append(...Array.from(word, ch => {
   const letter = document.createElement('span');
   letter.className = 'title-letter';
   letter.textContent = ch;
   letter.style.setProperty('--letter', index++);
   return letter;
  }));
  return wordIndex ? [' ', group] : [group];
 }));
}
setTitle();
setInterval(() => {
 const letters = $('titleLetters');
 if (titleMotion.matches) {
  titleIndex = 1 - titleIndex;
  setTitle();
  return;
 }
 letters.className = 'wave-out';
 setTimeout(() => {
  titleIndex = 1 - titleIndex;
  setTitle();
  letters.className = 'wave-in';
 }, 480);
}, 3000);
// Prepare clips sequentially. The stills and animations are cached locally.


function syncDifficulty(){
 const rule=rules();if(!rule)return;
 document.body.dataset.difficulty=difficulty;
 $('objectCount').dataset.max=rule.max_static_objects;$('pedCount').dataset.max=rule.max_pedestrians;
 $('objectTool').disabled=rule.max_static_objects===0;$('pedTool').disabled=rule.max_pedestrians===0;
 $('setupDifficulty').textContent=difficulty.toUpperCase();
 if($(tool==='ped'?'pedTool':'objectTool').disabled)setTool(rule.max_static_objects?'object':'ped');else setTool(tool);
 $('gameTitle').setAttribute('aria-label','Beat the Humanoid');
 setTitle();
}
function renderDifficultyOptions(){
 const available = partySession?.config.difficulty ? [difficulty] : LEVELS;
 $('difficultyOptions').replaceChildren(...available.map(name=>{
  const rule=difficultyRules[name],b=document.createElement('button');b.type='button';b.className='difficulty-option'+(name===pendingDifficulty?' selected':'');
  b.dataset.level=name;b.setAttribute('aria-pressed',String(name===pendingDifficulty));
  const title=document.createElement('b'),desc=document.createElement('small');title.textContent=name.toUpperCase();desc.textContent=rule.step_limit+' steps · '+rule.max_observations+' scans · '+rule.max_static_objects+' objects · '+rule.max_pedestrians+' pedestrians';
  b.append(title,desc);b.onclick=()=>{pendingDifficulty=name;renderDifficultyOptions()};return b;
 }));
}
function openSettings(){if(settingsOpen||editing||starting||!rules()||!$('tutorialModal').hidden||!$('localScoreModal').hidden||!$('setupScreen').classList.contains('active'))return;pendingDifficulty=difficulty;resetDifficultyStick();settingsOpen=true;renderDifficultyOptions();$('settingsModal').hidden=false}
function closeSettings(){resetDifficultyStick();settingsOpen=false;$('settingsModal').hidden=true}
function moveDifficulty(delta){if(partySession?.config.difficulty)return;pendingDifficulty=LEVELS[(LEVELS.indexOf(pendingDifficulty)+delta+LEVELS.length)%LEVELS.length];renderDifficultyOptions()}
function changeDifficulty(delta){if(editing||starting||settingsOpen)return;setDifficulty(LEVELS[(LEVELS.indexOf(difficulty)+delta+LEVELS.length)%LEVELS.length]);}
async function applyQuickChallenge(c){if(partySession||starting||editing||settingsOpen||!catalog.length)return;const i=catalog.findIndex(m=>m.id===c.maze_id);if(i<0)return;setMaze(i,true);setDifficulty(c.difficulty);selectHero(c.strategy);specialChallenge=c;refreshQuick();await validate()}
$('localBoardBtn').onclick=()=>{if(catalog.length)quickPlay.openBoard(quickConfig())};
$('dailyBtn').onclick=()=>applyQuickChallenge(quickPlay.daily(catalog)).then(()=>toast('Daily challenge selected · UTC date')).catch(e=>toast(e.message));
$('nextStage').onclick=async()=>{await backToEditor(false);if($('setupScreen').classList.contains('active'))cycleMaze(1)};
function setDifficulty(next){
 if (partySession?.config.difficulty) return;
 if(next!==difficulty){
  difficulty=next;revision++;
  const before=objects.length+pedestrians.length,rule=rules();
  objects=objects.slice(0,rule.max_static_objects);pedestrians=pedestrians.slice(0,rule.max_pedestrians);
  syncDifficulty();renderEditor();refreshQuick();$('startBtn').disabled=true;
  validate().catch(error=>toast(error.message));
  if(objects.length+pedestrians.length<before)toast('Extra obstacles removed for '+difficulty.toUpperCase()+'.');
 }
}
function applyDifficulty(){if(!settingsOpen)return;setDifficulty(pendingDifficulty);closeSettings();}
$('settingsBtn').onclick=openSettings;$('settingsApply').onclick=applyDifficulty;$('settingsCancel').onclick=closeSettings;
let resultEffectToken=0;
function stopResultEffects(){
 ++resultEffectToken;
 const motion=$('resultMotion'),confetti=$('confetti');
 motion.hidden=true;motion.getContext('2d').clearRect(0,0,motion.width,motion.height);
 confetti.hidden=true;confetti.getContext('2d').clearRect(0,0,confetti.width,confetti.height);
 $('resultPortrait').hidden=true;
}
const DEFEAT_DROP_FRAMES=30,DEFEAT_LOOP_FRAMES=24,RESULT_FPS=20;
function resultFrame(elapsed,human){
 const index=Math.max(0,Math.floor(elapsed*RESULT_FPS/1000));
 return human?(index<DEFEAT_DROP_FRAMES?index:DEFEAT_DROP_FRAMES+(index-DEFEAT_DROP_FRAMES)%DEFEAT_LOOP_FRAMES):Math.min(59,index);
}
async function showResultReaction(name,human,celebrate=true){
 const token=++resultEffectToken,img=$('resultPortrait'),canvas=$('resultMotion');
 canvas.hidden=true;img.hidden=true;img.removeAttribute('src');
 $('resultHero').classList.toggle('defeated',human);
 if(human&&celebrate)burstConfetti(token);
 if(!await portraitView.load()||token!==resultEffectToken||!$('resultScreen').classList.contains('active'))return;
 const still=portraitView.still(name);
 const loss=human?await portraitView.defeat():null;
 if(token!==resultEffectToken||!$('resultScreen').classList.contains('active')||human&&!loss)return;
 if(!portraitView.draw(name,0,canvas,loss))return;
 canvas.hidden=false;
 let next=0,frame=1;
 function tick(now){
  if(token!==resultEffectToken||!$('resultScreen').classList.contains('active'))return;
  if(!human&&frame>=60){if(still){img.src=still;img.decode().then(()=>{if(token===resultEffectToken&&$('resultScreen').classList.contains('active')){canvas.hidden=true;img.hidden=false}}).catch(error=>console.warn('Winner still unavailable',error))}return}
  if(now>=next){
   const index=human&&frame>=54?30+(frame-30)%24:frame;
   if(!portraitView.draw(name,index,canvas,loss)){canvas.hidden=true;img.hidden=true;return}
   frame++;next=now+50;
  }
  requestAnimationFrame(tick);
 }
 requestAnimationFrame(tick);
}
function burstConfetti(token){
 const canvas=$('confetti'),ctx=canvas.getContext('2d'),width=canvas.width=innerWidth,height=canvas.height=innerHeight;
 const colors=['#ffd15d','#76e8ff','#ac80ff','#66f2ae','#ff7189','#fff'];
 const particles=Array.from({length:150},(_,i)=>{
  const sign=i%2?1:-1;
  return {x:sign>0?width*.09:width*.91,y:height*.68,vx:sign*(2+Math.random()*10),vy:-7-Math.random()*12,a:Math.random()*6.28,spin:(Math.random()-.5)*.3,w:4+Math.random()*6,c:colors[i%colors.length]};
 });
 canvas.hidden=false;const start=performance.now();let previous=start;
 function tick(now){
  if(token!==resultEffectToken)return;
  const elapsed=now-start,dt=Math.min(2,(now-previous)/16.67);previous=now;
  ctx.clearRect(0,0,width,height);ctx.globalAlpha=Math.min(1,Math.max(0,(3200-elapsed)/700));
  for(const p of particles){p.x+=p.vx*dt;p.y+=p.vy*dt;p.vy+=.20*dt;p.a+=p.spin*dt;ctx.save();ctx.translate(p.x,p.y);ctx.rotate(p.a);ctx.fillStyle=p.c;ctx.fillRect(-p.w/2,-p.w/3,p.w,p.w*.65);ctx.restore()}
  ctx.globalAlpha=1;if(elapsed<3200)requestAnimationFrame(tick);else{ctx.clearRect(0,0,width,height);canvas.hidden=true}
 }
 requestAnimationFrame(tick);
}

async function openReview(){
 if(reviewOpening||starting||(!ownerReplay&&!$('resultScreen').classList.contains('active')))return;
 reviewOpening=true;
 try{
  const info=ownerReplay ? {steps:ownerReplay.frames.map(frame=>frame.step),result:ownerReplay.result} : await api('/api/review');
  if((!ownerReplay&&!$('resultScreen').classList.contains('active'))||starting)return;
  reviewSteps=info.steps;
  if(!reviewSteps.length){toast('No review frames recorded.');return}
  const r=info.result;
  $('reviewMaze').textContent='MAZE '+(catalog.findIndex(m=>m.id===r.maze_id)+1);
  $('reviewStrategy').textContent=quickPlay.names[r.strategy]||r.strategy.toUpperCase();$('reviewDifficulty').textContent=r.difficulty.toUpperCase();
  $('reviewLimit').textContent='/ '+(r.collision_ended?r.elapsed_steps:r.success?Math.min(r.elapsed_steps,r.step_limit):r.step_limit);$('reviewObsLimit').textContent='/ '+(r.max_observations??rules().max_observations);
  $('reviewSlider').max=String(reviewSteps.length-1);
  resetReviewHold();screen('reviewScreen');await renderReview(0);
 }catch(error){toast(error.message)}finally{reviewOpening=false}
}
async function renderReview(index){
 if(!reviewSteps.length)return;
 reviewCursor=Math.max(0,Math.min(reviewSteps.length-1,index));
 $('reviewSlider').value=String(reviewCursor);
 $('reviewFirst').disabled=$('reviewPrev').disabled=reviewCursor===0;$('reviewLast').disabled=$('reviewNext').disabled=reviewCursor===reviewSteps.length-1;
 const request=++reviewRequest,step=reviewSteps[reviewCursor];
 try{
  const s=ownerReplay ? ownerReplay.frames[reviewCursor] : await api('/api/review/'+step);
  if(request!==reviewRequest||!$('reviewScreen').classList.contains('active'))return;
  const m=catalog.find(x=>x.id===s.maze_id)||current();
  const robot=s.position?{position:s.position,heading_yaw:s.heading_yaw||0}:null;
  drawMap($('reviewTruth'),m,{northUp:true,objects:s.objects||[],peds:s.people||[],robot,trajectory:s.trajectory||[]});
  if(s.render_png){$('review3d').src='data:image/png;base64,'+s.render_png;$('review3d').hidden=false;$('reviewTruth').hidden=true}
  else{$('review3d').hidden=true;$('reviewTruth').hidden=false}
  if(!ownerReplay&&lastConfig?.render_3d&&!g1View.draw($('reviewTruth'),m,s)){g1View.hide();$('reviewTruth').hidden=false;}
  drawMemory($('reviewMemory'),m,s);
  $('reviewStep').textContent=s.step;$('reviewScans').textContent=s.observations;
  const edits = ownerReplay?.edits ?? replayEdits;
  const past = edits.filter(edit => edit.step <= step);
  $('reviewEnergy').textContent = past.length ? past.at(-1).energy + ' / ' + edits[0].energy : '—';
  $('reviewEdits').replaceChildren(...past.filter(edit => edit.step === step).map(edit => {
   const item = document.createElement('li');
   const cells = values => values.map(cell => '(' + cell.join(', ') + ')').join(' ') || 'none';
   item.textContent = edit.action + ' · Energy ' + edit.energy + ' · Boxes ' + cells(edit.objects) + ' · People ' + cells(edit.people);
   return item;
  }));

  const hit=s.contacts&&Object.values(s.contacts).some(v=>v>0);$('reviewContact').hidden=!hit;if(hit)$('reviewContact').textContent=contactMessage({step:s.step,contacts:s.contacts,backend:s.backend});
 }catch(error){if(request===reviewRequest)toast(error.message)}
}
function reviewSeek(state,dir,now){
 if(!dir)return {state:{dir:0,since:0,next:0},delta:0};
 if(dir!==state.dir)return {state:{dir,since:now,next:now+330},delta:dir};
 if(now<state.next)return {state,delta:0};
 const held=now-state.since;
 const stride=held>=1800?5:held>=900?2:1;
 const interval=held>=1800?80:held>=900?105:145;
 return {state:{dir,since:state.since,next:now+interval},delta:dir*stride};
}
function resetReviewHold(){reviewHold={dir:0,since:0,next:0}}
function updateReviewSeek(gp,buttons,now){
 const x=gp.axes[0]||0;
 const deadzone=reviewHold.dir?.24:.34;
 const dir=buttons.has(14)&&buttons.has(15)?0:
           buttons.has(14)?-1:buttons.has(15)?1:Math.abs(x)>deadzone?Math.sign(x):0;
 const next=reviewSeek(reviewHold,dir,now);reviewHold=next.state;
 if(next.delta)moveReview(next.delta);
}
function moveReview(delta){
 const next=Math.max(0,Math.min(reviewSteps.length-1,reviewCursor+delta));
 if(next!==reviewCursor)renderReview(next);
}
function closeReview(){
 resetReviewHold();++reviewRequest;
 if(!$('reviewScreen').classList.contains('active'))return;
 if(ownerReplay){ownerReplay=null;screen('setupScreen');return;}
 screen('resultScreen');
 if(lastResult)showResultReaction(lastResult.strategy,lastResult.winner==='HUMAN WINS',false);
}
$('reviewBtn').onclick=openReview;$('reviewBack').onclick=closeReview;
$('reviewPrev').onclick=()=>moveReview(-1);$('reviewNext').onclick=()=>moveReview(1);
$('reviewFirst').onclick=()=>{resetReviewHold();renderReview(0)};$('reviewLast').onclick=()=>{resetReviewHold();renderReview(reviewSteps.length-1)};
$('reviewSlider').oninput=()=>renderReview(Number($('reviewSlider').value));

initializeGame();
