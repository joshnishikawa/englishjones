/**
 * lobby/multiplayer/choose.js — "Choose" cooperative multiplayer activity (client)
 * ──────────────────────────────────────────────────────────────────────────────
 * Flow:
 *   1. mount() emits 'choose/playerready'. Server sends 'choose/setup' with LT catalog.
 *   2. Host taps any LT topic picture tile -> starts immediately ('choose/start').
 *   3. All players' pawns + names stay visible in #choose-players-stage:
 *      - Host gets a 💭 think bubble during setup.
 *      - Active chooser gets a 💭 think bubble while picking.
 *      - On the active chooser's screen, teammates' pawns hop and cheer!
 *   4. Chooser picks an image by tapping OR speaking (+1 Speech Bonus).
 *   5. Guessers see the chosen image and all words from the deck.
 *      - Wrong taps are private (only that guesser sees it shake & fade) and they keep trying.
 *      - Correct tap earns +2 on 1st try or +1 on retry toward the shared Group Goal.
 *   6. When Group Goal is reached, everyone gets the Cheers! celebration screen.
 *      Host taps any topic tile to play again immediately.
 */
(function() {
  let selectedWord = null;
  let deckItems = [];
  let remainingItems = [];
  let rosterPlayers = [];
  let currentMode = 'setup'; // 'setup' | 'choosing' | 'guessing' | 'celebrating'
  let chooserNumber = null;
  let hasSolvedRound = false;
  let isSoloMode = false;
  let currentPlayer = null;
  let currentRoom = null;
  let currentSocket = null;
  let isHostPlayer = false;
  let catalogData = { LT: [] };
  let selectedTheme = 'fruit';
  let toastTimer = null;
  let recognition = null;
  let speechSupported = false;
  let isListening = false;
  let listenersAttached = false;

  const defaultI18n = {
    random: 'Random',
    loading: 'Loading Choose...',
    hostPicking: '{name} is picking a topic...',
    yourTurnSpeech: 'Your turn! Tap a picture, or tap Speak for +1 bonus.',
    yourTurnTap: 'Your turn! Tap a picture for your teammates.',
    choosingObject: '{name} is choosing a picture...',
    listening: 'Listening... say one of the words!',
    heard: 'Heard: {text}',
    notRecognized: 'Not recognized — try speaking again or tap a picture.',
    speechBonusToast: '🎤 +1 Speech Bonus!',
    spokenSelected: 'Spoken! (+1 bonus)',
    selected: 'Selected!',
    waitingTeammates: 'Waiting for teammates to match the word...',
    pickMatchingWord: 'Pick the word that matches the picture!',
    tryAgain: 'Not that one — try again!',
    firstTryReward: '⭐ First try! +{points} for the group!',
    retryReward: '✨ Got it! +{points} for the group!',
    niceWaiting: 'Nice! Waiting for teammates...',
    teammatesMatched: 'Teammates matched: {solved} / {expected}',
    answer: 'Answer: {word}',
    cheersSummary: 'Your group reached {score} / {goal} points together!',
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

  function getHostName() {
    const host = rosterPlayers.find(function(p) { return p && p.isHost; }) || rosterPlayers[0];
    return host && host.id ? host.id : t('theHost');
  }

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

    const list = rosterPlayers.length > 0
      ? rosterPlayers
      : (currentRoom && Array.isArray(currentRoom.players) ? currentRoom.players : []);

    const localIsChooser = isChooser();
    const cheerIcons = ['🙌', '📣', '✨', '🎉'];

    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      const safeColor = sanitizeColor(p.color);
      const safeName = escapeHtml(p.id || ('Player ' + (p.number || i + 1)));
      const isSetupHost = currentMode === 'setup' && (Boolean(p.isHost) || (!list.some(function(x) { return x.isHost; }) && i === 0));
      const isActive = isSetupHost || ((currentMode === 'choosing' || currentMode === 'guessing') &&
        Number(p.number) === Number(chooserNumber));

      let bubbleHtml = '';
      let shouldHop = false;

      if (currentMode === 'celebrating') {
        shouldHop = true;
        bubbleHtml = '<div class="choose-pawn-bubble choose-cheer-bubble">' + cheerIcons[i % cheerIcons.length] + '</div>';
      } else if (currentMode === 'setup') {
        if (isSetupHost) {
          bubbleHtml = '<div class="choose-pawn-bubble choose-think-bubble">💭</div>';
        }
      } else if (currentMode === 'choosing') {
        if (isActive) {
          bubbleHtml = '<div class="choose-pawn-bubble choose-think-bubble">💭</div>';
        } else if (localIsChooser) {
          shouldHop = true;
          bubbleHtml = '<div class="choose-pawn-bubble choose-cheer-bubble">' + cheerIcons[i % cheerIcons.length] + '</div>';
        }
      } else if (currentMode === 'guessing') {
        if (!isActive && localIsChooser && !isSoloMode) {
          shouldHop = true;
          bubbleHtml = '<div class="choose-pawn-bubble choose-cheer-bubble">' + (p.solved ? '🙌' : '📣') + '</div>';
        } else if (!isActive && p.solved) {
          bubbleHtml = '<div class="choose-pawn-bubble">✨</div>';
        }
      }

      const cardClasses = [
        'choose-pawn-card',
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
    }
  }

  function shuffleArray(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  }

  function resolveImageUrl(imagePath) {
    if (!imagePath) return '';
    if (imagePath.startsWith('/') || imagePath.startsWith('http')) return imagePath;
    return '/image/LT/' + imagePath;
  }

  function getImageForWord(word) {
    for (let i = 0; i < deckItems.length; i++) {
      if (deckItems[i].word === word) return deckItems[i].image;
    }
    for (let i = 0; i < remainingItems.length; i++) {
      if (remainingItems[i].word === word) return remainingItems[i].image;
    }
    return null;
  }

  function findRecognizedWord(transcript) {
    const spoken = normalize(transcript);
    if (!spoken) return null;

    const exact = remainingItems.find((item) => normalize(item.word) === spoken);
    if (exact) return exact.word;

    const included = remainingItems.find((item) => {
      const w = normalize(item.word);
      return spoken.includes(w) || w.includes(spoken);
    });
    return included ? included.word : null;
  }

  function formatThemeLabel(theme) {
    if (theme === '__random__') return t('random');
    if (i18n && i18n.themes && i18n.themes[theme]) {
      return i18n.themes[theme];
    }
    return String(theme || '').replace(/_/g, ' ');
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

  /* ── UI helpers ── */
  function setStatus(text) {
    $('#choose-status').text(text || '');
  }

  function showToast(text, toneClass) {
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    const $toast = $('#choose-bonus-toast');
    $toast
      .removeClass('text-success text-primary text-warning text-danger')
      .addClass(toneClass || 'text-success')
      .text(text || '');

    if (text) {
      toastTimer = setTimeout(function() {
        $toast.text('');
        toastTimer = null;
      }, 2200);
    }
  }

  function updateGoalBar(score, goal) {
    const safeGoal = Math.max(1, Number(goal) || 1);
    const safeScore = Math.max(0, Number(score) || 0);
    const pct = Math.min(100, Math.round((safeScore / safeGoal) * 100));
    $('#choose-goal-header').removeClass('d-none');
    $('#choose-goal-text').text(safeScore + ' / ' + safeGoal);
    $('#choose-goal-fill')
      .css('width', pct + '%')
      .attr('aria-valuenow', pct)
      .text(pct >= 18 ? pct + '%' : '');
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
      const $tile = $(
        '<button type="button" class="choose-theme-tile" data-theme="' + escapeHtml(entry.theme) + '" title="' + label + '">' +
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
    if (!isChooser()) return;
    if (selectedWord) return;
    if (!speechSupported || !recognition) return;
    if (isListening) return;

    isListening = true;
    setSpeakButtonState(true, t('listening'));
    recognition.start();
  }

  function stopListening() {
    isListening = false;
    if (recognition) {
      recognition.stop();
    }
    setSpeakButtonState(speechSupported && !selectedWord, '');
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
      shouldRestart: () => isListening && isChooser() && !selectedWord,
      onStatusChange: (status) => {
        if (status === 'stopped' || status === 'error') {
          isListening = false;
          setSpeakButtonState(speechSupported && !selectedWord, '');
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
    if (!speechSupported) {
      $('#choose-speech-controls').addClass('d-none');
    } else {
      $('#choose-speech-controls').removeClass('d-none');
    }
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

  /* ── Panel switching ── */
  function showOnlyPanel(panelId) {
    $('#choose-setup-panel, #choose-chooser-panel, #choose-guesser-panel, #choose-celebrate-panel').addClass('d-none');
    if (panelId) {
      $(panelId).removeClass('d-none');
    }
  }

  function renderSetup(data) {
    stopListening();
    if (data.catalog) catalogData = data.catalog;
    if (data.theme) selectedTheme = data.theme;

    $('#choose-goal-header').addClass('d-none');
    renderPlayersStage(data.players, 'setup');

    if (isHostPlayer) {
      showOnlyPanel('#choose-setup-panel');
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
      showOnlyPanel(null);
      setStatus(t('hostPicking', { name: getHostName() }));
    }
  }

  function renderBoard() {
    const $images = $('#choose-images');
    const $words = $('#choose-words');

    $images.empty();
    $words.empty();
    $('#choose-selected-preview').addClass('d-none').attr('src', '');

    for (let i = 0; i < remainingItems.length; i++) {
      const item = remainingItems[i];
      const imgUrl = resolveImageUrl(item.image);

      const img = $('<img>', {
        src: imgUrl,
        class: 'img-fluid choose-thumb',
        alt: item.word,
      });

      img.on('error', function() {
        if (typeof altOnly === 'function') altOnly(this);
      });

      img.on('click', function() {
        if (!isChooser() || selectedWord) return;
        stopListening();
        currentSocket.emit('choose/selectimg', {
          roomname: currentPlayer.roomname,
          word: item.word,
          via: 'tap',
        });
      });

      $images.append(img);
    }

    const shuffledWords = shuffleArray(deckItems);
    for (let i = 0; i < shuffledWords.length; i++) {
      const item = shuffledWords[i];
      const wordBtn = $('<button>', {
        type: 'button',
        class: 'choose-word',
        'data-word': item.word,
        text: item.word,
      });

      wordBtn.on('click', function() {
        if (!isSoloMode && isChooser()) return;
        if (!selectedWord || hasSolvedRound) return;
        if ($(this).hasClass('choose-word-wrong-tried')) return;

        currentSocket.emit('choose/selectword', {
          roomname: currentPlayer.roomname,
          word: item.word,
        });
      });

      $words.append(wordBtn);
    }

    renderPlayersStage(rosterPlayers, 'choosing');

    if (isChooser()) {
      showOnlyPanel('#choose-chooser-panel');
      if (speechSupported) {
        $('#choose-speech-controls').removeClass('d-none');
        setSpeakButtonState(true, '');
        setStatus(t('yourTurnSpeech'));
      } else {
        $('#choose-speech-controls').addClass('d-none');
        setStatus(t('yourTurnTap'));
      }
    } else {
      stopListening();
      showOnlyPanel('#choose-guesser-panel');
      $('#choose-words .choose-word').addClass('choose-word-disabled');
      setStatus(t('choosingObject', { name: getActiveChooserName() }));
    }
  }

  function showSelectedImage(data) {
    selectedWord = data.word;
    const imageUrl = resolveImageUrl(data.image || getImageForWord(data.word));
    stopListening();

    if (data.groupGoal) {
      updateGoalBar(data.groupScore, data.groupGoal);
    }

    if (data.speechBonus) {
      showToast(t('speechBonusToast'), 'text-primary');
    }

    renderPlayersStage(data.players, 'guessing');

    if (isChooser() && !isSoloMode) {
      $('#choose-images img').hide();
      $('#choose-images img')
        .filter(function() {
          return $(this).attr('alt') === data.word;
        })
        .addClass('choose-thumb-selected')
        .show();
      setSpeakButtonState(false, data.speechBonus ? t('spokenSelected') : t('selected'));
      setStatus(t('waitingTeammates'));
    } else {
      showOnlyPanel('#choose-guesser-panel');
      if (imageUrl) {
        $('#choose-selected-preview').attr('src', imageUrl).removeClass('d-none');
      }
      $('#choose-words .choose-word').removeClass('choose-word-disabled choose-word-wrong-tried choose-word-correct');
      setStatus(t('pickMatchingWord'));
    }
  }

  function renderCelebration(data) {
    stopListening();
    if (data.catalog) catalogData = data.catalog;
    if (data.selectedTheme || data.theme) selectedTheme = data.selectedTheme || data.theme;

    updateGoalBar(data.groupScore, data.groupGoal);
    renderPlayersStage(data.players, 'celebrating');
    showOnlyPanel('#choose-celebrate-panel');
    setStatus('');
    $('#choose-celebrate-summary').text(
      t('cheersSummary', { score: data.groupScore, goal: data.groupGoal })
    );

    if (isHostPlayer) {
      $('#choose-replay-host').removeClass('d-none');
      $('#choose-replay-guest').addClass('d-none');
      renderThemeTileGrid($('#choose-replay-theme-grid'), function(theme) {
        selectedTheme = theme;
        currentSocket.emit('choose/playagain', {
          roomname: currentPlayer.roomname,
          book: 'LT',
          theme: selectedTheme,
        });
      });
    } else {
      $('#choose-replay-host').addClass('d-none');
      $('#choose-replay-guest').removeClass('d-none');
    }

    launchConfetti();
    playCelebrateFanfare();
  }

  function teardown(socket) {
    stopListening();
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    if (recognition) {
      recognition.destroy();
      recognition = null;
    }
    $('#choose-listen-btn, #choose-stop-btn').off('click');

    if (!listenersAttached || !socket) return;
    if (currentPlayer && currentPlayer.roomname) {
      socket.emit('choose/leave', { roomname: currentPlayer.roomname });
    }
    socket.off('choose/setup');
    socket.off('choose/players');
    socket.off('choose/roundstart');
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

    deckItems = [];
    remainingItems = [];
    rosterPlayers = (room && Array.isArray(room.players)) ? room.players.slice() : [];
    currentMode = 'setup';
    chooserNumber = null;
    selectedWord = null;
    hasSolvedRound = false;
    isSoloMode = false;
    speechSupported = false;
    recognition = null;
    isListening = false;

    $('#choose-images').empty();
    $('#choose-words').empty();
    $('#choose-heard').text('');
    $('#choose-bonus-toast').text('');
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
      deckItems = data.deck || data.items || [];
      remainingItems = data.items || deckItems;
      if (Array.isArray(data.players)) rosterPlayers = data.players;
      chooserNumber = data.chooserNumber;
      isSoloMode = Boolean(data.isSolo);
      selectedWord = null;
      hasSolvedRound = false;

      if (data.theme) {
        $('#choose-theme-badge').text(formatThemeLabel(data.theme));
      }
      updateGoalBar(data.groupScore || 0, data.groupGoal || 1);
      renderBoard();
    });

    socket.on('choose/imageselected', function(data) {
      showSelectedImage(data);
    });

    // Private wrong-guess feedback (only sent to this socket)
    socket.on('choose/wrong', function(data) {
      if (!data || !data.word) return;
      const $btn = $('#choose-words .choose-word').filter(function() {
        return $(this).attr('data-word') === data.word;
      });
      $btn.addClass('choose-word-wrong-tried choose-word-shake');
      setTimeout(function() {
        $btn.removeClass('choose-word-shake');
      }, 380);
      setStatus(t('tryAgain'));
    });

    // Private correct-guess reward
    socket.on('choose/correct', function(data) {
      hasSolvedRound = true;
      playCorrectChime();
      const $btn = $('#choose-words .choose-word').filter(function() {
        return $(this).attr('data-word') === data.word;
      });
      $btn.addClass('choose-word-correct');
      $('#choose-words .choose-word').not($btn).addClass('choose-word-disabled');

      const msg = data.firstTry
        ? t('firstTryReward', { points: data.points })
        : t('retryReward', { points: data.points });
      showToast(msg, 'text-success');
      setStatus(t('niceWaiting'));
    });

    // Shared group progress (no individual scores or mistakes)
    socket.on('choose/progress', function(data) {
      updateGoalBar(data.groupScore, data.groupGoal);
      renderPlayersStage(data.players, 'guessing');
      if (isChooser() && !isSoloMode) {
        setStatus(t('teammatesMatched', { solved: data.solvedCount, expected: data.expectedCount }));
      }
    });

    socket.on('choose/roundend', function(data) {
      updateGoalBar(data.groupScore, data.groupGoal);
      renderPlayersStage(data.players, 'guessing');
      $('#choose-words .choose-word').filter(function() {
        return $(this).attr('data-word') === data.correctWord;
      }).addClass('choose-word-correct');
      setStatus(t('answer', { word: data.correctWord }));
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
