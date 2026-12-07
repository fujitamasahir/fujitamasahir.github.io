export async function connect(code) {
  const fb = await import('./firebase.js');
  if (!fb.validRoom(code)) throw Error('Invalid party link.');
  const user = await fb.signInPlayer();
  const metaRef = fb.roomRef(code, 'meta');
  const playerRef = fb.roomRef(code, 'players/' + user.uid);
  const [metaSnapshot, playerSnapshot] = await Promise.all([fb.get(metaRef), fb.get(playerRef)]);
  const meta = metaSnapshot.val();
  const player = playerSnapshot.val();
  if (!meta || !player) throw Error('Join the party from the lobby first.');
  if (meta.phase !== 'playing') throw Error('The host has not opened play or the party has ended.');
  const selected = value => value === 'player' ? null : value;
  return {
    config: {
      maze_id: selected(meta.maze_id),
      strategy: selected(meta.strategy),
      difficulty: selected(meta.difficulty),
      seed: meta.seed
    },
    subscribe: callback => fb.onValue(metaRef, snapshot => callback(snapshot.val()?.phase === 'playing'),
      () => callback(false)),
    async assertPlaying() {
      if ((await fb.get(metaRef)).val()?.phase !== 'playing') throw Error('This party is no longer in play.');
    },
    async submit(result) {
      const score = Number(result.game_score ?? result.elapsed_steps);
      if (!Number.isInteger(score) || score < 0 || score > Number(result.step_limit)) {
        throw Error('The game returned an invalid score.');
      }
      const scoreRef = fb.roomRef(code, 'players/' + user.uid + '/score');
      try {
        const saved = await fb.runTransaction(scoreRef, previous => Math.max(previous ?? 0, score));
        if (!saved.committed) throw Error('Score was not saved.');
        return 'Party best: ' + saved.snapshot.val() + ' pt';
      } catch (error) {
        if (error.code === 'PERMISSION_DENIED') throw Error('Party submissions are closed.');
        throw error;
      }
    }
  };
}
