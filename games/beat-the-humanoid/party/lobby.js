const $ = id => document.getElementById(id);
const status = message => { $('status').textContent = message; };
const query = new URLSearchParams(location.search);
const joinCode = query.get('join');
const hostCode = query.get('host');
const stayInLobby = query.get('view') === 'lobby';
let firebase;
let busy = false;

async function act(action) {
  if (busy) return;
  busy = true;
  try {
    await action();
  } catch (error) {
    status(error.message);
  } finally {
    busy = false;
  }
}

function showScores(players) {
  $('count').textContent = players.length + (players.length === 1 ? ' player' : ' players');
  let place = 0;
  $('scores').replaceChildren(...players.map((player, index) => {
    const points = player.score ?? 0;
    if (index === 0 || points !== (players[index - 1].score ?? 0)) place = index + 1;

    const item = document.createElement('li');
    const rank = document.createElement('span');
    rank.className = 'rank-place';
    rank.setAttribute('aria-label', 'Rank ' + place);
    rank.textContent = place;
    const name = document.createElement('span');
    name.className = 'rank-name';
    name.textContent = player.name;
    const score = document.createElement('span');
    score.className = 'rank-score';
    score.textContent = points + ' pt';
    item.append(rank, name, score);
    return item;
  }));
}

function showPlayers(players) {
  const count = players.length;
  waveText($('joinedCount'), count ? count + (count === 1 ? ' player has joined' : ' players have joined') : 'Waiting for players');
  $('players').replaceChildren(...players.map(player => {
    const badge = document.createElement('li');
    badge.textContent = player.name;
    return badge;
  }));
}

function showWinners(players) {
  const best = players[0]?.score ?? 0;
  const names = players.filter(player => (player.score ?? 0) === best).map(player => player.name);
  waveText($('congratulations'), names.length ? names.join(', ') + ', congratulations!' : 'Challenge complete!');
}

function waveText(headline, message) {
  if (headline.getAttribute('aria-label') === message) return;
  headline.setAttribute('aria-label', message);
  let index = 0;
  headline.replaceChildren(...message.split(' ').flatMap((word, wordIndex) => {
    const group = document.createElement('span');
    group.className = 'wave-word';
    group.setAttribute('aria-hidden', 'true');
    group.append(...Array.from(word, ch => {
      const letter = document.createElement('span');
      letter.textContent = ch;
      letter.style.setProperty('--wave-delay', (index++ % 24) * 45 + 'ms');
      return letter;
    }));
    return wordIndex ? [' ', group] : [group];
  }));
}

async function showDefeatedRobot(strategy) {
  const robot = ['periodic', 'age', 'uncertainty'].includes(strategy) ? strategy : 'periodic';
  const sheet = new Image();
  sheet.src = '../portraits/native/' + robot + '-defeat-motion-v14.png';
  try {
    await sheet.decode();
    const canvas = $('defeatedRobot');
    const frame = 36;
    const { width, height } = canvas;
    canvas.getContext('2d').drawImage(sheet, (frame % 6) * width, Math.floor(frame / 6) * height,
      width, height, 0, 0, width, height);
    canvas.hidden = false;
  } catch (error) {
    console.warn('Defeat portrait unavailable', error);
  }
}

function launchConfetti() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const container = $('partyConfetti');
  const colors = ['#ffca63', '#73e6fd', '#a78bfa', '#6ee7b7', '#ff7189', '#fff'];
  container.replaceChildren(...Array.from({ length: 84 }, (_, index) => {
    const piece = document.createElement('i');
    const left = index % 2 === 0;
    const direction = left ? 1 : -1;
    piece.style.setProperty('--origin', left ? '6vw' : '94vw');
    piece.style.setProperty('--launch', direction * (10 + Math.random() * 35) + 'vw');
    piece.style.setProperty('--land', direction * (25 + Math.random() * 60) + 'vw');
    piece.style.setProperty('--height', -(25 + Math.random() * 55) + 'vh');
    piece.style.setProperty('--spin', direction * (280 + Math.random() * 520) + 'deg');
    piece.style.setProperty('--delay', Math.random() * 300 + 'ms');
    piece.style.backgroundColor = colors[index % colors.length];
    return piece;
  }));
  setTimeout(() => container.replaceChildren(), 3400);
}

