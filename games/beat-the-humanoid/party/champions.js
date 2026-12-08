import { get, currentUser, signInPlayer, readSoloScores, soloKey, databaseRef, update } from './firebase.js?v=4';

export const robots = {
  periodic: { name: 'The Clock', color: '#73e6fd' },
  age: { name: 'The Historian', color: '#ffc96f' },
  uncertainty: { name: 'The Detective', color: '#c89cff' }
};
export const difficulties = ['easy', 'medium', 'hard'];

export async function canReview() {
  const user = currentUser();
  if (!user || user.isAnonymous) return false;
  try {
    return (await get(databaseRef('reviewOwner/' + user.uid))).val() === true;
  } catch {
    return false;
  }
}

async function packReplay(replay) {
  const stream = new Blob([JSON.stringify(replay)]).stream().pipeThrough(new CompressionStream('gzip'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let binary = '';
  for (let index = 0; index < bytes.length; index += 16384) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 16384));
  }
  return btoa(binary);
}

export async function readLeaderReplay(key, token) {
  if (!/^[a-f0-9]{2,200}_(periodic|age|uncertainty)_(easy|medium|hard)$/.test(key) ||
      !/^[a-f0-9]{32}$/.test(token ?? '') || !await canReview()) {
    throw Error('Sign in as the leaderboard owner to review this run.');
  }
  const snapshot = await get(databaseRef('soloReplays/' + key));
  const entry = snapshot.val();
  if (entry?.token !== token) throw Error('This replay is no longer the top run.');
  const bytes = Uint8Array.from(atob(entry.data), char => char.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const replay = await new Response(stream).json();
  if (!Array.isArray(replay.frames) || !replay.frames.length) throw Error('No replay frames recorded.');
  return replay;
}

export async function saveScoreWithReplay(config, name, score, exportReplay) {
  const user = await signInPlayer();
  const key = soloKey(config);
  const [maze, robot, difficulty] = key.split('_');
  const scorePath = ['soloScores', maze, robot, difficulty, user.uid].join('/');
  const headPath = 'soloReplayHeads/' + key;
  const replayPath = 'soloReplays/' + key;
  let packed;

  for (let attempt = 0; attempt < 3; attempt++) {
    const [previous, scores, head] = await Promise.all([
      get(databaseRef(scorePath)), readSoloScores(config), get(databaseRef(headPath))
    ]);
    const existing = previous.val()?.score;
    if (existing > score) return;
    const best = scores[0]?.score ?? -1;
    const leader = head.val();
    const data = { [scorePath]: { name, score } };
    if (score >= best && (!leader || score > leader.score)) {
      packed ??= await packReplay(await exportReplay());
      const token = crypto.randomUUID().replaceAll('-', '');
      data[headPath] = { uid: user.uid, score, token, maze, robot, difficulty };
      data[replayPath] = { token, data: packed };
    } else if (existing === score) {
      return;
    }
    try {
      await update(databaseRef(), data);
      return;
    } catch (error) {
      if (attempt === 2 || error.code?.toLowerCase() !== 'permission_denied') throw error;
    }
  }
}

export async function listChampions(mazes, onProgress) {
  await signInPlayer();
  const heads = (await get(databaseRef('soloReplayHeads'))).val() ?? {};
  const matchups = mazes.flatMap((maze, index) => Object.keys(robots).flatMap(strategy =>
    difficulties.map(difficulty => ({ maze_id: maze.id, mazeNumber: index + 1, strategy, difficulty }))));
  let next = 0;
  let completed = 0;
  const leaders = [];
  await Promise.all(Array.from({ length: 10 }, async () => {
    while (next < matchups.length) {
      const config = matchups[next++];
      const key = soloKey(config);
      const scores = await readSoloScores(config);
      const head = heads[key];
      const first = scores[0];
      if (first) {
        const matching = head?.score === first.score && scores.find(row => row.uid === head.uid && row.score === head.score);
        leaders.push({ ...config, ...(matching || first), key, token: matching ? head.token : null });
      }
      onProgress(++completed, matchups.length);
    }
  }));
  return leaders.sort((a, b) => b.score - a.score || a.mazeNumber - b.mazeNumber ||
    a.strategy.localeCompare(b.strategy) || a.difficulty.localeCompare(b.difficulty));
}
