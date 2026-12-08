
export async function openSoloLeaderboard(config, points, submit, exportReplay) {
  const { readSoloScores } = await import("./firebase.js?v=4");
  const $ = id => document.getElementById(id);
  const modal = $('localScoreModal');
  const note = $('localScoreNote');
  const list = $('localScoreList');
  const form = $('localScoreForm');
  const name = $('localScoreName');
  const button = form.querySelector('button');
  const title = [config.mazeLabel, config.robotLabel, config.difficulty].join(' · ');
  $('localScoreTitle').textContent = 'Ranking';
  form.hidden = !submit;
  name.required = true;
  list.replaceChildren();
  note.textContent = title + ' · Loading…';
  modal.hidden = false;
  (submit ? name : $('localScoreClose')).focus();

  async function refresh(message = '') {
    try {
      const scores = await readSoloScores(config);
      if (modal.hidden || form.onsubmit !== save) return;
      note.textContent = [title, message || (scores.length ? '' : 'No scores yet.')].filter(Boolean).join(' · ');
      renderRanking(list, scores);
    } catch {
      if (!modal.hidden && form.onsubmit === save) note.textContent = 'Ranking unavailable. Please try again.';
    }
  }
  async function save(event) {
    event.preventDefault();
    const nickname = name.value.trim();
    if (!nickname || button.disabled) return;
    button.disabled = true;
    try {
      const { saveScoreWithReplay } = await import('./champions.js');
      await saveScoreWithReplay(config, nickname, points, exportReplay);
      if (form.onsubmit === save) {
        form.hidden = true;
        await refresh('Score saved');
      }
    } catch {
      if (form.onsubmit === save) note.textContent = 'Unable to save score. Please try again.';
    } finally {
      button.disabled = false;
    }
  }
  form.onsubmit = save;
  await refresh();
}

export function renderRanking(list, players, details) {
  let place = 0;
  list.replaceChildren(...players.map((player, index) => {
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
    details?.(item, player);
    return item;
  }));
}
