const vocabulary = require('../../public/vocabulary.js');

const MIN_GRID_DIM = 3;
const MAX_GRID_DIM = 4;
const MIN_GRID_SIZE = MIN_GRID_DIM * MIN_GRID_DIM; // 9 (3x3)
const MAX_GRID_SIZE = MAX_GRID_DIM * MAX_GRID_DIM; // 16 (4x4)
const GRID_SIZE = MIN_GRID_SIZE;
const DEFAULT_BOOK = 'LT';
const DEFAULT_THEME = 'fruit';
const RANDOM_THEME = '__random__';
const ALLOWED_BOOKS = ['LT'];

function buildBingoLines(dim) {
  const lines = [];
  for (let r = 0; r < dim; r++) {
    const row = [];
    for (let c = 0; c < dim; c++) row.push(r * dim + c);
    lines.push(row);
  }
  for (let c = 0; c < dim; c++) {
    const col = [];
    for (let r = 0; r < dim; r++) col.push(r * dim + c);
    lines.push(col);
  }
  const diag1 = [];
  const diag2 = [];
  for (let i = 0; i < dim; i++) {
    diag1.push(i * dim + i);
    diag2.push(i * dim + (dim - 1 - i));
  }
  lines.push(diag1, diag2);
  return lines;
}

const BINGO_LINES_BY_DIM = {
  3: buildBingoLines(3),
  4: buildBingoLines(4),
};
const BINGO_LINES = BINGO_LINES_BY_DIM[3];

