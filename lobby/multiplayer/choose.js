const vocabulary = require('../../public/vocabulary.js');

const MAX_WORDS_PER_GAME = 8;
const DEFAULT_BOOK = 'LT';
const DEFAULT_THEME = 'fruit';
const RANDOM_THEME = '__random__';
const ALLOWED_BOOKS = ['LT'];

// Build indexed LT theme catalog from public/vocabulary.js (with representative thumbnail image)
const itemsByBookTheme = { LT: new Map() };
const catalogSummary = { LT: [] };

(function buildCatalog() {
  for (const entry of vocabulary) {
    if (!entry || !ALLOWED_BOOKS.includes(entry.book)) continue;
    if (!entry.theme || !entry.word || !entry.image) continue;

    const bookMap = itemsByBookTheme[entry.book];
    if (!bookMap.has(entry.theme)) {
      bookMap.set(entry.theme, []);
    }

    const list = bookMap.get(entry.theme);
    const normalizedWord = String(entry.word).trim().toLowerCase();
    if (!list.some((item) => item.word.toLowerCase() === normalizedWord)) {
      list.push({
        word: String(entry.word).trim(),
        image: String(entry.image).trim(),
        audio: entry.audio ? String(entry.audio).trim() : null,
      });
    }
  }

  for (const book of ALLOWED_BOOKS) {
    for (const [theme, items] of itemsByBookTheme[book].entries()) {
      if (items.length >= 2) {
        catalogSummary[book].push({
          theme,
          count: items.length,
          image: items[0].image,
        });
      }
    }
  }
})();

