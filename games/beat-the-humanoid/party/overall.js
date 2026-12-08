import { listChampions, canReview, robots, difficulties } from './champions.js';
import { signInHost } from './firebase.js?v=4';
import { renderRanking } from './leaderboard.js?v=2';

const $ = id => document.getElementById(id);
const status = $('status');
const filters = [$('mazeFilter'), $('robotFilter'), $('difficultyFilter')];
let owner = false;
let leaders = [];

function tag(text, title, className) {
  const element = document.createElement('span');
  element.className = className;
  element.title = title;
  element.setAttribute('aria-label', title);
  element.textContent = text;
  return element;
}

function details(item, player) {
  const maze = tag(String(player.mazeNumber), 'Maze ' + player.mazeNumber, 'maze-tag');
  const robot = tag('', robots[player.strategy].name, 'robot-tag');
  robot.style.setProperty('--robot-color', robots[player.strategy].color);
  const level = difficulties.indexOf(player.difficulty) + 1;
  const difficulty = tag('▰'.repeat(level), player.difficulty, 'difficulty-tag');
  const labels = document.createElement('div');
  labels.className = 'matchup-tags';
  labels.append(maze, robot, difficulty);
  if (owner && player.token) {
    const review = document.createElement('a');
    const url = new URL('../', location.href);
    url.searchParams.set('replay', player.key);
    url.searchParams.set('token', player.token);
    review.href = url.href;
    review.textContent = 'Review';
    labels.append(review);
  } else if (owner) {
    labels.append(tag('Replay unavailable', 'This score has no retained replay', 'no-replay'));
  }
  item.append(labels);
}

function render() {
  const [maze, robot, difficulty] = filters.map(select => owner ? select.value : '');
  const rows = leaders.filter(player => (!maze || +maze === player.mazeNumber) &&
    (!robot || robot === player.strategy) && (!difficulty || difficulty === player.difficulty));
  status.textContent = rows.length ? '' : 'No scores for these matchups yet.';
  renderRanking($('leaders'), rows, details);
}

async function setOwnerControls() {
  owner = await canReview();
  $('filters').hidden = !owner;
  $('ownerSignIn').hidden = owner;
}

$('ownerSignIn').onclick = async () => {
  try {
    await signInHost();
    await setOwnerControls();
    render();
    if (!owner) status.textContent = 'This account does not have review access.';
  } catch {
    status.textContent = 'Sign-in could not be completed.';
  }
};

try {
  const response = await fetch('../data/maze_catalog.json');
  if (!response.ok) throw Error('Maze catalog unavailable');
  const { mazes } = await response.json();
  filters[0].append(...mazes.map((_, index) => new Option('Maze ' + (index + 1), index + 1)));
  filters[1].append(...Object.entries(robots).map(([key, robot]) => new Option(robot.name, key)));
  filters[2].append(...difficulties.map(level => new Option(level, level)));
  $('filters').onchange = render;
  await setOwnerControls();
  status.textContent = 'Loading rankings…';
  leaders = await listChampions(mazes, (done, count) => {
    status.textContent = 'Loading matchups · ' + done + ' / ' + count;
  });
  render();
} catch {
  status.textContent = 'Ranking unavailable. Please try again.';
}
