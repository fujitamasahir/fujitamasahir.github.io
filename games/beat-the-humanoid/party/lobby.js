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

function showScores(scores) {
  const players = Object.values(scores || {}).sort((a, b) =>
    (b.score ?? 0) - (a.score ?? 0) || a.name.localeCompare(b.name));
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

async function openHostRoom(code, user) {
  const { get, onValue, roomRef, runTransaction } = firebase;
  const metaRef = roomRef(code, 'meta');
  const meta = (await get(metaRef)).val();
  if (!meta || meta.owner !== user.uid) throw Error('This lobby belongs to another host or is unavailable.');
  const invite = new URL(location.pathname, location.origin);
  invite.searchParams.set('join', code);
  $('create').hidden = true;
  $('controls').hidden = $('ranking').hidden = false;
  $('invite').href = invite.href;
  $('copy').onclick = () => act(async () => {
    await navigator.clipboard.writeText(invite.href);
    $('copy').textContent = 'Copied';
  });

  const transition = (from, to) => act(async () => {
    const result = await runTransaction(metaRef, value =>
      value?.phase === from ? { ...value, phase: to } : undefined);
    if (!result.committed) throw Error('The lobby has already changed state.');
  });
  $('start').onclick = () => transition('lobby', 'playing');
  $('end').onclick = () => transition('playing', 'ended');
  onValue(metaRef, snapshot => {
    const phase = snapshot.val()?.phase;
    $('start').disabled = phase !== 'lobby';
    $('end').disabled = phase !== 'playing';
    status({ lobby: 'Lobby open. Share the QR code to invite players.',
      playing: 'Challenge in progress. New entries are closed.',
      ended: 'Challenge ended. Final scores are below.' }[phase] || 'Lobby unavailable.');
  }, error => status(error.message));
  onValue(roomRef(code, 'players'), snapshot => showScores(snapshot.val()), error => status(error.message));

  try {
    const { default: QRCode } = await import('https://cdn.jsdelivr.net/npm/qrcode@1.5.4/+esm');
    await QRCode.toCanvas($('qr'), invite.href, { width: 256, margin: 4 });
    $('qr').hidden = false;
  } catch {
    $('invite').textContent = 'Open join link (QR unavailable)';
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
  const { signInPlayer, onValue, validRoom, roomRef, set } = firebase;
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
  onValue(own, snapshot => { entry = snapshot.val(); entryLoaded = true; render(); }, error => status(error.message));
  onValue(roomRef(joinCode, 'meta'), snapshot => { meta = snapshot.val(); metaLoaded = true; render(); },
    error => status(error.message));
}

status('Connecting to Firebase…');
await act(async () => {
  firebase = await import('./firebase.js');
  await (joinCode === null ? host() : player());
});