// Build indexed LT theme catalog from public/vocabulary.js (only themes with >= 9 unique items for 3x3 bingo)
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
      if (items.length >= GRID_SIZE) {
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

function getWinningLine(marked) {
  if (!Array.isArray(marked) || marked.length < MIN_GRID_SIZE) return null;
  const dim = Math.round(Math.sqrt(marked.length));
  const lines = BINGO_LINES_BY_DIM[dim];
  if (!lines || dim * dim !== marked.length) return null;
  for (const line of lines) {
    if (line.every((idx) => Boolean(marked[idx]))) {
      return line;
    }
  }
  return null;
}

function getValidBook(book) {
  return ALLOWED_BOOKS.includes(book) ? book : DEFAULT_BOOK;
}

function getValidTheme(book, theme) {
  const safeBook = getValidBook(book);
  if (theme === RANDOM_THEME) return RANDOM_THEME;
  const items = theme ? itemsByBookTheme[safeBook].get(theme) : null;
  if (items && items.length >= GRID_SIZE) return theme;
  const defaultItems = itemsByBookTheme[safeBook].get(DEFAULT_THEME);
  if (safeBook === DEFAULT_BOOK && defaultItems && defaultItems.length >= GRID_SIZE) {
    return DEFAULT_THEME;
  }
  const first = catalogSummary[safeBook][0];
  return first ? first.theme : DEFAULT_THEME;
}

function sampleDeck(book, theme, count = null) {
  const safeBook = getValidBook(book);
  let resolvedTheme = getValidTheme(safeBook, theme);

  if (resolvedTheme === RANDOM_THEME) {
    const pool = catalogSummary[safeBook];
    const picked = pool[Math.floor(Math.random() * pool.length)];
    resolvedTheme = picked ? picked.theme : DEFAULT_THEME;
  }

  const allItems = itemsByBookTheme[safeBook].get(resolvedTheme) || [];
  const targetCount = count || (allItems.length >= MAX_GRID_SIZE ? MAX_GRID_SIZE : MIN_GRID_SIZE);
  const gridDim = Math.round(Math.sqrt(targetCount));
  const sampled = shuffle(allItems).slice(0, targetCount).map((item) => ({ ...item }));
  return {
    book: safeBook,
    theme: resolvedTheme,
    gridDim,
    items: sampled,
  };
}

function assignPlayerBoard(player, deck) {
  player.board = shuffle(deck).map((item) => ({ ...item }));
  player.marked = Array(deck.length).fill(false);
}

const roomStates = new Map();

function getOrCreateRoomState(roomname) {
  if (!roomStates.has(roomname)) {
    roomStates.set(roomname, {
      phase: 'setup', // 'setup' | 'playing' | 'celebrating'
      book: DEFAULT_BOOK,
      theme: DEFAULT_THEME,
      activeTheme: DEFAULT_THEME,
      gridDim: MIN_GRID_DIM,
      deck: [],
      calledWords: new Set(),
      players: new Map(),
      readySockets: new Set(),
      pickerNumber: null,
      pickerRotated: false,
      chooserNumber: null,
      selectedWord: null,
      solvedSockets: new Set(),
      winner: null,
      roundNumber: 0,
      nextRoundTimer: null,
      pickerGraceTimer: null,
    });
  }
  return roomStates.get(roomname);
}

function clearTimers(state) {
  if (state && state.nextRoundTimer) {
    clearTimeout(state.nextRoundTimer);
    state.nextRoundTimer = null;
  }
  if (state && state.pickerGraceTimer) {
    clearTimeout(state.pickerGraceTimer);
    state.pickerGraceTimer = null;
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
  if (readyPlayers.length <= 1) return [];
  return readyPlayers.filter((entry) => Number(entry.player.number) !== Number(state.chooserNumber));
}

function isPlayerHost(state, socketId) {
  const player = state.players.get(socketId);
  if (!player) return false;
  if (player.isHost) return true;
  const readyPlayers = getReadyPlayers(state);
  return readyPlayers.length > 0 && readyPlayers[0].socketId === socketId;
}

function ensurePickerNumber(state) {
  const readyPlayers = getReadyPlayers(state);
  if (readyPlayers.length === 0) {
    state.pickerNumber = null;
    return null;
  }
  // If we're waiting briefly for the current picker to finish refreshing, keep their slot reserved
  if (state.pickerGraceTimer && state.pickerNumber !== null) {
    return state.pickerNumber;
  }
  if (!state.pickerRotated) {
    const hostEntry = readyPlayers.find((entry) => entry.player.isHost) || readyPlayers[0];
    state.pickerNumber = Number(hostEntry.player.number);
    return state.pickerNumber;
  }
  if (
    state.pickerNumber &&
    readyPlayers.some((entry) => Number(entry.player.number) === Number(state.pickerNumber))
  ) {
    return state.pickerNumber;
  }
  const hostEntry = readyPlayers.find((entry) => entry.player.isHost) || readyPlayers[0];
  state.pickerNumber = Number(hostEntry.player.number);
  return state.pickerNumber;
}

function advancePickerToNext(state) {
  const readyPlayers = getReadyPlayers(state);
  if (readyPlayers.length === 0) {
    state.pickerNumber = null;
    return null;
  }
  const currentNum = ensurePickerNumber(state);
  const currentIndex = readyPlayers.findIndex(
    (entry) => Number(entry.player.number) === Number(currentNum)
  );
  const nextIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % readyPlayers.length;
  state.pickerNumber = Number(readyPlayers[nextIndex].player.number);
  state.pickerRotated = true;
  return state.pickerNumber;
}

function isPlayerPicker(state, socketId) {
  const player = state.players.get(socketId);
  if (!player) return false;
  const pickerNum = ensurePickerNumber(state);
  return pickerNum !== null && Number(player.number) === Number(pickerNum);
}

function emitPlayers(io, roomname, state) {
  const readyPlayers = getReadyPlayers(state);
  io.to(roomname).emit('choose/players', {
    players: getRoster(state),
    pickerNumber: ensurePickerNumber(state),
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
    pickerNumber: ensurePickerNumber(state),
    ready: state.readySockets.size,
    expected,
  };
  if (targetSocket) {
    targetSocket.emit('choose/setup', payload);
  } else {
    io.to(roomname).emit('choose/setup', payload);
  }
}

function getAllGuessersMarkedWords(state) {
  const guessers = getGuessers(state);
  if (guessers.length === 0) return Array.from(state.calledWords);
  const disabled = [];
  for (const item of state.deck) {
    const allMarked = guessers.every((g) => {
      if (!Array.isArray(g.player.board) || !Array.isArray(g.player.marked)) return false;
      const gIdx = g.player.board.findIndex((b) => b.word === item.word);
      return gIdx !== -1 && Boolean(g.player.marked[gIdx]);
    });
    if (allMarked) disabled.push(item.word);
  }
  return disabled;
}

function buildRoundPayload(state, player, readyCount) {
  if (!player.board || player.board.length !== state.deck.length) {
    assignPlayerBoard(player, state.deck);
  }
  return {
    board: player.board,
    marked: player.marked,
    gridDim: state.gridDim || Math.round(Math.sqrt(state.deck.length)) || MIN_GRID_DIM,
    calledWords: Array.from(state.calledWords),
    disabledWords: getAllGuessersMarkedWords(state),
    chooserNumber: state.chooserNumber,
    players: getRoster(state),
    book: state.book,
    theme: state.activeTheme,
    roundNumber: state.roundNumber,
    isSolo: readyCount <= 1,
  };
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
    state.solvedSockets.clear();
    state.roundNumber += 1;
  }

  if (targetSocket) {
    const player = state.players.get(targetSocket.id);
    if (!player) return;
    targetSocket.emit('choose/roundstart', buildRoundPayload(state, player, readyPlayers.length));
  } else {
    for (const entry of readyPlayers) {
      io.to(entry.socketId).emit('choose/roundstart', buildRoundPayload(state, entry.player, readyPlayers.length));
    }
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

function triggerBingoWin(io, roomname, state, winnerPlayer, winLine) {
  clearTimers(state);
  state.phase = 'celebrating';
  state.winner = {
    id: winnerPlayer.id,
    number: winnerPlayer.number,
    color: winnerPlayer.color || '#0d6efd',
    line: winLine,
  };

  io.to(roomname).emit('choose/celebrate', {
    winner: state.winner,
    players: getRoster(state),
    book: state.book,
    theme: state.activeTheme,
    selectedTheme: state.theme,
    catalog: catalogSummary,
  });
}

function finishRound(io, roomname, state) {
  clearTimers(state);

  io.to(roomname).emit('choose/roundend', {
    correctWord: state.selectedWord,
    players: getRoster(state),
  });

  moveChooserToNext(state);
  state.nextRoundTimer = setTimeout(() => {
    state.nextRoundTimer = null;
    if (roomStates.get(roomname) !== state || state.phase !== 'playing') return;
    emitRoundStart(io, roomname, state);
  }, 800);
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

  const sampled = sampleDeck(state.book, state.theme);
  state.activeTheme = sampled.theme;
  state.gridDim = sampled.gridDim;
  state.deck = sampled.items;
  state.calledWords = new Set();
  state.winner = null;
  state.roundNumber = 0;

  for (const player of state.players.values()) {
    assignPlayerBoard(player, state.deck);
  }

  const readyPlayers = getReadyPlayers(state);
  const firstNumber = ensurePickerNumber(state);
  state.chooserNumber = firstNumber !== null ? firstNumber : (readyPlayers.length > 0 ? Number(readyPlayers[0].player.number) : 1);
  state.phase = 'playing';

  emitRoundStart(io, roomname, state);
}

function removeSocketFromRoom(io, socketId, roomname, options = {}) {
  const state = roomStates.get(roomname);
  if (!state) return;

  const isDisconnect = Boolean(options.isDisconnect);
  const removedPlayer = state.players.get(socketId);
  const wasChooser =
    removedPlayer && Number(removedPlayer.number) === Number(state.chooserNumber);
  const wasPicker =
    removedPlayer && state.pickerNumber !== null && Number(removedPlayer.number) === Number(state.pickerNumber);

  state.players.delete(socketId);
  state.readySockets.delete(socketId);
  state.solvedSockets.delete(socketId);

  if (state.readySockets.size === 0) {
    clearTimers(state);
    roomStates.delete(roomname);
    return;
  }

  if (state.phase === 'setup') {
    if (isDisconnect && wasPicker) {
      // Give the picker a short grace window to finish a page refresh before moving the menu
      if (state.pickerGraceTimer) {
        clearTimeout(state.pickerGraceTimer);
      }
      state.pickerGraceTimer = setTimeout(() => {
        state.pickerGraceTimer = null;
        if (roomStates.get(roomname) !== state || state.phase !== 'setup') return;
        emitSetup(io, roomname, state);
      }, 4000);
      if (state.pickerGraceTimer.unref) state.pickerGraceTimer.unref();
      emitPlayers(io, roomname, state);
    } else {
      emitSetup(io, roomname, state);
    }
  } else if (state.phase === 'playing') {
    if (wasChooser && !state.selectedWord) {
      moveChooserToNext(state);
      emitRoundStart(io, roomname, state);
    } else if (state.selectedWord) {
      const guessers = getGuessers(state);
      const solvedCount = guessers.filter((g) => state.solvedSockets.has(g.socketId)).length;
      if (guessers.length === 0 || solvedCount >= guessers.length) {
        finishRound(io, roomname, state);
      } else {
        io.to(roomname).emit('choose/progress', {
          players: getRoster(state),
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

    const existing = state.players.get(socket.id);
    const player = {
      id: data.playerId,
      number: Number(data.playerNumber) || 1,
      color: sanitizeColor(data.playerColor),
      isHost: Boolean(data.isHost),
      board: existing ? existing.board : null,
      marked: existing ? existing.marked : null,
    };
    if (state.deck.length >= MIN_GRID_SIZE && (!player.board || player.board.length !== state.deck.length)) {
      assignPlayerBoard(player, state.deck);
    }
    state.players.set(socket.id, player);

    // If the picker just reconnected after a refresh, cancel the handoff timer
    if (
      state.pickerGraceTimer &&
      state.pickerNumber !== null &&
      Number(player.number) === Number(state.pickerNumber)
    ) {
      clearTimeout(state.pickerGraceTimer);
      state.pickerGraceTimer = null;
    }

    if (state.phase === 'playing') {
      emitRoundStart(io, data.roomname, state, socket);
      if (state.selectedWord) {
        socket.emit('choose/imageselected', {
          word: state.selectedWord,
          chooserNumber: state.chooserNumber,
          players: getRoster(state),
        });
      }
      emitPlayers(io, data.roomname, state);
    } else if (state.phase === 'celebrating') {
      emitRoundStart(io, data.roomname, state, socket);
      socket.emit('choose/celebrate', {
        winner: state.winner,
        players: getRoster(state),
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
    if (!state || (!isPlayerPicker(state, socket.id) && !isPlayerHost(state, socket.id))) return;

    state.book = getValidBook(data.book);
    state.theme = getValidTheme(state.book, data.theme);
    emitSetup(io, data.roomname, state);
  });

  socket.on('choose/start', function(data) {
    if (!data || !data.roomname) return;
    if (typeof touchRoom === 'function') touchRoom(data.roomname);
    const state = roomStates.get(data.roomname);
    if (!state || (!isPlayerPicker(state, socket.id) && !isPlayerHost(state, socket.id))) return;

    startNewGame(io, data.roomname, state, {
      book: data.book,
      theme: data.theme,
    });
  });

  socket.on('choose/requestreplay', function(data) {
    if (!data || !data.roomname) return;
    if (typeof touchRoom === 'function') touchRoom(data.roomname);
    const state = roomStates.get(data.roomname);
    if (!state || state.phase !== 'celebrating') return;
    if (!state.players.has(socket.id)) return;

    clearTimers(state);
    advancePickerToNext(state);
    state.phase = 'setup';
    state.selectedWord = null;
    state.winner = null;
    state.calledWords = new Set();
    state.solvedSockets.clear();
    state.chooserNumber = state.pickerNumber;

    emitSetup(io, data.roomname, state);
  });

  socket.on('choose/playagain', function(data) {
    if (!data || !data.roomname) return;
    if (typeof touchRoom === 'function') touchRoom(data.roomname);
    const state = roomStates.get(data.roomname);
    if (!state || (!isPlayerPicker(state, socket.id) && !isPlayerHost(state, socket.id))) return;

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
    if (!player || !Array.isArray(player.board)) return;
    if (Number(player.number) !== Number(state.chooserNumber)) return;
    if (state.selectedWord) return;

    const idx = player.board.findIndex((item) => item.word === data.word);
    if (idx === -1) return;

    const guessers = getGuessers(state);
    if (guessers.length === 0) {
      // Solo play: still mark so a single player can play/test bingo
      if (player.marked[idx] || state.calledWords.has(data.word)) return;
      player.marked[idx] = true;
      state.calledWords.add(data.word);
      state.selectedWord = data.word;
      state.solvedSockets.clear();

      socket.emit('choose/marked', {
        word: data.word,
        index: idx,
        marked: player.marked,
      });

      const winLine = getWinningLine(player.marked);
      if (winLine) {
        triggerBingoWin(io, data.roomname, state, player, winLine);
        return;
      }

      finishRound(io, data.roomname, state);
      return;
    }

    // Multiplayer: chooser does NOT get a circle on their own call.
    // Ensure at least one guesser does not already have this word marked.
    const unmarkedGuessers = guessers.filter((g) => {
      const gIdx = Array.isArray(g.player.board)
        ? g.player.board.findIndex((item) => item.word === data.word)
        : -1;
      return gIdx !== -1 && !g.player.marked[gIdx];
    });
    if (unmarkedGuessers.length === 0) return;

    state.calledWords.add(data.word);
    state.selectedWord = data.word;
    state.solvedSockets.clear();

    // Auto-solve any guessers who already circled this word on an earlier round
    for (const g of guessers) {
      const gIdx = Array.isArray(g.player.board)
        ? g.player.board.findIndex((item) => item.word === data.word)
        : -1;
      if (gIdx !== -1 && g.player.marked[gIdx]) {
        state.solvedSockets.add(g.socketId);
      }
    }

    io.to(data.roomname).emit('choose/imageselected', {
      word: data.word,
      chooserNumber: state.chooserNumber,
      players: getRoster(state),
    });
  });

  socket.on('choose/selectword', function(data) {
    if (!data || !data.roomname) return;
    if (typeof touchRoom === 'function') touchRoom(data.roomname);
    const state = roomStates.get(data.roomname);
    if (!state || state.phase !== 'playing' || !state.selectedWord) return;

    const player = state.players.get(socket.id);
    if (!player || !Array.isArray(player.board)) return;
    if (Number(player.number) === Number(state.chooserNumber)) return;
    if (state.solvedSockets.has(socket.id)) return;

    const idx = player.board.findIndex((item) => item.word === data.word);
    if (idx === -1) return;

    // Wrong image tap: private feedback ONLY to this socket
    if (data.word !== state.selectedWord) {
      socket.emit('choose/wrong', { word: data.word, index: idx });
      return;
    }

    // Correct image tap: circle it on this player's board
    player.marked[idx] = true;
    state.solvedSockets.add(socket.id);

    socket.emit('choose/correct', {
      word: data.word,
      index: idx,
      marked: player.marked,
    });

    // First player to get 3 circles in a row wins immediately!
    const winLine = getWinningLine(player.marked);
    if (winLine) {
      triggerBingoWin(io, data.roomname, state, player, winLine);
      return;
    }

    const guessers = getGuessers(state);
    const solvedCount = guessers.filter((g) => state.solvedSockets.has(g.socketId)).length;

    io.to(data.roomname).emit('choose/progress', {
      players: getRoster(state),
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
    removeSocketFromRoom(io, socket.id, roomname, { isDisconnect: true });
  });
};

chooseEvents.clearChooseState = clearChooseState;
chooseEvents.sampleDeck = sampleDeck;
chooseEvents.catalogSummary = catalogSummary;
chooseEvents.getWinningLine = getWinningLine;
chooseEvents.BINGO_LINES = BINGO_LINES;
chooseEvents.GRID_SIZE = GRID_SIZE;

module.exports = chooseEvents;
