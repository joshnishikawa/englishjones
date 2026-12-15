/**
 * Christmas Typhoon! — Classroom Game Engine
 * Designed for up to 8 teams (~40 students), 45-minute projector play.
 */
(function () {
  'use strict';

  const DEFAULT_TEAMS = [
    { icon: '🎅', name: 'Santa Squad' },
    { icon: '🦌', name: 'Reindeer Runners' },
    { icon: '⛄', name: 'Snowman Stars' },
    { icon: '🎄', name: 'Tree Toppers' },
    { icon: '🐧', name: 'Penguin Pals' },
    { icon: '🍪', name: 'Gingerbread Gang' },
    { icon: '❄️', name: 'Snowflake Ninjas' },
    { icon: '🔔', name: 'Jingle Bells' }
  ];

  const COL_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

  // =========================================================================
  // SOUND SYNTHESIZER (Web Audio API — 100% offline, zero external files)
  // =========================================================================
  const SoundFX = {
    ctx: null,
    enabled: true,

    ensureCtx() {
      if (!this.enabled) return null;
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) this.ctx = new AudioCtx();
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    },

    tone(freq, duration, type = 'sine', startOffset = 0, gainVal = 0.16) {
      const ctx = this.ensureCtx();
      if (!ctx) return;
      const now = ctx.currentTime + startOffset;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(gainVal, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    },

    click() {
      this.tone(660, 0.07, 'triangle', 0, 0.1);
    },

    correct() {
      this.tone(523.25, 0.14, 'triangle', 0, 0.18);     // C5
      this.tone(659.25, 0.14, 'triangle', 0.1, 0.18);   // E5
      this.tone(783.99, 0.25, 'triangle', 0.2, 0.2);    // G5
      this.tone(1046.5, 0.35, 'sine', 0.3, 0.18);       // C6
    },

    wrong() {
      this.tone(260, 0.18, 'sawtooth', 0, 0.12);
      this.tone(195, 0.32, 'sawtooth', 0.16, 0.12);
    },

    gift() {
      const notes = [587.33, 659.25, 783.99, 1046.5, 1174.66];
      notes.forEach((n, i) => this.tone(n, 0.2, 'sine', i * 0.075, 0.15));
    },

    blizzard() {
      const ctx = this.ensureCtx();
      if (!ctx) return;
      const duration = 0.75;
      const bufferSize = ctx.sampleRate * duration;
      const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.sin((i / bufferSize) * Math.PI);
      }
      const noise = ctx.createBufferSource();
      noise.buffer = buffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1400, ctx.currentTime);
      filter.frequency.exponentialRampToValueAtTime(320, ctx.currentTime + duration);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.28, ctx.currentTime);
      noise.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      noise.start();
    },

    tick() {
      this.tone(880, 0.05, 'square', 0, 0.06);
    },

    fanfare() {
      const seq = [
        [523.25, 0.14, 0],
        [659.25, 0.14, 0.14],
        [783.99, 0.14, 0.28],
        [1046.5, 0.45, 0.42],
        [783.99, 0.14, 0.62],
        [1046.5, 0.6, 0.76]
      ];
      seq.forEach(([f, d, t]) => this.tone(f, d, 'triangle', t, 0.2));
    }
  };

  // =========================================================================
  // GAME STATE
  // =========================================================================
  const state = {
    teamCount: 8,
    gridSize: 6, // 4, 5, or 6
    enabledDifficulties: new Set(['easy', 'hard']),
    showStarsOnTiles: true,
    showJapanese: false,
    snowEnabled: true,

    teams: [],
    currentTeamIndex: 0,
    tiles: [], // { coord, row, col, question, reward, opened, openedSummary }

    activeTileIndex: null,
    answeringTeamIndex: null,
    timerInterval: null,
    timerRemaining: 0
  };

  // =========================================================================
  // HELPERS
  // =========================================================================
  function shuffle(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function buildRewardDeck(totalTiles) {
    // Proportional kid-friendly Christmas Typhoon outcomes
    const rewards = [];
    const specialConfig =
      totalTiles >= 36
        ? { blizzard: 3, gift: 3, star: 2, swap: 2, steal: 2, allBonus: 2 }
        : totalTiles >= 25
        ? { blizzard: 2, gift: 2, star: 2, swap: 2, steal: 2, allBonus: 1 }
        : { blizzard: 1, gift: 2, star: 1, swap: 1, steal: 1, allBonus: 1 };

    for (let i = 0; i < specialConfig.blizzard; i++) {
      rewards.push({
        kind: 'blizzard',
        icon: '❄️🌪️',
        short: 'Blizzard!',
        title: 'BLIZZARD!',
        desc: 'Choose another team to lose HALF their points!',
        ja: 'ふぶき！ほかのチームを1つえらんで、ポイントを半分にしよう！'
      });
    }
    for (let i = 0; i < specialConfig.gift; i++) {
      rewards.push({
        kind: 'gift',
        icon: '🎁✨',
        short: 'Santa Gift',
        title: "SANTA'S GIFT!",
        desc: 'Your team gets +20 pts, AND choose another team to get +10 pts!',
        ja: 'サンタのプレゼント！じぶんのチームに +20点、ほかのチームにも +10点！'
      });
    }
    for (let i = 0; i < specialConfig.star; i++) {
      rewards.push({
        kind: 'double',
        icon: '⭐🌟',
        short: '×2 Star!',
        title: 'CHRISTMAS STAR!',
        desc: 'DOUBLE your team\'s score! (If 0 pts, get +40 pts!)',
        ja: 'ポイント2ばい！（0点のときは +40点！）'
      });
    }
    for (let i = 0; i < specialConfig.swap; i++) {
      rewards.push({
        kind: 'swap',
        icon: '🦌🔄',
        short: 'Swap!',
        title: 'REINDEER SWAP!',
        desc: 'Choose another team to SWAP scores with — or keep yours!',
        ja: 'ポイントこうかん！ほかのチームと ポイントを こうかんできるよ！（そのままでもOK）'
      });
    }
    for (let i = 0; i < specialConfig.steal; i++) {
      rewards.push({
        kind: 'steal',
        icon: '🧤💚',
        short: 'Steal 20',
        title: 'GRINCH STEAL!',
        desc: 'Choose another team and steal up to 20 points from them!',
        ja: 'ほかのチームから さいだい20点 もらっちゃおう！'
      });
    }
    for (let i = 0; i < specialConfig.allBonus; i++) {
      rewards.push({
        kind: 'all_bonus',
        icon: '⛄🎉',
        short: 'All +15',
        title: 'SNOWBALL PARTY!',
        desc: 'Merry Christmas! EVERY team gets +15 points!',
        ja: 'メリークリスマス！ぜんいんのチームに +15点！'
      });
    }

    // Fill remaining tiles with point values
    const pointPool = [10, 10, 20, 20, 20, 30, 30, 40, 50];
    let idx = 0;
    while (rewards.length < totalTiles) {
      const pts = pointPool[idx % pointPool.length];
      rewards.push({
        kind: 'points',
        points: pts,
        icon: pts >= 40 ? '🎄💰' : pts >= 20 ? '🎁' : '⛄',
        short: `+${pts}`,
        title: `+${pts} POINTS!`,
        desc: `Awesome! Your team earns +${pts} points!`,
        ja: `やったね！+${pts} ポイント ゲット！`
      });
      idx++;
    }

    return shuffle(rewards);
  }

  function buildQuestionDeck(totalTiles, enabledDifficulties) {
    const all = window.CHRISTMAS_TYPHOON_QUESTIONS || [];
    const active = Array.from(enabledDifficulties);
    if (active.length === 0) active.push('easy', 'hard');

    // Pull evenly from each enabled difficulty tier
    const pools = active.map((diff) => shuffle(all.filter((q) => q.difficulty === diff)));
    const selected = [];
    let round = 0;
    while (selected.length < totalTiles) {
      let addedAny = false;
      for (const pool of pools) {
        if (round < pool.length && selected.length < totalTiles) {
          selected.push(pool[round]);
          addedAny = true;
        }
      }
      if (!addedAny) break;
      round++;
    }

    // Safety fallback if somehow fewer than totalTiles
    while (selected.length < totalTiles && all.length > 0) {
      selected.push(all[selected.length % all.length]);
    }
    return shuffle(selected);
  }

  // =========================================================================
  // SNOWFALL GENERATOR
  // =========================================================================
  function initSnowfall() {
    const layer = document.getElementById('ct-snow-layer');
    if (!layer) return;
    const flakes = ['❄', '❅', '❆', '•'];
    let html = '';
    for (let i = 0; i < 28; i++) {
      const left = Math.random() * 100;
      const dur = 8 + Math.random() * 12;
      const delay = -Math.random() * 18;
      const size = 0.7 + Math.random() * 1.05;
      const glyph = flakes[i % flakes.length];
      html += `<span class="ct-snowflake" style="left:${left.toFixed(1)}%;animation-duration:${dur.toFixed(1)}s;animation-delay:${delay.toFixed(1)}s;font-size:${size.toFixed(2)}rem;">${glyph}</span>`;
    }
    layer.innerHTML = html;
  }

  // =========================================================================
  // SETUP SCREEN LOGIC
  // =========================================================================
  function renderTeamInputs() {
    const container = document.getElementById('ct-team-inputs');
    const existingValues = Array.from(container.querySelectorAll('input')).map((el) => el.value);
    let html = '';
    for (let i = 0; i < state.teamCount; i++) {
      const preset = DEFAULT_TEAMS[i];
      const val = existingValues[i] !== undefined ? existingValues[i] : preset.name;
      html += `
        <div class="ct-team-input-row">
          <span class="ct-team-emoji">${preset.icon}</span>
          <input type="text" data-team-idx="${i}" value="${escapeHtml(val)}" maxlength="20" placeholder="Team ${i + 1}">
        </div>
      `;
    }
    container.innerHTML = html;
  }

  function bindSetupEvents() {
    // Team count pills
    document.querySelectorAll('[data-team-count]').forEach((btn) => {
      btn.addEventListener('click', () => {
        SoundFX.click();
        state.teamCount = parseInt(btn.dataset.teamCount, 10);
        document.querySelectorAll('[data-team-count]').forEach((b) => b.classList.remove('selected'));
        btn.classList.add('selected');
        renderTeamInputs();
      });
    });

    // Grid size pills
    document.querySelectorAll('[data-grid-size]').forEach((btn) => {
      btn.addEventListener('click', () => {
        SoundFX.click();
        state.gridSize = parseInt(btn.dataset.gridSize, 10);
        document.querySelectorAll('[data-grid-size]').forEach((b) => b.classList.remove('selected'));
        btn.classList.add('selected');
      });
    });

    // Difficulty multi-select toggles (keep at least 1 active)
    document.querySelectorAll('[data-diff-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const diff = btn.dataset.diffToggle;
        if (state.enabledDifficulties.has(diff)) {
          if (state.enabledDifficulties.size === 1) return; // keep at least one selected
          state.enabledDifficulties.delete(diff);
          btn.classList.remove('selected');
        } else {
          state.enabledDifficulties.add(diff);
          btn.classList.add('selected');
        }
        SoundFX.click();
      });
    });

    document.getElementById('ct-opt-stars').addEventListener('change', (e) => {
      state.showStarsOnTiles = e.target.checked;
    });
    document.getElementById('ct-opt-ja').addEventListener('change', (e) => {
      state.showJapanese = e.target.checked;
      syncToolbarState();
    });

    document.getElementById('ct-btn-start').addEventListener('click', startNewGame);
    document.getElementById('ct-btn-setup-rules').addEventListener('click', () => {
      SoundFX.click();
      openModal('ct-rules-modal');
    });
  }

  function startNewGame() {
    SoundFX.fanfare();

    // Read team names from setup inputs
    const inputs = document.querySelectorAll('#ct-team-inputs input');
    state.teams = [];
    for (let i = 0; i < state.teamCount; i++) {
      const preset = DEFAULT_TEAMS[i];
      const customName = inputs[i] ? inputs[i].value.trim() : '';
      state.teams.push({
        id: i,
        icon: preset.icon,
        name: customName || preset.name,
        score: 0
      });
    }
    state.currentTeamIndex = 0;

    // Build tiles
    const total = state.gridSize * state.gridSize;
    const questions = buildQuestionDeck(total, state.enabledDifficulties);
    const rewards = buildRewardDeck(total);
    state.tiles = [];

    for (let r = 0; r < state.gridSize; r++) {
      for (let c = 0; c < state.gridSize; c++) {
        const idx = r * state.gridSize + c;
        state.tiles.push({
          index: idx,
          coord: `${COL_LETTERS[c]}${r + 1}`,
          row: r,
          col: c,
          question: questions[idx],
          reward: rewards[idx],
          opened: false
        });
      }
    }

    // Switch screen
    document.getElementById('ct-setup-screen').classList.remove('active');
    document.getElementById('ct-game-screen').classList.add('active');

    syncToolbarState();
    renderBoard();
    renderScoreboard();
    renderTurnBanner();
  }

  // =========================================================================
  // GAME BOARD & SCOREBOARD RENDERING
  // =========================================================================
  function renderTurnBanner() {
    const team = state.teams[state.currentTeamIndex];
    if (!team) return;
    document.getElementById('ct-turn-team').textContent = `${team.icon} ${team.name}`;
  }

  function renderBoard() {
    const grid = document.getElementById('ct-grid');
    grid.style.gridTemplateColumns = `repeat(${state.gridSize}, 1fr)`;
    grid.style.gridTemplateRows = `repeat(${state.gridSize}, 1fr)`;

    let html = '';
    state.tiles.forEach((tile) => {
      const isAltGreen = (tile.row + tile.col) % 2 === 1;
      const stars = tile.question.difficulty === 'easy' ? '⭐' : '⭐⭐';

      if (tile.opened) {
        html += `
          <div class="ct-tile opened" data-tile-idx="${tile.index}">
            <div class="ct-tile-opened-icon">${tile.reward.icon}</div>
            <div class="ct-tile-opened-label">${tile.coord} · ${escapeHtml(tile.reward.short)}</div>
          </div>
        `;
      } else {
        html += `
          <button type="button" class="ct-tile ${isAltGreen ? 'alt-green' : ''}" data-tile-idx="${tile.index}">
            <div class="ct-tile-coord">${tile.coord}</div>
            ${state.showStarsOnTiles ? `<div class="ct-tile-stars">${stars}</div>` : ''}
          </button>
        `;
      }
    });

    grid.innerHTML = html;

    grid.querySelectorAll('.ct-tile:not(.opened)').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.dataset.tileIdx, 10);
        openQuestionModal(idx);
      });
    });
  }

  function renderScoreboard() {
    const dock = document.getElementById('ct-scoreboard');
    const cols = state.teams.length <= 4 ? state.teams.length : Math.min(state.teams.length, 8);
    dock.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;

    const maxScore = Math.max(...state.teams.map((t) => t.score));

    let html = '';
    state.teams.forEach((team, idx) => {
      const isActive = idx === state.currentTeamIndex;
      const isLeader = maxScore > 0 && team.score === maxScore;
      html += `
        <div class="ct-team-card ${isActive ? 'active-turn' : ''}" data-team-card="${idx}" title="Click to set active turn">
          ${isLeader ? '<div class="ct-team-crown">👑</div>' : ''}
          <div class="ct-team-header">
            <span class="ct-team-icon">${team.icon}</span>
            <span class="ct-team-name">${escapeHtml(team.name)}</span>
          </div>
          <div class="ct-team-score-row">
            <button type="button" class="ct-score-btn" data-adj="-10" data-team="${idx}" title="-10 points">−</button>
            <div class="ct-team-score" id="ct-score-${idx}">${team.score}</div>
            <button type="button" class="ct-score-btn" data-adj="10" data-team="${idx}" title="+10 points">+</button>
          </div>
        </div>
      `;
    });

    dock.innerHTML = html;

    dock.querySelectorAll('.ct-team-card').forEach((card) => {
      card.addEventListener('click', (e) => {
        if (e.target.closest('.ct-score-btn')) return;
        SoundFX.click();
        state.currentTeamIndex = parseInt(card.dataset.teamCard, 10);
        renderScoreboard();
        renderTurnBanner();
      });
    });

    dock.querySelectorAll('.ct-score-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const teamIdx = parseInt(btn.dataset.team, 10);
        const delta = parseInt(btn.dataset.adj, 10);
        adjustTeamScore(teamIdx, delta);
      });
    });
  }

  function adjustTeamScore(teamIdx, delta, customLabel = null) {
    const team = state.teams[teamIdx];
    if (!team) return;
    team.score = Math.max(0, team.score + delta);
    renderScoreboard();

    // Floating score pop
    const card = document.querySelector(`[data-team-card="${teamIdx}"]`);
    if (card) {
      const pop = document.createElement('div');
      const isPositive = delta >= 0;
      pop.className = `ct-score-pop ${isPositive ? 'plus' : 'minus'}`;
      pop.textContent = customLabel || (delta >= 0 ? `+${delta}` : `${delta}`);
      card.appendChild(pop);
      setTimeout(() => pop.remove(), 1250);
    }
  }

  function advanceTurn(step = 1) {
    state.currentTeamIndex = (state.currentTeamIndex + step + state.teams.length) % state.teams.length;
    renderTurnBanner();
    renderScoreboard();
  }

  // =========================================================================
  // QUESTION MODAL
  // =========================================================================
  function clearChallengeTimer() {
    if (state.timerInterval) {
      clearInterval(state.timerInterval);
      state.timerInterval = null;
    }
  }

  function fitQuestionModal() {
    const qStage = document.getElementById('ct-question-stage');
    const modal = document.getElementById('ct-question-modal');
    if (!qStage || !modal || !modal.classList.contains('open') || qStage.style.display === 'none') {
      return;
    }

    qStage.style.setProperty('--ct-q-scale', '1');
    if (qStage.scrollHeight <= qStage.clientHeight + 2 && qStage.scrollWidth <= qStage.clientWidth + 2) {
      return;
    }

    let low = 0.45;
    let high = 1.0;
    for (let i = 0; i < 8; i++) {
      const mid = (low + high) / 2;
      qStage.style.setProperty('--ct-q-scale', mid.toFixed(3));
      if (qStage.scrollHeight <= qStage.clientHeight + 2 && qStage.scrollWidth <= qStage.clientWidth + 2) {
        low = mid;
      } else {
        high = mid;
      }
    }
    qStage.style.setProperty('--ct-q-scale', low.toFixed(3));
  }

  function openQuestionModal(tileIdx) {
    const tile = state.tiles[tileIdx];
    if (!tile || tile.opened) return;

    SoundFX.click();
    clearChallengeTimer();
    state.activeTileIndex = tileIdx;
    state.answeringTeamIndex = state.currentTeamIndex;

    const q = tile.question;
    const modalBody = document.getElementById('ct-question-stage');
    const revealBody = document.getElementById('ct-reveal-stage');
    modalBody.className = `ct-q-type-${q.type}`;
    modalBody.style.display = 'flex';
    revealBody.style.display = 'none';

    const diffLabel = q.difficulty === 'easy' ? '⭐ Easy' : '⭐⭐ Hard';

    const typeLabel =
      q.type === 'mc'
        ? '🎯 Multiple Choice'
        : q.type === 'tf'
        ? '⭕ True or False'
        : q.type === 'emoji'
        ? '🧩 Emoji Puzzle'
        : '🎭 Mini Challenge!';

    let interactiveHtml = '';

    if (q.type === 'mc') {
      const letters = ['A', 'B', 'C', 'D'];
      interactiveHtml = `<div class="ct-options-grid">`;
      q.options.forEach((opt, i) => {
        interactiveHtml += `
          <button type="button" class="ct-option-btn" data-mc-idx="${i}">
            <span class="ct-option-letter">${letters[i]}</span>
            <span>${escapeHtml(opt)}</span>
          </button>
        `;
      });
      interactiveHtml += `</div>`;
    } else if (q.type === 'tf') {
      interactiveHtml = `
        <div class="ct-options-grid">
          <button type="button" class="ct-option-btn ct-tf-btn" data-tf-val="true">⭕ TRUE (○)</button>
          <button type="button" class="ct-option-btn ct-tf-btn" data-tf-val="false">❌ FALSE (×)</button>
        </div>
      `;
    } else if (q.type === 'challenge') {
      const secs = q.timerSeconds || 15;
      state.timerRemaining = secs;
      interactiveHtml = `
        <div class="ct-timer-bar">
          <div class="ct-timer-display" id="ct-timer-display">⏱️ ${secs}s</div>
          <button type="button" class="ct-action-btn gold" id="ct-btn-start-timer">▶ Start Timer</button>
        </div>
      `;
    }

    // Team selector for steals
    let teamOptionsHtml = '';
    state.teams.forEach((t, idx) => {
      const sel = idx === state.currentTeamIndex ? 'selected' : '';
      teamOptionsHtml += `<option value="${idx}" ${sel}>${t.icon} ${escapeHtml(t.name)}</option>`;
    });

    modalBody.innerHTML = `
      <div class="ct-modal-meta">
        <div class="ct-badges">
          <span class="ct-badge coord">Tile ${tile.coord}</span>
          <span class="ct-badge ${q.difficulty}">${diffLabel}</span>
          <span class="ct-badge type">${typeLabel}</span>
        </div>
        <button type="button" class="ct-tool-btn ${state.showJapanese ? 'active' : ''}" id="ct-modal-ja-toggle">
          ${state.showJapanese ? '🇯🇵 日本語 ON' : '🇯🇵 JP OFF'}
        </button>
      </div>

      ${q.visual ? `<div class="ct-q-visual">${q.visual}</div>` : ''}
      <h2 class="ct-q-prompt">${escapeHtml(q.prompt)}</h2>
      <div class="ct-q-ja ct-ja-only" id="ct-modal-ja-box">${escapeHtml(q.ja)}</div>

      ${interactiveHtml}

      <div class="ct-answer-box" id="ct-answer-box">
        <div class="ct-answer-en">✅ ${escapeHtml(q.answer)}</div>
        ${q.answerJa ? `<div class="ct-answer-ja ct-ja-only">${escapeHtml(q.answerJa)}</div>` : ''}
      </div>

      <div class="ct-modal-actions">
        <div class="ct-actions-left">
          <button type="button" class="ct-action-btn secondary" id="ct-btn-show-answer">👀 Show Answer</button>
          <select class="ct-steal-select" id="ct-award-team-select" title="Team receiving this tile">
            ${teamOptionsHtml}
          </select>
        </div>
        <div class="ct-actions-right">
          <button type="button" class="ct-action-btn danger" id="ct-btn-wrong">❌ Wrong / Skip</button>
          <button type="button" class="ct-action-btn primary" id="ct-btn-correct">✅ Correct! Open Gift 🎁</button>
        </div>
      </div>
    `;

    // Bind modal interactions
    document.getElementById('ct-modal-ja-toggle').addEventListener('click', () => {
      toggleJapanese();
      const btn = document.getElementById('ct-modal-ja-toggle');
      if (btn) {
        btn.classList.toggle('active', state.showJapanese);
        btn.textContent = state.showJapanese ? '🇯🇵 日本語 ON' : '🇯🇵 JP OFF';
      }
    });

    document.getElementById('ct-award-team-select').addEventListener('change', (e) => {
      state.answeringTeamIndex = parseInt(e.target.value, 10);
    });

    document.getElementById('ct-btn-show-answer').addEventListener('click', () => {
      SoundFX.click();
      document.getElementById('ct-answer-box').classList.add('shown');
      // Highlight correct option if MC or TF
      if (q.type === 'mc') {
        modalBody.querySelectorAll('[data-mc-idx]').forEach((b) => {
          if (parseInt(b.dataset.mcIdx, 10) === q.answerIndex) b.classList.add('correct');
        });
      } else if (q.type === 'tf') {
        modalBody.querySelectorAll('[data-tf-val]').forEach((b) => {
          if ((b.dataset.tfVal === 'true') === q.answerBool) b.classList.add('correct');
        });
      }
    });

    // MC clicks
    modalBody.querySelectorAll('[data-mc-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const chosen = parseInt(btn.dataset.mcIdx, 10);
        if (chosen === q.answerIndex) {
          btn.classList.add('correct');
          SoundFX.correct();
          document.getElementById('ct-answer-box').classList.add('shown');
        } else {
          btn.classList.add('wrong');
          SoundFX.wrong();
        }
      });
    });

    // TF clicks
    modalBody.querySelectorAll('[data-tf-val]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const chosen = btn.dataset.tfVal === 'true';
        if (chosen === q.answerBool) {
          btn.classList.add('correct');
          SoundFX.correct();
          document.getElementById('ct-answer-box').classList.add('shown');
        } else {
          btn.classList.add('wrong');
          SoundFX.wrong();
        }
      });
    });

    // Challenge timer
    const timerBtn = document.getElementById('ct-btn-start-timer');
    if (timerBtn) {
      timerBtn.addEventListener('click', () => {
        if (state.timerInterval) return;
        SoundFX.click();
        timerBtn.disabled = true;
        timerBtn.textContent = '⏱️ Running...';
        const disp = document.getElementById('ct-timer-display');
        state.timerInterval = setInterval(() => {
          state.timerRemaining--;
          if (state.timerRemaining > 0) {
            disp.textContent = `⏱️ ${state.timerRemaining}s`;
            if (state.timerRemaining <= 5) {
              disp.classList.add('urgent');
              SoundFX.tick();
            }
          } else {
            clearChallengeTimer();
            disp.textContent = '🔔 TIME UP!';
            disp.classList.add('urgent');
            SoundFX.gift();
            timerBtn.disabled = false;
            timerBtn.textContent = '🔄 Restart';
            state.timerRemaining = q.timerSeconds || 15;
          }
        }, 1000);
      });
    }

    // Wrong / Skip
    document.getElementById('ct-btn-wrong').addEventListener('click', () => {
      clearChallengeTimer();
      SoundFX.wrong();
      tile.opened = true;
      closeModal('ct-question-modal');
      renderBoard();
      advanceTurn(1);
      checkAllTilesOpened();
    });

    // Correct -> Open Mystery Gift!
    document.getElementById('ct-btn-correct').addEventListener('click', () => {
      clearChallengeTimer();
      SoundFX.correct();
      startMysteryReveal(tile);
    });

    openModal('ct-question-modal');
    fitQuestionModal();
    requestAnimationFrame(fitQuestionModal);
  }

  // =========================================================================
  // MYSTERY REVEAL STAGE
  // =========================================================================
  function startMysteryReveal(tile) {
    const qStage = document.getElementById('ct-question-stage');
    const rStage = document.getElementById('ct-reveal-stage');
    qStage.style.display = 'none';
    rStage.style.display = 'flex';

    // Drumroll / shaking gift box
    rStage.innerHTML = `
      <div class="ct-reveal-stage">
        <div class="ct-present-shake">🎁</div>
        <h2 class="ct-reveal-title">Opening Tile ${tile.coord}...</h2>
      </div>
    `;

    setTimeout(() => {
      showRewardOutcome(tile);
    }, 620);
  }

  function showRewardOutcome(tile) {
    const rStage = document.getElementById('ct-reveal-stage');
    const reward = tile.reward;
    const teamIdx = state.answeringTeamIndex;
    const team = state.teams[teamIdx];

    tile.opened = true;
    renderBoard();

    // Sound & visual flair
    if (reward.kind === 'blizzard') {
      SoundFX.blizzard();
      document.getElementById('ct-question-modal-box').classList.add('ct-blizzard-flash');
      setTimeout(() => {
        document.getElementById('ct-question-modal-box').classList.remove('ct-blizzard-flash');
      }, 600);
    } else {
      SoundFX.gift();
    }

    // Immediate automatic outcomes
    if (reward.kind === 'points') {
      adjustTeamScore(teamIdx, reward.points);
      renderSimpleReveal(rStage, reward, `${team.icon} ${team.name} now has ${team.score} pts!`);
      return;
    }

    if (reward.kind === 'double') {
      const gained = team.score > 0 ? team.score : 40;
      const label = team.score > 0 ? '×2!' : '+40';
      adjustTeamScore(teamIdx, gained, label);
      renderSimpleReveal(rStage, reward, `${team.icon} ${team.name} jumps to ${team.score} pts!`);
      return;
    }

    if (reward.kind === 'all_bonus') {
      state.teams.forEach((_, idx) => adjustTeamScore(idx, 15));
      renderSimpleReveal(rStage, reward, 'Every team got +15 points! 🎉');
      return;
    }

    // Interactive target-selection outcomes (blizzard, gift, swap, steal)
    let targetsHtml = `<div class="ct-target-grid">`;
    state.teams.forEach((other, idx) => {
      if (idx === teamIdx) return;
      targetsHtml += `
        <button type="button" class="ct-target-btn" data-target-idx="${idx}">
          <span style="font-size:1.5rem;">${other.icon}</span>
          <span>${escapeHtml(other.name)}</span>
          <span class="ct-target-score">${other.score} pts</span>
        </button>
      `;
    });
    targetsHtml += `</div>`;

    const extraBtn =
      reward.kind === 'swap'
        ? `<button type="button" class="ct-action-btn secondary" id="ct-btn-keep-score">🙅 Keep My Score (${team.score} pts)</button>`
        : '';

    rStage.innerHTML = `
      <div class="ct-reveal-stage">
        <div class="ct-reveal-icon">${reward.icon}</div>
        <h2 class="ct-reveal-title">${escapeHtml(reward.title)}</h2>
        <p class="ct-reveal-desc">${escapeHtml(reward.desc)}</p>
        <p class="ct-reveal-ja ct-ja-only">${escapeHtml(reward.ja)}</p>
        ${targetsHtml}
        <div style="margin-top:0.75rem;">${extraBtn}</div>
      </div>
    `;

    rStage.querySelectorAll('[data-target-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetIdx = parseInt(btn.dataset.targetIdx, 10);
        const targetTeam = state.teams[targetIdx];

        if (reward.kind === 'blizzard') {
          SoundFX.blizzard();
          const lost = Math.ceil(targetTeam.score / 2 / 5) * 5;
          const actualLost = Math.min(targetTeam.score, lost);
          adjustTeamScore(targetIdx, -actualLost, actualLost > 0 ? `-${actualLost}` : '❄️ 0');
          renderSimpleReveal(
            rStage,
            reward,
            `❄️ Brrr! ${targetTeam.icon} ${targetTeam.name} lost ${actualLost} pts (now ${targetTeam.score} pts)!`
          );
        } else if (reward.kind === 'gift') {
          SoundFX.correct();
          adjustTeamScore(teamIdx, 20);
          adjustTeamScore(targetIdx, 10);
          renderSimpleReveal(
            rStage,
            reward,
            `🎁 ${team.icon} ${team.name} (+20) & ${targetTeam.icon} ${targetTeam.name} (+10)!`
          );
        } else if (reward.kind === 'swap') {
          SoundFX.gift();
          const myOld = team.score;
          const theirOld = targetTeam.score;
          team.score = theirOld;
          targetTeam.score = myOld;
          renderScoreboard();
          renderSimpleReveal(
            rStage,
            reward,
            `🔄 Swapped! ${team.icon} ${team.name} → ${team.score} pts, ${targetTeam.icon} ${targetTeam.name} → ${targetTeam.score} pts!`
          );
        } else if (reward.kind === 'steal') {
          SoundFX.gift();
          const stolen = Math.min(20, targetTeam.score);
          adjustTeamScore(targetIdx, -stolen);
          adjustTeamScore(teamIdx, stolen);
          renderSimpleReveal(
            rStage,
            reward,
            `🧤 ${team.icon} ${team.name} stole ${stolen} pts from ${targetTeam.icon} ${targetTeam.name}!`
          );
        }
      });
    });

    const keepBtn = document.getElementById('ct-btn-keep-score');
    if (keepBtn) {
      keepBtn.addEventListener('click', () => {
        SoundFX.click();
        finishTurnFromModal();
      });
    }
  }

  function renderSimpleReveal(container, reward, summaryText) {
    container.innerHTML = `
      <div class="ct-reveal-stage">
        <div class="ct-reveal-icon">${reward.icon}</div>
        <h2 class="ct-reveal-title">${escapeHtml(reward.title)}</h2>
        <p class="ct-reveal-desc">${escapeHtml(summaryText)}</p>
        <p class="ct-reveal-ja ct-ja-only">${escapeHtml(reward.ja)}</p>
        <div style="margin-top:1.1rem;">
          <button type="button" class="ct-action-btn primary" id="ct-btn-next-turn">Next Turn ➡</button>
        </div>
      </div>
    `;
    document.getElementById('ct-btn-next-turn').addEventListener('click', finishTurnFromModal);
  }

  function finishTurnFromModal() {
    SoundFX.click();
    closeModal('ct-question-modal');
    advanceTurn(1);
    checkAllTilesOpened();
  }

  function checkAllTilesOpened() {
    const remaining = state.tiles.filter((t) => !t.opened).length;
    if (remaining === 0) {
      setTimeout(() => showPodiumModal(), 450);
    }
  }

  // =========================================================================
  // PODIUM / MODALS / TOOLBAR
  // =========================================================================
  function showPodiumModal() {
    SoundFX.fanfare();
    const sorted = state.teams.slice().sort((a, b) => b.score - a.score);
    const medals = ['🥇', '🥈', '🥉'];
    let html = '';
    sorted.forEach((t, i) => {
      const rankClass = i === 0 ? 'rank-1' : i === 1 ? 'rank-2' : i === 2 ? 'rank-3' : '';
      const medal = medals[i] || `#${i + 1}`;
      html += `
        <div class="ct-podium-row ${rankClass}">
          <div>${medal} &nbsp; ${t.icon} <strong>${escapeHtml(t.name)}</strong></div>
          <div style="color:var(--ct-gold);font-weight:bold;">${t.score} pts</div>
        </div>
      `;
    });
    document.getElementById('ct-podium-list').innerHTML = html;
    openModal('ct-podium-modal');
  }

  function openModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.add('open');
  }

  function closeModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.remove('open');
  }

  function toggleJapanese() {
    state.showJapanese = !state.showJapanese;
    syncToolbarState();
    fitQuestionModal();
  }

  function syncToolbarState() {
    document.body.classList.toggle('ct-ja-on', state.showJapanese);
    const jaBtn = document.getElementById('ct-tb-ja');
    if (jaBtn) {
      jaBtn.classList.toggle('active', state.showJapanese);
      jaBtn.textContent = state.showJapanese ? '🇯🇵 日本語 ON' : '🇯🇵 JP OFF';
    }
    const modalJaBtn = document.getElementById('ct-modal-ja-toggle');
    if (modalJaBtn) {
      modalJaBtn.classList.toggle('active', state.showJapanese);
      modalJaBtn.textContent = state.showJapanese ? '🇯🇵 日本語 ON' : '🇯🇵 JP OFF';
    }
    const sndBtn = document.getElementById('ct-tb-sound');
    if (sndBtn) {
      sndBtn.classList.toggle('active', SoundFX.enabled);
      sndBtn.textContent = SoundFX.enabled ? '🔊 Sound' : '🔇 Muted';
    }
    const snowBtn = document.getElementById('ct-tb-snow');
    if (snowBtn) {
      snowBtn.classList.toggle('active', state.snowEnabled);
    }
    const snowLayer = document.getElementById('ct-snow-layer');
    if (snowLayer) {
      snowLayer.classList.toggle('hidden', !state.snowEnabled);
    }
  }

  function bindToolbarEvents() {
    document.getElementById('ct-turn-prev').addEventListener('click', () => {
      SoundFX.click();
      advanceTurn(-1);
    });
    document.getElementById('ct-turn-next').addEventListener('click', () => {
      SoundFX.click();
      advanceTurn(1);
    });

    document.getElementById('ct-tb-ja').addEventListener('click', () => {
      SoundFX.click();
      toggleJapanese();
    });

    document.getElementById('ct-tb-sound').addEventListener('click', () => {
      SoundFX.enabled = !SoundFX.enabled;
      if (SoundFX.enabled) SoundFX.click();
      syncToolbarState();
    });

    document.getElementById('ct-tb-snow').addEventListener('click', () => {
      SoundFX.click();
      state.snowEnabled = !state.snowEnabled;
      syncToolbarState();
    });

    document.getElementById('ct-tb-rules').addEventListener('click', () => {
      SoundFX.click();
      openModal('ct-rules-modal');
    });

    document.getElementById('ct-tb-podium').addEventListener('click', () => {
      showPodiumModal();
    });

    document.getElementById('ct-tb-reset').addEventListener('click', () => {
      if (confirm('Return to setup and start a new game?')) {
        clearChallengeTimer();
        document.getElementById('ct-game-screen').classList.remove('active');
        document.getElementById('ct-setup-screen').classList.add('active');
      }
    });

    // Close Rules / Podium modals
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        SoundFX.click();
        closeModal(btn.dataset.closeModal);
      });
    });

    document.getElementById('ct-btn-play-again').addEventListener('click', () => {
      closeModal('ct-podium-modal');
      document.getElementById('ct-game-screen').classList.remove('active');
      document.getElementById('ct-setup-screen').classList.add('active');
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
      if (e.key === 'j' || e.key === 'J') {
        toggleJapanese();
      } else if (e.key === 'Escape') {
        closeModal('ct-rules-modal');
        closeModal('ct-podium-modal');
      }
    });

    window.addEventListener('resize', fitQuestionModal);
  }

  // =========================================================================
  // INIT
  // =========================================================================
  document.addEventListener('DOMContentLoaded', () => {
    initSnowfall();
    renderTeamInputs();
    bindSetupEvents();
    bindToolbarEvents();
    syncToolbarState();
  });
})();