async function openHostRoom(code, user) {
  const { get, watch, roomRef, runTransaction } = firebase;
  const metaRef = roomRef(code, 'meta');
  const meta = (await get(metaRef)).val();
  if (!meta || meta.owner !== user.uid) throw Error('This lobby belongs to another host or is unavailable.');
  const invite = new URL(location.pathname, location.origin);
  invite.searchParams.set('join', code);
  $('create').hidden = true;
  $('invite').onclick = () => window.open(invite.href, '_blank', 'noopener,noreferrer');
  $('copy').onclick = () => act(async () => {
    await navigator.clipboard.writeText(invite.href);
    $('copy').textContent = 'Copied';
  });
  $('resetLobby').onclick = $('resetFinal').onclick = () => location.assign(location.pathname);

  let phase = meta.phase;
  let celebrated = false;
  let players = null;
  const timerKey = 'humanoid-party-start:' + code;
  let startedAt = 0;
  let timer = null;
  function updateTimer() {
    const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
    const clock = [Math.floor(seconds / 60), seconds % 60].map(value => String(value).padStart(2, '0')).join(':');
    $('elapsed').textContent = clock;
    $('elapsed').dateTime = 'PT' + seconds + 'S';
  }
  function syncTimer() {
    if (phase === 'playing' && timer === null) {
      try {
        startedAt = Number(localStorage.getItem(timerKey)) || Date.now();
        localStorage.setItem(timerKey, String(startedAt));
      } catch {
        startedAt = Date.now();
      }
      updateTimer();
      timer = setInterval(updateTimer, 1000);
    } else if (phase !== 'playing' && timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }
  waveText($('rankingTitle'), 'Live Ranking');
  function render() {
    document.body.dataset.hostPhase = phase;
    $('waiting').hidden = phase !== 'lobby';
    $('ranking').hidden = phase !== 'playing';
    $('celebration').hidden = phase !== 'ended';
    syncTimer();
    if (players === null) return;
    if (phase === 'lobby') showPlayers(players);
    if (phase === 'playing') showScores(players);
    if (phase !== 'ended') return;
    showWinners(players);
    if (!celebrated && players.length) {
      launchConfetti();
      void showDefeatedRobot(meta.strategy);
    }
    celebrated = true;
  }

  const transition = (from, to) => act(async () => {
    const result = await runTransaction(metaRef, value =>
      value?.phase === from ? { ...value, phase: to } : undefined, { applyLocally: false });
    if (!result.committed) throw Error('The lobby has already changed state.');
  });
  $('start').onclick = () => transition('lobby', 'playing');
  $('end').onclick = () => transition('playing', 'ended');
  status('');
  render();
  watch(metaRef, snapshot => {
    phase = snapshot.val()?.phase ?? 'unavailable';
    status(phase === 'unavailable' ? 'Lobby unavailable.' : '');
    render();
  }, error => status(error.message));
  watch(roomRef(code, 'players'), snapshot => {
    players = Object.values(snapshot.val() || {}).sort((a, b) =>
      (b.score ?? 0) - (a.score ?? 0) || a.name.localeCompare(b.name));
    render();
  }, error => status(error.message));

  try {
    const { default: QRCode } = await import('https://cdn.jsdelivr.net/npm/qrcode@1.5.4/+esm');
    await QRCode.toCanvas($('qr'), invite.href, { width: 256, margin: 4 });
    $('qr').hidden = false;
  } catch {
    if (phase === 'lobby') status('QR code unavailable. Use the join link.');
  }
}

async function host() {
  const { currentUser, isHost, signInHost, roomCode, roomRef, set } = firebase;
  $('host').hidden = false;
  async function ready(user) {
    if (!user || user.isAnonymous || !(await isHost(user.uid))) {
      status('Sign in with the Google account authorized to host this game.');
      return;
    }
    $('login').hidden = true;
    if (hostCode !== null) return openHostRoom(hostCode, user);
    const response = await fetch('../data/maze_catalog.json');
    if (!response.ok) throw Error('Could not load the maze catalog.');
    const catalog = await response.json();
    $('maze').replaceChildren(new Option('Player chooses', 'player'),
      ...catalog.mazes.map((maze, index) => new Option('Maze ' + (index + 1), maze.id)));
    $('create').hidden = false;
    status('Set any options you want to lock for the party.');
    $('create').onsubmit = event => {
      event.preventDefault();
      act(async () => {
        const code = roomCode();
        await set(roomRef(code, 'meta'), {
          owner: user.uid,
          phase: 'lobby',
          maze_id: $('maze').value,
          strategy: $('robot').value,
          difficulty: $('difficulty').value,
          seed: crypto.getRandomValues(new Uint32Array(1))[0] & 0x7fffffff
        });
        const url = new URL(location.href);
        url.searchParams.set('host', code);
        history.replaceState(null, '', url);
        await openHostRoom(code, user);
      });
    };
  }
  $('login').onclick = () => act(async () => ready(await signInHost()));
  await ready(currentUser());
}

async function player() {
  const { signInPlayer, watch, validRoom, roomRef, set } = firebase;
  if (!validRoom(joinCode)) throw Error('Invalid party link.');
  const user = await signInPlayer();
  $('player').hidden = false;
  const own = roomRef(joinCode, 'players/' + user.uid);
  let meta;
  let entry;
  let navigating = false;
  let metaLoaded = false;
  let entryLoaded = false;
  const game = new URL('../', location.href);
  game.searchParams.set('party', joinCode);
  $('play').href = game.href;

  function render() {
    const loaded = metaLoaded && entryLoaded;
    $('join').hidden = !loaded || !!entry || meta?.phase !== 'lobby';
    $('waitingRules').hidden = !loaded || !entry || meta?.phase !== 'lobby';
    $('play').hidden = !stayInLobby || !entry || meta?.phase !== 'playing';
    if (!loaded) return;
    if (!meta) return status('This lobby could not be found.');
    if (meta.phase === 'ended') return status(entry?.score === undefined
      ? 'Challenge ended.' : 'Challenge ended. Your score: ' + entry.score + ' pt.');
    if (meta.phase === 'playing') {
      if (!entry) return status('This challenge already started.');
      if (!stayInLobby && !navigating) {
        navigating = true;
        location.replace(game.href);
      }
      return status('Your best score: ' + (entry.score ?? 0) + ' pt.');
    }
    status(entry ? 'You joined as ' + entry.name + '. Waiting for the host.' : 'Enter a username to join.');
  }

  $('join').onsubmit = event => {
    event.preventDefault();
    act(async () => {
      const name = $('name').value.trim();
      if (!name) throw Error('Enter a username.');
      await set(own, { name });
    });
  };
  watch(own, snapshot => { entry = snapshot.val(); entryLoaded = true; render(); }, error => status(error.message));
  watch(roomRef(joinCode, 'meta'), snapshot => { meta = snapshot.val(); metaLoaded = true; render(); },
    error => status(error.message));
}

status('Connecting to Firebase…');
await act(async () => {
  firebase = await import('./firebase.js?v=2');
  await (joinCode === null ? host() : player());
});
