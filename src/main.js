import { Game } from './game.js';
import { Level } from './level.js';
import { loadModels } from './models.js';

const $ = (id) => document.getElementById(id);

const ui = {
  replay: $('replay'),
  show(state) {
    $('title').classList.toggle('hidden', state !== 'title');
    $('hud').classList.toggle('hidden', state !== 'playing');
    $('over').classList.toggle('hidden', state !== 'over');
  },
  setScore(score, gems) {
    if (this.lastScore !== score) $('hud-score').textContent = this.lastScore = score;
    if (this.lastGems !== gems) $('hud-gems').textContent = this.lastGems = gems;
  },
  bump() {
    const el = $('hud-score');
    el.classList.remove('bump');
    void el.offsetWidth; // restart the animation
    el.classList.add('bump');
  },
  showOver({ won, score, gems, pearls, best }) {
    $('over-title').textContent = won ? 'WORLD COMPLETE' : 'GAME OVER';
    $('over-score').textContent = score;
    $('over-gems').textContent = gems;
    $('over-pearls').textContent = pearls;
    $('over-best').textContent = best;
    this.show('over');
  },
};

ui.show('none');
try {
  const [levels] = await Promise.all([Promise.all(['world1', 'world2', 'world3', 'world4'].map((dir) => Level.load(dir))), loadModels()]);
  // "?world=2" in the page address starts in that world.
  const first = (Number(new URLSearchParams(location.search).get('world')) || 1) - 1;
  $('loading').remove();
  ui.show('title');
  const game = new Game($('game'), ui, levels, Math.min(Math.max(first, 0), levels.length - 1));
  if (import.meta.env.DEV) window.__squarefish = game;
} catch (err) {
  $('loading').textContent = `Could not load the game: ${err.message || err}`;
  throw err;
}