function shuffle(arr) {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function getValidBook(book) {
  return ALLOWED_BOOKS.includes(book) ? book : DEFAULT_BOOK;
}

function getValidTheme(book, theme) {
  const safeBook = getValidBook(book);
  if (theme === RANDOM_THEME) return RANDOM_THEME;
  if (theme && itemsByBookTheme[safeBook].has(theme)) return theme;
  if (safeBook === DEFAULT_BOOK && itemsByBookTheme[safeBook].has(DEFAULT_THEME)) {
    return DEFAULT_THEME;
  }
  const first = catalogSummary[safeBook][0];
  return first ? first.theme : DEFAULT_THEME;
}

function sampleDeck(book, theme, maxWords = MAX_WORDS_PER_GAME) {
  const safeBook = getValidBook(book);
  let resolvedTheme = getValidTheme(safeBook, theme);

  if (resolvedTheme === RANDOM_THEME) {
    const candidates = catalogSummary[safeBook].filter((t) => t.count >= 4);
    const pool = candidates.length > 0 ? candidates : catalogSummary[safeBook];
    const picked = pool[Math.floor(Math.random() * pool.length)];
    resolvedTheme = picked ? picked.theme : DEFAULT_THEME;
  }

  const allItems = itemsByBookTheme[safeBook].get(resolvedTheme) || [];
  const sampled = shuffle(allItems).slice(0, maxWords).map((item) => ({ ...item }));
  return {
    book: safeBook,
    theme: resolvedTheme,
    items: sampled,
  };
}

function computeGroupGoal(wordCount, guesserCount) {
  const safeWords = Math.max(1, Number(wordCount) || 1);
  const safeGuessers = Math.max(1, Number(guesserCount) || 1);
  return Math.ceil(safeWords * safeGuessers * 1.5);
}

const roomStates = new Map();

function getOrCreateRoomState(roomname) {
  if (!roomStates.has(roomname)) {
    roomStates.set(roomname, {
      phase: 'setup', // 'setup' | 'playing' | 'celebrating'
      book: DEFAULT_BOOK,
      theme: DEFAULT_THEME,
      activeTheme: DEFAULT_THEME,
      deck: [],
      remainingItems: [],
      players: new Map(),
      readySockets: new Set(),
      chooserNumber: null,
      selectedWord: null,
      selectedVia: null,
      solvedSockets: new Set(),
      wrongAttempts: new Map(),
      groupScore: 0,
      groupGoal: 0,
      roundNumber: 0,
      nextRoundTimer: null,
    });
  }
  return roomStates.get(roomname);
}

function clearTimers(state) {
  if (state && state.nextRoundTimer) {
    clearTimeout(state.nextRoundTimer);
    state.nextRoundTimer = null;
  }
}

function sanitizeColor(color) {
  if (typeof color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(color.trim())) {
    return color.trim();
  }
  return '#0d6efd';
}

function getReadyPlayers(state) {
  return Array.from(state.readySockets)
    .map((socketId) => ({ socketId, player: state.players.get(socketId) }))
    .filter((entry) => entry.player)
    .sort((a, b) => Number(a.player.number) - Number(b.player.number));
}

function getRoster(state) {
  return getReadyPlayers(state).map((entry) => ({
    id: entry.player.id,
    number: entry.player.number,
    color: entry.player.color || '#0d6efd',
    isHost: Boolean(entry.player.isHost),
    solved: state.solvedSockets.has(entry.socketId),
  }));
}

function getGuessers(state) {
  const readyPlayers = getReadyPlayers(state);
  if (readyPlayers.length <= 1) return readyPlayers; // Solo test mode
  return readyPlayers.filter((entry) => Number(entry.player.number) !== Number(state.chooserNumber));
}

function isPlayerHost(state, socketId) {
  const player = state.players.get(socketId);
  if (!player) return false;
  if (player.isHost) return true;
  const readyPlayers = getReadyPlayers(state);
  return readyPlayers.length > 0 && readyPlayers[0].socketId === socketId;
}

function emitPlayers(io, roomname, state) {
  const readyPlayers = getReadyPlayers(state);
  io.to(roomname).emit('choose/players', {
    players: getRoster(state),
    chooserNumber: state.chooserNumber,
    isSolo: readyPlayers.length <= 1,
  });
}

function emitSetup(io, roomname, state, targetSocket = null) {
  const expected = io.sockets.adapter.rooms.get(roomname)?.size || state.readySockets.size;
  const payload = {
    book: state.book,
    theme: state.theme,
    catalog: catalogSummary,
    players: getRoster(state),
    ready: state.readySockets.size,
    expected,
  };
  if (targetSocket) {
    targetSocket.emit('choose/setup', payload);
  } else {
    io.to(roomname).emit('choose/setup', payload);
  }
}

function emitRoundStart(io, roomname, state, targetSocket = null) {
  const readyPlayers = getReadyPlayers(state);
  if (readyPlayers.length === 0) return;

  if (
    !state.chooserNumber ||
    !readyPlayers.some((entry) => Number(entry.player.number) === Number(state.chooserNumber))
  ) {
    state.chooserNumber = Number(readyPlayers[0].player.number);
  }

  if (!targetSocket) {
    state.phase = 'playing';
    state.selectedWord = null;
    state.selectedVia = null;
    state.solvedSockets.clear();
    state.wrongAttempts.clear();
    state.roundNumber += 1;
  }

  const payload = {
    deck: state.deck,
    items: state.remainingItems,
    chooserNumber: state.chooserNumber,
    players: getRoster(state),
    groupScore: state.groupScore,
    groupGoal: state.groupGoal,
    book: state.book,
    theme: state.activeTheme,
    roundNumber: state.roundNumber,
    isSolo: readyPlayers.length <= 1,
  };

  if (targetSocket) {
    targetSocket.emit('choose/roundstart', payload);
  } else {
    io.to(roomname).emit('choose/roundstart', payload);
  }
}

function moveChooserToNext(state) {
  const readyPlayers = getReadyPlayers(state);
  if (readyPlayers.length === 0) {
    state.chooserNumber = null;
    return;
  }

  const currentIndex = readyPlayers.findIndex(
    (entry) => Number(entry.player.number) === Number(state.chooserNumber)
  );
  const nextIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % readyPlayers.length;
  state.chooserNumber = Number(readyPlayers[nextIndex].player.number);
}

function finishRound(io, roomname, state) {
  clearTimers(state);

  io.to(roomname).emit('choose/roundend', {
    correctWord: state.selectedWord,
    players: getRoster(state),
    groupScore: state.groupScore,
    groupGoal: state.groupGoal,
  });

  if (state.groupScore >= state.groupGoal) {
    state.phase = 'celebrating';
    state.nextRoundTimer = setTimeout(() => {
      state.nextRoundTimer = null;
      if (roomStates.get(roomname) !== state || state.phase !== 'celebrating') return;
      io.to(roomname).emit('choose/celebrate', {
        players: getRoster(state),
        groupScore: state.groupScore,
        groupGoal: state.groupGoal,
        book: state.book,
        theme: state.activeTheme,
        selectedTheme: state.theme,
        catalog: catalogSummary,
      });
    }, 900);
    if (state.nextRoundTimer.unref) state.nextRoundTimer.unref();
    return;
  }

  state.remainingItems = state.remainingItems.filter((item) => item.word !== state.selectedWord);
  if (state.remainingItems.length === 0) {
    state.remainingItems = shuffle(state.deck).map((item) => ({ ...item }));
  }

  moveChooserToNext(state);
  state.nextRoundTimer = setTimeout(() => {
    state.nextRoundTimer = null;
    if (roomStates.get(roomname) !== state || state.phase !== 'playing') return;
    emitRoundStart(io, roomname, state);
  }, 1300);
  if (state.nextRoundTimer.unref) state.nextRoundTimer.unref();
}

function startNewGame(io, roomname, state, options = {}) {
  clearTimers(state);

  if (options.book) {
    state.book = getValidBook(options.book);
  }
  if (options.theme) {
    state.theme = getValidTheme(state.book, options.theme);
  } else {
    state.theme = getValidTheme(state.book, state.theme);
  }

  const sampled = sampleDeck(state.book, state.theme, MAX_WORDS_PER_GAME);
  state.activeTheme = sampled.theme;
  state.deck = sampled.items;
  state.remainingItems = sampled.items.map((item) => ({ ...item }));

  const readyPlayers = getReadyPlayers(state);
  const guesserCount = Math.max(1, readyPlayers.length - 1);
  state.groupScore = 0;
  state.groupGoal = computeGroupGoal(state.deck.length, guesserCount);
  state.roundNumber = 0;
  state.chooserNumber = readyPlayers.length > 0 ? Number(readyPlayers[0].player.number) : 1;
  state.phase = 'playing';

  emitRoundStart(io, roomname, state);
}

function removeSocketFromRoom(io, socketId, roomname) {
  const state = roomStates.get(roomname);
  if (!state) return;

  const removedPlayer = state.players.get(socketId);
  const wasChooser =
    removedPlayer && Number(removedPlayer.number) === Number(state.chooserNumber);

  state.players.delete(socketId);
  state.readySockets.delete(socketId);
  state.solvedSockets.delete(socketId);
  state.wrongAttempts.delete(socketId);

  if (state.readySockets.size === 0) {
    clearTimers(state);
    roomStates.delete(roomname);
    return;
  }

  if (state.phase === 'setup') {
    emitSetup(io, roomname, state);
  } else if (state.phase === 'playing') {
    if (wasChooser && !state.selectedWord) {
      moveChooserToNext(state);
      emitRoundStart(io, roomname, state);
    } else if (state.selectedWord) {
      const guessers = getGuessers(state);
      const solvedCount = guessers.filter((g) => state.solvedSockets.has(g.socketId)).length;
      if (guessers.length > 0 && solvedCount >= guessers.length) {
        finishRound(io, roomname, state);
      } else {
        io.to(roomname).emit('choose/progress', {
          players: getRoster(state),
          groupScore: state.groupScore,
          groupGoal: state.groupGoal,
          solvedCount,
          expectedCount: guessers.length,
        });
      }
    } else {
      emitPlayers(io, roomname, state);
    }
  } else if (state.phase === 'celebrating') {
    emitPlayers(io, roomname, state);
  }
}

function clearChooseState(roomname) {
  const state = roomStates.get(roomname);
  if (state) clearTimers(state);
  roomStates.delete(roomname);
}

const chooseEvents = (io, socket, touchRoom) => {
  socket.on('choose/playerready', function(data) {
    if (!data || !data.roomname) return;
    if (typeof touchRoom === 'function') touchRoom(data.roomname);

    if (socket.data.chooseRoomname && socket.data.chooseRoomname !== data.roomname) {
      removeSocketFromRoom(io, socket.id, socket.data.chooseRoomname);
    }

    socket.data.chooseRoomname = data.roomname;

    const state = getOrCreateRoomState(data.roomname);
    state.readySockets.add(socket.id);
    state.players.set(socket.id, {
      id: data.playerId,
      number: Number(data.playerNumber) || 1,
      color: sanitizeColor(data.playerColor),
      isHost: Boolean(data.isHost),
    });

    if (state.phase === 'playing') {
      emitRoundStart(io, data.roomname, state, socket);
      if (state.selectedWord) {
        const selected = state.deck.find((item) => item.word === state.selectedWord);
        socket.emit('choose/imageselected', {
          word: state.selectedWord,
          image: selected ? selected.image : null,
          chooserNumber: state.chooserNumber,
          players: getRoster(state),
          via: state.selectedVia || 'tap',
          speechBonus: state.selectedVia === 'speech',
          groupScore: state.groupScore,
          groupGoal: state.groupGoal,
        });
      }
      // Notify everyone else in the room so the joining player's pawn appears immediately
      emitPlayers(io, data.roomname, state);
    } else if (state.phase === 'celebrating') {
      socket.emit('choose/celebrate', {
        players: getRoster(state),
        groupScore: state.groupScore,
        groupGoal: state.groupGoal,
        book: state.book,
        theme: state.activeTheme,
        selectedTheme: state.theme,
        catalog: catalogSummary,
      });
      emitPlayers(io, data.roomname, state);
    } else {
      emitSetup(io, data.roomname, state);
    }
  });

  socket.on('choose/settheme', function(data) {
    if (!data || !data.roomname) return;
    if (typeof touchRoom === 'function') touchRoom(data.roomname);
    const state = roomStates.get(data.roomname);
    if (!state || !isPlayerHost(state, socket.id)) return;

    state.book = getValidBook(data.book);
    state.theme = getValidTheme(state.book, data.theme);
    emitSetup(io, data.roomname, state);
  });

  socket.on('choose/start', function(data) {
    if (!data || !data.roomname) return;
    if (typeof touchRoom === 'function') touchRoom(data.roomname);
    const state = roomStates.get(data.roomname);
    if (!state || !isPlayerHost(state, socket.id)) return;

    startNewGame(io, data.roomname, state, {
      book: data.book,
      theme: data.theme,
    });
  });

  socket.on('choose/playagain', function(data) {
    if (!data || !data.roomname) return;
    if (typeof touchRoom === 'function') touchRoom(data.roomname);
    const state = roomStates.get(data.roomname);
    if (!state || !isPlayerHost(state, socket.id)) return;

    startNewGame(io, data.roomname, state, {
      book: data.book,
      theme: data.theme,
    });
  });

  socket.on('choose/selectimg', function(data) {
    if (!data || !data.roomname) return;
    if (typeof touchRoom === 'function') touchRoom(data.roomname);
    const state = roomStates.get(data.roomname);
    if (!state || state.phase !== 'playing') return;

    const player = state.players.get(socket.id);
    if (!player) return;
    if (Number(player.number) !== Number(state.chooserNumber)) return;
    if (state.selectedWord) return;

    const selected = state.remainingItems.find((item) => item.word === data.word);
    if (!selected) return;

    const via = data.via === 'speech' ? 'speech' : 'tap';
    state.selectedWord = selected.word;
    state.selectedVia = via;
    state.solvedSockets.clear();
    state.wrongAttempts.clear();

    const speechBonus = via === 'speech';
    if (speechBonus) {
      state.groupScore += 1;
    }

    io.to(data.roomname).emit('choose/imageselected', {
      word: selected.word,
      image: selected.image,
      chooserNumber: state.chooserNumber,
      players: getRoster(state),
      via,
      speechBonus,
      groupScore: state.groupScore,
      groupGoal: state.groupGoal,
    });
  });

  socket.on('choose/selectword', function(data) {
    if (!data || !data.roomname) return;
    if (typeof touchRoom === 'function') touchRoom(data.roomname);
    const state = roomStates.get(data.roomname);
    if (!state || state.phase !== 'playing' || !state.selectedWord) return;

    const player = state.players.get(socket.id);
    if (!player) return;

    const readyPlayers = getReadyPlayers(state);
    const isSolo = readyPlayers.length <= 1;
    if (!isSolo && Number(player.number) === Number(state.chooserNumber)) return;
    if (state.solvedSockets.has(socket.id)) return;

    const picked = state.deck.find((item) => item.word === data.word);
    if (!picked) return;

    // Wrong guess: private feedback ONLY to this socket (nobody else knows)
    if (picked.word !== state.selectedWord) {
      const prev = state.wrongAttempts.get(socket.id) || 0;
      state.wrongAttempts.set(socket.id, prev + 1);
      socket.emit('choose/wrong', { word: picked.word });
      return;
    }

    // Correct guess: award +2 on first try, +1 on retry
    state.solvedSockets.add(socket.id);
    const attempts = state.wrongAttempts.get(socket.id) || 0;
    const firstTry = attempts === 0;
    const points = firstTry ? 2 : 1;
    state.groupScore += points;

    socket.emit('choose/correct', {
      word: picked.word,
      points,
      firstTry,
    });

    const guessers = getGuessers(state);
    const solvedCount = guessers.filter((g) => state.solvedSockets.has(g.socketId)).length;

    io.to(data.roomname).emit('choose/progress', {
      players: getRoster(state),
      groupScore: state.groupScore,
      groupGoal: state.groupGoal,
      solvedCount,
      expectedCount: guessers.length,
    });

    if (solvedCount >= guessers.length) {
      finishRound(io, data.roomname, state);
    }
  });

  socket.on('choose/leave', function() {
    if (!socket.data.chooseRoomname) return;
    const roomname = socket.data.chooseRoomname;
    socket.data.chooseRoomname = null;
    removeSocketFromRoom(io, socket.id, roomname);
  });

  socket.on('leave', function() {
    if (!socket.data.chooseRoomname) return;
    const roomname = socket.data.chooseRoomname;
    socket.data.chooseRoomname = null;
    removeSocketFromRoom(io, socket.id, roomname);
  });

  socket.on('disconnect', function() {
    if (!socket.data.chooseRoomname) return;
    const roomname = socket.data.chooseRoomname;
    socket.data.chooseRoomname = null;
    removeSocketFromRoom(io, socket.id, roomname);
  });
};

chooseEvents.clearChooseState = clearChooseState;
chooseEvents.computeGroupGoal = computeGroupGoal;
chooseEvents.sampleDeck = sampleDeck;
chooseEvents.catalogSummary = catalogSummary;

module.exports = chooseEvents;
