/**
 * lobby/multiplayer/choose.js — "Choose" Bingo multiplayer activity (client)
 * ──────────────────────────────────────────────────────────────────────────
 * Flow:
 *   1. mount() emits 'choose/playerready'. Server sends 'choose/setup' with LT catalog.
 *   2. Host taps any LT topic picture tile -> starts immediately ('choose/start').
 *   3. Each player gets a 3x3 grid of 9 images in a random configuration.
 *   4. On their turn, the active player taps one of their uncircled images (or speaks it):
 *      - A circle immediately appears on that image on their board.
 *      - The word for that image appears on other players' screens.
 *   5. Other players tap the matching image on their own 3x3 grid to get a circle.
 *      - Wrong taps shake privately and they can try again.
 *   6. Players take turns choosing an image. First player with 3 circles in a row wins!
 */
(function() {
  let boardItems = [];
  let markedCells = [];
  let calledWords = [];
  let disabledWords = [];
  let gridDim = 3;
  let winningLine = null;
  let selectedWord = null;
  let rosterPlayers = [];
  let currentMode = 'setup'; // 'setup' | 'choosing' | 'guessing' | 'celebrating'
  let pickerNumber = null;
  let chooserNumber = null;
  let hasSolvedRound = false;
  let isSoloMode = false;
  let currentPlayer = null;
  let currentRoom = null;
  let currentSocket = null;
  let isHostPlayer = false;
  let catalogData = { LT: [] };
  let selectedTheme = 'fruit';
  let recognition = null;
  let speechSupported = false;
  let isListening = false;
  let listenersAttached = false;

  const defaultI18n = {
    random: 'Random',
    loading: 'Loading Choose...',
    bingoRule: '3 in a row to win!',
    hostPicking: '{name} is picking a topic...',
    yourTurnTap: 'Your turn! Tap a picture.',
    choosingObject: '{name} is choosing a picture...',
    listening: 'Listening... say one of the words!',
    heard: 'Heard: {text}',
    notRecognized: 'Not recognized — try speaking again or tap a picture.',
    waitingTeammates: 'Waiting for other players to tap it...',
    pickMatchingPicture: 'Tap the matching picture!',
    tryAgain: 'Not that one — try again!',
    niceWaiting: 'Nice! Waiting for other players...',
    teammatesMatched: 'Players matched: {solved} / {expected}',
    bingoWinner: '{name} got 3 in a row!',
    theHost: 'The host',
    yourTeammate: 'Your teammate',
    themes: {},
  };
  let i18n = Object.assign({}, defaultI18n);

  function loadI18n() {
    i18n = Object.assign({}, defaultI18n, { themes: {} });
    try {
      const el = document.getElementById('chooseI18nData');
      if (el && el.textContent) {
        const parsed = JSON.parse(el.textContent);
        if (parsed && typeof parsed === 'object') {
          i18n = Object.assign({}, defaultI18n, parsed);
          i18n.themes = (parsed.themes && typeof parsed.themes === 'object') ? parsed.themes : {};
        }
      }
    } catch (e) {
      // Keep English defaults
    }
  }

  function t(key, vars) {
    let str = (i18n && i18n[key]) || defaultI18n[key] || key;
    if (vars && typeof vars === 'object') {
      Object.keys(vars).forEach(function(k) {
        str = str.replace(new RegExp('\\{' + k + '\\}', 'g'), String(vars[k]));
      });
    }
    return str;
  }

  function isChooser() {
    if (!currentPlayer) return false;
    return Number(currentPlayer.number) === Number(chooserNumber);
  }

  function normalize(text) {
    return (text || '').toLowerCase().replace(/[^a-z\s]/g, '').trim();
  }

  function escapeHtml(str) {
    if (typeof str !== 'string') return '';
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sanitizeColor(color) {
    if (!color || typeof color !== 'string') return '#0d6efd';
    const trimmed = color.trim();
    if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
      return '#' + trimmed[1] + trimmed[1] + trimmed[2] + trimmed[2] + trimmed[3] + trimmed[3];
    }
    return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed : '#0d6efd';
  }

  function getActiveChooserName() {
    const active = rosterPlayers.find(function(p) {
      return Number(p.number) === Number(chooserNumber);
    });
    return active && active.id ? active.id : t('yourTeammate');
  }

  function isPicker() {
    if (!currentPlayer) return false;
    if (pickerNumber !== null && pickerNumber !== undefined) {
      return Number(currentPlayer.number) === Number(pickerNumber);
    }
    return isHostPlayer;
  }

  function getPickerName() {
    if (pickerNumber !== null && pickerNumber !== undefined) {
      const picker = rosterPlayers.find(function(p) {
        return p && Number(p.number) === Number(pickerNumber);
      });
      if (picker && picker.id) return picker.id;
    }
    return getHostName();
  }

  function getHostName() {
    const host = rosterPlayers.find(function(p) { return p && p.isHost; }) || rosterPlayers[0];
    return host && host.id ? host.id : t('theHost');
  }

  function resolveImageUrl(imagePath) {
    if (!imagePath) return '';
    if (imagePath.startsWith('/') || imagePath.startsWith('http')) return imagePath;
    return '/image/LT/' + imagePath;
  }

  function formatThemeLabel(theme) {
    if (theme === '__random__') return t('random');
    if (i18n && i18n.themes && i18n.themes[theme]) {
      return i18n.themes[theme];
    }
    return String(theme || '').replace(/_/g, ' ');
  }

  function findRecognizedWord(transcript) {
    const spoken = normalize(transcript);
    if (!spoken) return null;

    const available = boardItems.filter(function(item, idx) {
      if (isSoloMode) {
        return !markedCells[idx] && calledWords.indexOf(item.word) === -1;
      }
      return disabledWords.indexOf(item.word) === -1;
    });

    const exact = available.find(function(item) { return normalize(item.word) === spoken; });
    if (exact) return exact.word;

    const included = available.find(function(item) {
      const w = normalize(item.word);
      return spoken.includes(w) || w.includes(spoken);
    });
    return included ? included.word : null;
  }

  /* ── Audio feedback (gentle Web Audio tones, safe no-op if unavailable) ── */
  function playTone(notes) {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      let start = ctx.currentTime;
      notes.forEach(function(n) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = n.type || 'triangle';
        osc.frequency.setValueAtTime(n.freq, start);
        gain.gain.setValueAtTime(0.08, start);
        gain.gain.exponentialRampToValueAtTime(0.001, start + n.dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + n.dur);
        start += n.gap || n.dur;
      });
    } catch (e) {
      // Ignore audio restrictions
    }
  }

  function playCorrectChime() {
    playTone([
      { freq: 523.25, dur: 0.11, gap: 0.09 },
      { freq: 659.25, dur: 0.16, gap: 0.12 },
    ]);
  }

  function playCelebrateFanfare() {
    playTone([
      { freq: 523.25, dur: 0.12, gap: 0.1 },
      { freq: 659.25, dur: 0.12, gap: 0.1 },
      { freq: 783.99, dur: 0.12, gap: 0.1 },
      { freq: 1046.5, dur: 0.35, gap: 0.3 },
    ]);
  }

  /* ── Players Pawn Stage ── */
  function renderPlayersStage(players, mode) {
    if (Array.isArray(players) && players.length > 0) {
      rosterPlayers = players;
    }
    if (mode) {
      currentMode = mode;
    }

    const $stage = $('#choose-players-stage');
    if (!$stage.length) return;
    $stage.empty();

    const rawList = rosterPlayers.length > 0
      ? rosterPlayers
      : (currentRoom && Array.isArray(currentRoom.players) ? currentRoom.players : []);

    // Pin the local player's pawn to the top of the left sidebar
    const myNum = currentPlayer ? Number(currentPlayer.number) : null;
    const list = rawList.slice().sort(function(a, b) {
      const aMe = myNum !== null && Number(a.number) === myNum ? 0 : 1;
      const bMe = myNum !== null && Number(b.number) === myNum ? 0 : 1;
      return aMe - bMe;
    });

    const cheerIcons = ['🙌', '🎉', '✨', '🌟'];

    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      const safeColor = sanitizeColor(p.color);
      const safeName = escapeHtml(p.id || ('Player ' + (p.number || i + 1)));
      const isMe = myNum !== null && Number(p.number) === myNum;
      const isSetupPicker = currentMode === 'setup' && (
        (pickerNumber !== null && pickerNumber !== undefined)
          ? Number(p.number) === Number(pickerNumber)
          : (Boolean(p.isHost) || (!list.some(function(x) { return x.isHost; }) && i === 0))
      );
      const isActive = isSetupPicker || ((currentMode === 'choosing' || currentMode === 'guessing') &&
        Number(p.number) === Number(chooserNumber));

      let bubbleHtml = '';
      let shouldHop = false;

      if (currentMode === 'celebrating') {
        shouldHop = true;
        bubbleHtml = '<div class="choose-pawn-bubble choose-cheer-bubble">' + cheerIcons[i % cheerIcons.length] + '</div>';
      } else if (currentMode === 'setup') {
        if (isSetupPicker) {
          bubbleHtml = '<div class="choose-pawn-bubble choose-think-bubble">' + (isMe ? '👆' : '💭') + '</div>';
        }
      } else if (currentMode === 'choosing') {
        if (isActive) {
          bubbleHtml = '<div class="choose-pawn-bubble choose-think-bubble">' + (isMe ? '👆' : '💭') + '</div>';
        }
      } else if (currentMode === 'guessing') {
        if (!isActive && p.solved) {
          bubbleHtml = '<div class="choose-pawn-bubble">⭕</div>';
        }
      }

      const cardClasses = [
        'choose-pawn-card',
        isMe ? 'choose-pawn-card-me' : '',
        isActive ? 'choose-pawn-card-active' : '',
        shouldHop ? 'choose-pawn-hop' : '',
      ].filter(Boolean).join(' ');

      const delayStyle = shouldHop ? ' style="animation-delay: ' + ((i % 4) * 0.14).toFixed(2) + 's;"' : '';
      const pawnHtml = typeof window.getPawn === 'function' ? window.getPawn(safeColor) : '';

      const $card = $(
        '<div class="' + cardClasses + '">' +
          bubbleHtml +
          '<div class="choose-pawn-svg-wrap"' + delayStyle + '>' + pawnHtml + '</div>' +
          '<div class="choose-pawn-name" style="color:' + safeColor + ';">' + safeName + '</div>' +
        '</div>'
      );

      $stage.append($card);

      if (isMe && list.length > 1) {
        $stage.append('<div class="choose-pawn-divider" aria-hidden="true"></div>');
      }
    }
  }

  /* ── UI helpers ── */
  function setStatus(text, tone) {
    const $el = $('#choose-status');
    $el.removeClass('choose-status-your-turn choose-status-guess choose-status-waiting');
    if (tone === 'your-turn') {
      $el.addClass('choose-status-your-turn');
    } else if (tone === 'guess') {
      $el.addClass('choose-status-guess');
    } else if (tone === 'waiting') {
      $el.addClass('choose-status-waiting');
    }
    $el.text(text || '');
  }

  function getLtThemes() {
    return (catalogData && Array.isArray(catalogData.LT)) ? catalogData.LT : [];
  }

  function renderThemeTileGrid($container, onPick) {
    if (!$container || !$container.length) return;
    $container.empty();

    const themes = getLtThemes();
    const randomLabel = escapeHtml(t('random'));
    const $randomTile = $(
      '<button type="button" class="choose-theme-tile" data-theme="__random__" title="' + randomLabel + '">' +
        '<div class="choose-theme-tile-icon">🎲</div>' +
        '<div class="choose-theme-tile-label">' + randomLabel + '</div>' +
      '</button>'
    );
    $randomTile.on('click', function() {
      onPick('__random__');
    });
    $container.append($randomTile);

    for (let i = 0; i < themes.length; i++) {
      const entry = themes[i];
      const imgUrl = resolveImageUrl(entry.image);
      const label = escapeHtml(formatThemeLabel(entry.theme));
      const count = Number(entry.count) || 0;
      const countBadge = count > 0
        ? '<span class="choose-theme-tile-count' + (count >= 16 ? ' is-4x4' : '') + '">' + count + '</span>'
        : '';
      const $tile = $(
        '<button type="button" class="choose-theme-tile" data-theme="' + escapeHtml(entry.theme) + '" title="' + label + ' (' + count + ')">' +
          countBadge +
          '<img src="' + escapeHtml(imgUrl) + '" alt="' + label + '">' +
          '<div class="choose-theme-tile-label">' + label + '</div>' +
        '</button>'
      );
      $tile.on('click', function() {
        onPick(entry.theme);
      });
      $container.append($tile);
    }
  }

  function setSpeakButtonState(enabled, label) {
    const $listenBtn = $('#choose-listen-btn');
    const $stopBtn = $('#choose-stop-btn');

    if (isListening) {
      $listenBtn.addClass('mic-listening').prop('disabled', true);
      $stopBtn.removeClass('d-none').prop('disabled', false).addClass('btn-danger').removeClass('btn-secondary');
    } else {
      $listenBtn.removeClass('mic-listening').prop('disabled', !enabled);
      $stopBtn.addClass('d-none').prop('disabled', true).removeClass('btn-danger').addClass('btn-secondary');
    }

    if (label !== undefined && label !== null) {
      $('#choose-heard').text(label);
    }
  }

  /* ── Speech Recognition lifecycle ── */
  function beginListening() {
    if (!isChooser() || selectedWord || currentMode !== 'choosing') return;
    if (!speechSupported || !recognition || isListening) return;

    isListening = true;
    setSpeakButtonState(true, t('listening'));
    recognition.start();
  }

  function stopListening() {
    isListening = false;
    if (recognition) {
      recognition.stop();
    }
    setSpeakButtonState(speechSupported && isChooser() && !selectedWord && currentMode === 'choosing', '');
  }

  function initializeSpeech() {
    if (typeof SpeechController !== 'function') {
      speechSupported = false;
      $('#choose-speech-controls').addClass('d-none');
      return;
    }

    recognition = new SpeechController({
      continuous: false,
      interimResults: false,
      maxAlternatives: 3,
      shouldRestart: () => isListening && isChooser() && !selectedWord && currentMode === 'choosing',
      onStatusChange: (status) => {
        if (status === 'stopped' || status === 'error') {
          isListening = false;
          setSpeakButtonState(speechSupported && isChooser() && !selectedWord && currentMode === 'choosing', '');
        }
      },
      onResult: (transcript, alternatives, rawAlternatives) => {
        let recognizedWord = null;
        let heardText = (rawAlternatives && rawAlternatives[0]) || transcript;

        const candidates = Array.isArray(rawAlternatives) && rawAlternatives.length ? rawAlternatives : [transcript];
        for (const raw of candidates) {
          recognizedWord = findRecognizedWord(raw);
          if (recognizedWord) {
            heardText = raw;
            break;
          }
        }

        $('#choose-heard').text(t('heard', { text: heardText }));
        if (!recognizedWord) {
          setStatus(t('notRecognized'));
          return true;
        }

        stopListening();
        currentSocket.emit('choose/selectimg', {
          roomname: currentPlayer.roomname,
          word: recognizedWord,
          via: 'speech',
        });
        return true;
      },
    });

    speechSupported = Boolean(recognition && recognition.isSupported);
  }

  function launchConfetti() {
    const $layer = $('#choose-confetti-layer');
    $layer.empty();
    const colors = ['#22c55e', '#3b82f6', '#f59e0b', '#ec4899', '#8b5cf6', '#ef4444'];
    for (let i = 0; i < 42; i++) {
      const left = Math.random() * 100;
      const delay = Math.random() * 0.9;
      const duration = 1.6 + Math.random() * 1.4;
      const color = colors[i % colors.length];
      const $piece = $('<div>', { class: 'choose-confetti-piece' }).css({
        left: left + '%',
        backgroundColor: color,
        animationDelay: delay + 's',
        animationDuration: duration + 's',
      });
      $layer.append($piece);
    }
  }

  /* ── Dynamic 3x3 / 4x4 Bingo Grid Rendering ── */
  function canTapCell(index, word) {
    if (currentMode === 'celebrating' || currentMode === 'setup') return false;

    if (currentMode === 'choosing') {
      if (!isChooser() || selectedWord) return false;
      if (isSoloMode) {
        return !markedCells[index] && calledWords.indexOf(word) === -1;
      }
      return disabledWords.indexOf(word) === -1;
    }
    if (currentMode === 'guessing') {
      if (markedCells[index]) return false;
      return !isChooser() && Boolean(selectedWord) && !hasSolvedRound;
    }
    return false;
  }

  function renderGrid() {
    const $grid = $('#choose-grid');
    $grid.empty();
    const dim = gridDim || Math.round(Math.sqrt(boardItems.length)) || 3;
    $grid.toggleClass('choose-grid-4x4', dim === 4);
    const isMyChooseTurn = currentMode === 'choosing' && isChooser() && !selectedWord;
    const isWaitingOnOthers =
      (currentMode === 'choosing' && !isChooser()) ||
      (currentMode === 'guessing' && (isChooser() || hasSolvedRound));
    $grid.toggleClass('choose-grid-your-turn', isMyChooseTurn);
    $grid.toggleClass('choose-grid-waiting', isWaitingOnOthers);

    for (let i = 0; i < boardItems.length; i++) {
      const item = boardItems[i];
      const isMarked = Boolean(markedCells[i]);
      const isWinCell = Array.isArray(winningLine) && winningLine.indexOf(i) !== -1;
      const interactive = canTapCell(i, item.word);

      const classes = [
        'choose-cell',
        isMarked ? 'choose-cell-marked' : '',
        isWinCell ? 'choose-cell-win' : '',
        (!interactive && !isMarked) ? 'choose-cell-disabled' : '',
      ].filter(Boolean).join(' ');

      const $cell = $('<button>', {
        type: 'button',
        class: classes,
        'data-index': i,
        'data-word': item.word,
        'aria-label': item.word,
      });

      const $img = $('<img>', {
        src: resolveImageUrl(item.image),
        alt: item.word,
      });
      $img.on('error', function() {
        if (typeof altOnly === 'function') altOnly(this);
      });
      $cell.append($img);

      if (isMarked) {
        $cell.append('<div class="choose-circle" aria-hidden="true"></div>');
      }

      $cell.on('click', function() {
        if (!canTapCell(i, item.word)) return;

        if (currentMode === 'choosing' && isChooser()) {
          stopListening();
          currentSocket.emit('choose/selectimg', {
            roomname: currentPlayer.roomname,
            word: item.word,
            via: 'tap',
          });
        } else if (currentMode === 'guessing' && !isChooser()) {
          currentSocket.emit('choose/selectword', {
            roomname: currentPlayer.roomname,
            word: item.word,
          });
        }
      });

      $grid.append($cell);
    }
  }

  function renderSetup(data) {
    stopListening();
    if (data.catalog) catalogData = data.catalog;
    if (data.theme) selectedTheme = data.theme;
    if (data.pickerNumber !== undefined && data.pickerNumber !== null) {
      pickerNumber = Number(data.pickerNumber);
    }

    $('#choose-topic-header').addClass('d-none');
    $('#choose-board-panel').addClass('d-none');
    $('#choose-celebrate-panel').addClass('d-none');
    $('#choose-word-wrap').addClass('d-none');
    renderPlayersStage(data.players, 'setup');

    if (isPicker()) {
      $('#choose-setup-panel').removeClass('d-none');
      setStatus('');
      renderThemeTileGrid($('#choose-theme-grid'), function(theme) {
        selectedTheme = theme;
        currentSocket.emit('choose/start', {
          roomname: currentPlayer.roomname,
          book: 'LT',
          theme: selectedTheme,
        });
      });
    } else {
      $('#choose-setup-panel').addClass('d-none');
      setStatus(t('hostPicking', { name: getPickerName() }), 'waiting');
    }
  }

  function renderTurnStart() {
    $('#choose-setup-panel').addClass('d-none');
    $('#choose-celebrate-panel').addClass('d-none');
    $('#choose-topic-header').removeClass('d-none');
    $('#choose-board-panel').removeClass('d-none');
    $('#choose-word-wrap').addClass('d-none');
    $('#choose-word-prompt').text('');

    renderPlayersStage(rosterPlayers, 'choosing');

    if (isChooser()) {
      if (speechSupported) {
        $('#choose-speech-controls').removeClass('d-none');
        setSpeakButtonState(true, '');
      } else {
        $('#choose-speech-controls').addClass('d-none');
      }
      setStatus('👆 ' + t('yourTurnTap'), 'your-turn');
    } else {
      stopListening();
      $('#choose-speech-controls').addClass('d-none');
      setStatus(t('choosingObject', { name: getActiveChooserName() }), 'waiting');
    }

    renderGrid();
  }

  function showSelectedWord(data) {
    selectedWord = data.word;
    if (calledWords.indexOf(data.word) === -1) {
      calledWords.push(data.word);
    }
    stopListening();
    $('#choose-speech-controls').addClass('d-none');

    renderPlayersStage(data.players, 'guessing');

    $('#choose-word-prompt').text(data.word);
    $('#choose-word-wrap').removeClass('d-none');

    if (isChooser()) {
      setStatus(t('waitingTeammates'), 'waiting');
    } else {
      const myIdx = boardItems.findIndex(function(item) { return item && item.word === data.word; });
      if (myIdx !== -1 && markedCells[myIdx]) {
        hasSolvedRound = true;
        setStatus(t('niceWaiting'), 'waiting');
      } else {
        setStatus('👀 ' + t('pickMatchingPicture'), 'guess');
      }
    }

    renderGrid();
  }

  function renderCelebration(data) {
    stopListening();
    if (data.catalog) catalogData = data.catalog;
    if (data.selectedTheme || data.theme) selectedTheme = data.selectedTheme || data.theme;

    const winner = data.winner || {};
    const isLocalWinner = currentPlayer && Number(winner.number) === Number(currentPlayer.number);
    winningLine = isLocalWinner && Array.isArray(winner.line) ? winner.line : null;

    renderPlayersStage(data.players, 'celebrating');
    $('#choose-setup-panel').addClass('d-none');
    $('#choose-speech-controls').addClass('d-none');
    $('#choose-word-wrap').addClass('d-none');
    $('#choose-celebrate-panel').removeClass('d-none');
    setStatus('');

    const winnerName = winner.id || ('Player ' + (winner.number || ''));
    const winLen = Array.isArray(winner.line) && winner.line.length ? winner.line.length : gridDim;
    $('#choose-celebrate-summary').text(
      t('bingoWinner', { name: winnerName }).replace(/3/g, String(winLen))
    );

    if (boardItems.length > 0) {
      $('#choose-board-panel').removeClass('d-none');
      renderGrid();
    }

    $('#choose-play-again-btn').prop('disabled', false).off('click').on('click', function() {
      $(this).prop('disabled', true);
      if (currentSocket && currentPlayer && currentPlayer.roomname) {
        currentSocket.emit('choose/requestreplay', {
          roomname: currentPlayer.roomname,
        });
      }
    });

    launchConfetti();
    playCelebrateFanfare();
  }

  function teardown(socket) {
    stopListening();
    if (recognition) {
      recognition.destroy();
      recognition = null;
    }
    $('#choose-listen-btn, #choose-stop-btn, #choose-play-again-btn').off('click');

    if (!listenersAttached || !socket) return;
    if (currentPlayer && currentPlayer.roomname) {
      socket.emit('choose/leave', { roomname: currentPlayer.roomname });
    }
    socket.off('choose/setup');
    socket.off('choose/players');
    socket.off('choose/roundstart');
    socket.off('choose/marked');
    socket.off('choose/imageselected');
    socket.off('choose/wrong');
    socket.off('choose/correct');
    socket.off('choose/progress');
    socket.off('choose/roundend');
    socket.off('choose/celebrate');
    listenersAttached = false;
  }

  function mount(options) {
    const socket = options.socket;
    const player = options.player;
    const room = options.room;

    teardown(socket);
    loadI18n();

    currentSocket = socket;
    currentPlayer = player;
    currentRoom = room;
    isHostPlayer = Boolean(
      options.isHost ||
      (room && room.hostId && player && player.id === room.hostId) ||
      (player && Number(player.number) === 1)
    );

    boardItems = [];
    markedCells = [];
    calledWords = [];
    disabledWords = [];
    gridDim = 3;
    winningLine = null;
    rosterPlayers = (room && Array.isArray(room.players)) ? room.players.slice() : [];
    currentMode = 'setup';
    pickerNumber = null;
    chooserNumber = null;
    selectedWord = null;
    hasSolvedRound = false;
    isSoloMode = false;
    speechSupported = false;
    recognition = null;
    isListening = false;

    $('#choose-grid').empty();
    $('#choose-heard').text('');
    $('#choose-word-prompt').text('');
    renderPlayersStage(rosterPlayers, 'setup');
    setStatus(t('loading'));

    initializeSpeech();

    $('#choose-listen-btn').off('click').on('click', function() {
      beginListening();
    });

    $('#choose-stop-btn').off('click').on('click', function() {
      stopListening();
    });

    /* ── Socket event handlers ── */
    socket.on('choose/setup', function(data) {
      renderSetup(data || {});
    });

    socket.on('choose/players', function(data) {
      if (!data) return;
      if (data.pickerNumber !== undefined && data.pickerNumber !== null) {
        pickerNumber = Number(data.pickerNumber);
      }
      if (data.chooserNumber !== undefined && data.chooserNumber !== null) {
        chooserNumber = data.chooserNumber;
      }
      if (data.isSolo !== undefined) {
        isSoloMode = Boolean(data.isSolo);
      }
      if (Array.isArray(data.players)) {
        renderPlayersStage(data.players, currentMode);
      }
    });

    socket.on('choose/roundstart', function(data) {
      boardItems = Array.isArray(data.board) ? data.board : [];
      markedCells = Array.isArray(data.marked) ? data.marked.slice() : Array(boardItems.length).fill(false);
      calledWords = Array.isArray(data.calledWords) ? data.calledWords.slice() : [];
      disabledWords = Array.isArray(data.disabledWords) ? data.disabledWords.slice() : [];
      gridDim = Number(data.gridDim) || Math.round(Math.sqrt(boardItems.length)) || 3;
      winningLine = null;
      if (Array.isArray(data.players)) rosterPlayers = data.players;
      chooserNumber = data.chooserNumber;
      isSoloMode = Boolean(data.isSolo);
      selectedWord = null;
      hasSolvedRound = false;

      if (data.theme) {
        $('#choose-theme-badge').text(formatThemeLabel(data.theme));
      }
      $('#choose-bingo-rule').text('🎯 ' + t('bingoRule').replace(/3/g, String(gridDim)));
      renderTurnStart();
    });

    // Chooser's own circle confirmation
    socket.on('choose/marked', function(data) {
      if (!data) return;
      if (Array.isArray(data.marked)) {
        markedCells = data.marked.slice();
      }
      playCorrectChime();
      renderGrid();
    });

    socket.on('choose/imageselected', function(data) {
      showSelectedWord(data);
    });

    // Private wrong-tap feedback
    socket.on('choose/wrong', function(data) {
      if (!data || data.index === undefined) return;
      const $cell = $('#choose-grid .choose-cell[data-index="' + data.index + '"]');
      $cell.addClass('choose-cell-shake');
      setTimeout(function() {
        $cell.removeClass('choose-cell-shake');
      }, 380);
      setStatus(t('tryAgain'));
    });

    // Private correct-tap circle confirmation
    socket.on('choose/correct', function(data) {
      hasSolvedRound = true;
      if (data && Array.isArray(data.marked)) {
        markedCells = data.marked.slice();
      }
      playCorrectChime();
      renderGrid();
      setStatus(t('niceWaiting'), 'waiting');
    });

    socket.on('choose/progress', function(data) {
      renderPlayersStage(data.players, 'guessing');
      if (isChooser() && !isSoloMode) {
        setStatus(t('teammatesMatched', { solved: data.solvedCount, expected: data.expectedCount }), 'waiting');
      }
    });

    socket.on('choose/roundend', function(data) {
      renderPlayersStage(data.players, 'guessing');
    });

    socket.on('choose/celebrate', function(data) {
      renderCelebration(data || {});
    });

    socket.emit('choose/playerready', {
      roomname: player.roomname,
      playerId: player.id,
      playerNumber: player.number,
      playerColor: player.color,
      isHost: isHostPlayer,
      totalPlayers: room && room.players ? room.players.length : 0,
    });

    listenersAttached = true;
  }

  window.multiplayerActivities = window.multiplayerActivities || {};
  window.multiplayerActivities.choose = {
    mount: mount,
    teardown: teardown,
  };
})();
