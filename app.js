(() => {
  'use strict';

  const FULL_PALETTE = [
    '#111827', '#4b5563', '#d1d5db', '#ef4444', '#3b82f6', '#1d4ed8', '#22c55e', '#f59e0b',
    '#facc15', '#a855f7', '#ec4899', '#06b6d4', '#84cc16', '#92400e'
  ];
  const BRUSH_SIZES = [4, 10, 20];
  const ROUND_OPTIONS = [3, 5, 7, 10];
  const TIME_OPTIONS = [15, 30, 45, 60];

  // Feste Supabase-Verbindung (wie bei Lettervorhersage)
  const SUPABASE_URL = 'https://dzntzkscfvoftwvdnoau.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_Gjrz3XCmveBp6A8t_uj9kQ_37QgYP73';
  const sb = (window.supabase && window.supabase.createClient)
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY)
    : null;

  const online = {
    channel: null,
    roomCode: '',
    meId: 'u_' + Math.random().toString(36).slice(2, 10),
    meName: '',
    meExtra: false,
    isHost: false,
    players: [],
    submissions: {}, // playerId -> { dataUrl, hasInk }
    votes: {},       // voterId -> targetPlayerId
    expectedVoters: [],
    extraTimeMap: {}, // playerId -> boolean (set by host)
    activePlayerIds: [], // snapshot of players in current round/phase
    phase: 'lobby', // 'lobby' | 'drawing' | 'waiting_draw' | 'voting' | 'waiting_vote' | 'result'
    lastVotePayload: null,
    lastRoundStart: null,
    reconnectTimer: null,
    isDuetRoom: false,
    scoreMap: {} // playerId -> score (persistent across disconnects/reconnects)
  };


  const state = {
    mode: null, // 'passplay' | 'online' | 'free'
    wordsData: null,
    usedWords: new Set(),
    settings: {
      rounds: 5,
      duration: 30,
      colorCount: 6,
      categories: ['ALL']
    },
    players: [
      { id: 'p1', name: 'Spieler 1', extraTime: false, score: 0 },
      { id: 'p2', name: 'Spieler 2', extraTime: false, score: 0 },
      { id: 'p3', name: 'Spieler 3', extraTime: false, score: 0 }
    ],
    round: 1,
    currentWord: '',
    currentPalette: [],
    turnIndex: 0,
    submissions: [], // { playerId, dataUrl, hasInk }
    // Voting
    voterIndex: 0,
    voteCandidates: [], // array of playerIds eligible
    votes: {}, // playerId -> count
    isRunoff: false,
    // Drawing
    color: '#111827',
    size: 10,
    eraser: false,
    history: [],
    hasInk: false,
    drawing: false,
    lastPt: null,
    timerId: null,
    timeLeft: 0,
    duet: {
      isOnline: false,
      players: ['Spieler 1', 'Spieler 2'],
      step: 1,
      words: [],
      lastPalette: [],
      baseImageUrl: null,
      baseHistoryIndex: 0
    }
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);
  const showScreen = (name) => {
    document.querySelectorAll('.screen').forEach((el) => el.classList.remove('active'));
    $(`screen-${name}`).classList.add('active');
    $('btnHome').classList.toggle('hidden', name === 'home');
  };

  // PWA Install Prompt
  let deferredPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    $('btnInstall').classList.remove('hidden');
  });
  $('btnInstall').addEventListener('click', async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    deferredPrompt = null;
    $('btnInstall').classList.add('hidden');
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // Load words.json
  async function loadWords() {
    try {
      const res = await fetch('./words.json');
      state.wordsData = await res.json();
    } catch {
      state.wordsData = {
        version: 1,
        categories: {
          tiere: { label: 'Tiere', emoji: '🐾', words: ['Katze', 'Hund', 'Pinguin', 'Frosch'] },
          essen: { label: 'Essen', emoji: '🍕', words: ['Pizza', 'Apfel', 'Eisbecher', 'Brezel'] }
        }
      };
    }
    renderCategoryPills();
  }

  function normalizeWordEntry(entry) {
    if (typeof entry === 'string') {
      return { word: entry, colors: [] };
    }
    return {
      word: entry.word,
      colors: Array.isArray(entry.colors) ? entry.colors : []
    };
  }

  function pickWord() {
    const cats = state.wordsData.categories;
    const keys = state.settings.categories.includes('ALL')
      ? Object.keys(cats)
      : state.settings.categories;
    let pool = [];
    keys.forEach((k) => {
      if (cats[k]) {
        pool.push(...cats[k].words.map(normalizeWordEntry));
      }
    });
    const unused = pool.filter((item) => !state.usedWords.has(item.word));
    const source = unused.length ? unused : pool;
    if (!unused.length) state.usedWords.clear();
    const chosen = source[Math.floor(Math.random() * source.length)];
    state.usedWords.add(chosen.word);
    return chosen;
  }

  function buildRoundPalette(preferredColors = []) {
    const n = state.settings.colorCount;
    const result = [];
    // Always include dark ink first for outlines
    const ordered = [FULL_PALETTE[0], ...preferredColors];
    ordered.forEach((c) => {
      if (result.length < n && !result.includes(c)) result.push(c);
    });
    // Fill remaining slots with shuffled colors from FULL_PALETTE
    const remaining = FULL_PALETTE.filter((c) => !result.includes(c)).sort(() => Math.random() - 0.5);
    while (result.length < n && remaining.length) {
      result.push(remaining.shift());
    }
    return result;
  }

  // Setup UI
  function renderRoundPills() {
    const wrap = $('roundsPills');
    wrap.innerHTML = '';
    ROUND_OPTIONS.forEach((r) => {
      const b = document.createElement('button');
      b.className = `pill ${state.settings.rounds === r ? 'active' : ''}`;
      b.textContent = `${r} Runden`;
      b.onclick = () => { state.settings.rounds = r; renderRoundPills(); };
      wrap.appendChild(b);
    });
  }

  function renderTimePills() {
    const wrap = $('timePills');
    wrap.innerHTML = '';
    TIME_OPTIONS.forEach((t) => {
      const b = document.createElement('button');
      b.className = `pill ${state.settings.duration === t ? 'active' : ''}`;
      b.textContent = `${t} s`;
      b.onclick = () => { state.settings.duration = t; renderTimePills(); };
      wrap.appendChild(b);
    });
  }

  function renderCategoryPillsInto(wrap) {
    if (!wrap || !state.wordsData) return;
    wrap.innerHTML = '';
    const allBtn = document.createElement('button');
    allBtn.className = `pill ${state.settings.categories.includes('ALL') ? 'active' : ''}`;
    allBtn.textContent = '✨ Alle';
    allBtn.onclick = () => { state.settings.categories = ['ALL']; renderCategoryPills(); };
    wrap.appendChild(allBtn);

    Object.entries(state.wordsData.categories).forEach(([key, cat]) => {
      const active = !state.settings.categories.includes('ALL') && state.settings.categories.includes(key);
      const b = document.createElement('button');
      b.className = `pill ${active ? 'active' : ''}`;
      b.textContent = `${cat.emoji} ${cat.label}`;
      b.onclick = () => {
        if (state.settings.categories.includes('ALL')) {
          state.settings.categories = [key];
        } else if (state.settings.categories.includes(key)) {
          state.settings.categories = state.settings.categories.filter((k) => k !== key);
          if (!state.settings.categories.length) state.settings.categories = ['ALL'];
        } else {
          state.settings.categories.push(key);
        }
        renderCategoryPills();
        if (online.channel && online.isHost) {
          online.channel.send({
            type: 'broadcast',
            event: 'lobby_sync',
            payload: {
              rounds: state.settings.rounds,
              duration: state.settings.duration,
              colorCount: state.settings.colorCount,
              categories: state.settings.categories,
              extraTimeMap: online.extraTimeMap
            }
          });
        }
      };
      wrap.appendChild(b);
    });
  }

  function renderCategoryPills() {
    if (!state.wordsData) return;
    renderCategoryPillsInto($('categoryPills'));
    renderCategoryPillsInto($('onlineCategoryPills'));
  }

  function renderPlayers() {
    const wrap = $('playerList');
    wrap.innerHTML = '';
    state.players.forEach((p, idx) => {
      const div = document.createElement('div');
      div.className = 'player-item';
      div.innerHTML = `
        <input class="player-name-input" type="text" maxlength="18" value="${escapeHtml(p.name)}" data-name-idx="${idx}" aria-label="Spielername" placeholder="Spieler ${idx + 1}" />
        <span class="edit-icon" aria-hidden="true">✏️</span>
        <div class="row">
          <button class="toggle-chip ${p.extraTime ? 'active' : ''}" data-extra="${idx}">+10s</button>
          ${state.players.length > 3 ? `<button class="btn btn-sm btn-danger" data-del="${idx}">✕</button>` : ''}
        </div>
      `;
      wrap.appendChild(div);
    });
    wrap.querySelectorAll('[data-name-idx]').forEach((input) => {
      input.addEventListener('input', () => {
        const i = Number(input.dataset.nameIdx);
        state.players[i].name = input.value;
      });
      input.addEventListener('blur', () => {
        const i = Number(input.dataset.nameIdx);
        const trimmed = input.value.trim();
        state.players[i].name = trimmed || `Spieler ${i + 1}`;
        input.value = state.players[i].name;
      });
    });
    wrap.querySelectorAll('[data-extra]').forEach((btn) => {
      btn.onclick = () => {
        const i = Number(btn.dataset.extra);
        state.players[i].extraTime = !state.players[i].extraTime;
        renderPlayers();
      };
    });
    wrap.querySelectorAll('[data-del]').forEach((btn) => {
      btn.onclick = () => {
        const i = Number(btn.dataset.del);
        state.players.splice(i, 1);
        renderPlayers();
      };
    });
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  $('colorCountRange').addEventListener('input', (e) => {
    state.settings.colorCount = Number(e.target.value);
    $('colorCountLabel').textContent = String(state.settings.colorCount);
  });

  $('btnAddPlayer').addEventListener('click', () => {
    const name = $('newPlayerName').value.trim();
    if (!name) return;
    state.players.push({ id: `p${Date.now()}_${Math.random()}`, name, extraTime: false, score: 0 });
    $('newPlayerName').value = '';
    renderPlayers();
  });

  // Home navigation
  $('btnHome').addEventListener('click', () => {
    stopTimer();
    leaveOnlineChannel();
    showScreen('home');
  });

  $('modePassPlay').addEventListener('click', () => {
    state.mode = 'passplay';
    showScreen('setup');
  });

  $('modeOnline').addEventListener('click', () => {
    state.mode = 'online';
    showScreen('online');
  });

  $('modeDuet').addEventListener('click', () => {
    state.mode = 'duet';
    renderDuetTimePills();
    renderDuetPlayers();
    showScreen('duet-setup');
  });

  $('modeFree').addEventListener('click', () => {
    state.mode = 'free';
    $('btnRerollWord').classList.add('hidden');
    startFreeDraw();
  });

  function renderDuetTimePills() {
    const wrap = $('duetTimePills');
    if (!wrap) return;
    wrap.innerHTML = '';
    TIME_OPTIONS.forEach((t) => {
      const b = document.createElement('button');
      b.className = `pill ${state.settings.duration === t ? 'active' : ''}`;
      b.textContent = `${t} s`;
      b.onclick = () => { state.settings.duration = t; renderDuetTimePills(); };
      wrap.appendChild(b);
    });
  }

  $('duetColorCountRange').addEventListener('input', (e) => {
    state.settings.colorCount = Number(e.target.value);
    $('duetColorCountLabel').textContent = String(state.settings.colorCount);
  });

  function buildDifferentPalette(prevPalette, preferredColors = []) {
    const n = state.settings.colorCount;
    const result = [FULL_PALETTE[0]];
    const disjoint = FULL_PALETTE.filter((c) => c !== FULL_PALETTE[0] && !prevPalette.includes(c));
    const prefDisjoint = preferredColors.filter((c) => disjoint.includes(c));
    prefDisjoint.forEach((c) => {
      if (result.length < n && !result.includes(c)) result.push(c);
    });
    disjoint.sort(() => Math.random() - 0.5).forEach((c) => {
      if (result.length < n && !result.includes(c)) result.push(c);
    });
    const fallback = FULL_PALETTE.filter((c) => !result.includes(c)).sort(() => Math.random() - 0.5);
    while (result.length < n && fallback.length) {
      result.push(fallback.shift());
    }
    return result;
  }

  // Toggle Lokal / Online im Duett-Setup
  function setDuetModeUI(isOnline) {
    state.duet.isOnline = isOnline;
    $('duetModeLocal').classList.toggle('active', !isOnline);
    $('duetModeOnline').classList.toggle('active', isOnline);
    $('duetLocalFields').classList.toggle('hidden', isOnline);
    $('duetOnlineFields').classList.toggle('hidden', !isOnline);
    $('btnStartDuet').classList.toggle('hidden', isOnline);
  }
  $('duetModeLocal').addEventListener('click', () => setDuetModeUI(false));
  $('duetModeOnline').addEventListener('click', () => setDuetModeUI(true));

  function renderDuetPlayers() {
    const wrap = $('duetPlayerList');
    if (!wrap) return;
    wrap.innerHTML = '';
    state.duet.players.forEach((name, idx) => {
      const div = document.createElement('div');
      div.className = 'player-item';
      div.innerHTML = `
        <input class="player-name-input" type="text" maxlength="18" value="${escapeHtml(name)}" data-duet-name="${idx}" placeholder="Spieler ${idx + 1}" />
        <span class="edit-icon" aria-hidden="true">✏️</span>
        ${state.duet.players.length > 2 ? `<button class="btn btn-sm btn-danger" data-duet-del="${idx}">✕</button>` : ''}
      `;
      wrap.appendChild(div);
    });
    wrap.querySelectorAll('[data-duet-name]').forEach((input) => {
      input.addEventListener('input', () => {
        state.duet.players[Number(input.dataset.duetName)] = input.value;
      });
      input.addEventListener('blur', () => {
        const i = Number(input.dataset.duetName);
        state.duet.players[i] = input.value.trim() || `Spieler ${i + 1}`;
        input.value = state.duet.players[i];
      });
    });
    wrap.querySelectorAll('[data-duet-del]').forEach((btn) => {
      btn.onclick = () => {
        state.duet.players.splice(Number(btn.dataset.duetDel), 1);
        renderDuetPlayers();
      };
    });
  }

  $('btnDuetAddPlayer').addEventListener('click', () => {
    const name = $('duetNewPlayerName').value.trim();
    if (!name) return;
    state.duet.players.push(name);
    $('duetNewPlayerName').value = '';
    renderDuetPlayers();
  });

  function startLocalDuetStep(baseImageUrl) {
    const entry = pickWord();
    state.duet.baseImageUrl = baseImageUrl || null;
    if (!baseImageUrl) {
      state.duet.step = 1;
      state.duet.words = [entry.word];
      state.duet.lastPalette = buildRoundPalette(entry.colors);
    } else {
      state.duet.step += 1;
      state.duet.words.push(entry.word);
      state.duet.lastPalette = buildDifferentPalette(state.duet.lastPalette, entry.colors);
    }
    state.currentWord = entry.word;
    state.currentPalette = state.duet.lastPalette;
    const pIdx = (state.duet.step - 1) % state.duet.players.length;
    const pname = state.duet.players[pIdx];
    $('handoffRound').textContent = `Bild weiterzeichnen · Schritt ${state.duet.step}`;
    $('handoffPlayer').textContent = `${pname} ist dran!`;
    $('handoffExtra').classList.add('hidden');
    showScreen('handoff');
  }

  $('btnStartDuet').addEventListener('click', () => {
    state.mode = 'duet';
    state.duet.isOnline = false;
    state.duet.players = state.duet.players.map((n, i) => (n || '').trim() || `Spieler ${i + 1}`);
    if (state.duet.players.length < 2) {
      alert('Bitte mindestens 2 Mitspieler angeben.');
      return;
    }
    startLocalDuetStep(null);
  });

  function renderDuetOnlineLobbyList() {
    const wrap = $('duetOnlineLobbyList');
    if (!wrap) return;
    if (online.phase !== 'duet_lobby') {
      wrap.innerHTML = '';
      $('btnDuetOnlineStart').classList.add('hidden');
      return;
    }
    wrap.innerHTML = online.players.map((p) =>
      `<div class="player-item"><span class="player-name">${escapeHtml(p.name)} ${p.isHost ? '👑' : ''}</span></div>`
    ).join('');
    $('btnDuetOnlineStart').classList.toggle('hidden', !(online.isHost && online.players.length >= 2));
  }

  $('btnDuetOnlineStart').addEventListener('click', () => {
    if (!online.channel || !online.isHost || online.players.length < 2) return;
    online.phase = 'duet_playing';
    const entry = pickWord();
    const pal = buildRoundPalette(entry.colors);
    online.channel.send({
      type: 'broadcast',
      event: 'duet_turn',
      payload: {
        step: 1,
        activePlayerId: online.players[0].id,
        activePlayerName: online.players[0].name,
        word: entry.word,
        words: [entry.word],
        palette: pal,
        duration: state.settings.duration,
        baseImageUrl: null
      }
    });
  });

  // Online-Duett (2+ Spieler) über Supabase Realtime
  async function joinDuetOnlineRoom(roomCode, isHost) {
    if (!sb) {
      $('duetOnlineStatus').textContent = 'Supabase Client konnte nicht geladen werden (offline?).';
      return;
    }
    const name = $('duetOnlineName').value.trim();
    if (!name) {
      $('duetOnlineStatus').textContent = 'Bitte zuerst deinen Namen eingeben.';
      return;
    }
    leaveOnlineChannel();
    state.mode = 'duet';
    state.duet.isOnline = true;
    online.isDuetRoom = true;
    online.roomCode = roomCode.toUpperCase();
    online.meName = name;
    online.isHost = isHost;
    $('duetOnlineStatus').textContent = `Verbinde mit Duett-Raum ${online.roomCode}...`;

    const channel = sb.channel(`maysterwerke-duet-${online.roomCode}`, {
      config: { presence: { key: online.meId }, broadcast: { self: true } }
    });

    channel.on('presence', { event: 'sync' }, () => {
      const pState = channel.presenceState();
      const list = [];
      Object.values(pState).forEach((entries) => {
        if (entries && entries[0]) list.push(entries[0]);
      });
      online.players = list.sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0));
      state.duet.players = online.players.map((p) => p.name);
      renderDuetOnlineLobbyList();
    });

    channel.on('broadcast', { event: 'duet_turn' }, ({ payload }) => {
      state.mode = 'duet';
      state.duet.isOnline = true;
      state.duet.step = payload.step;
      state.duet.words = payload.words || [payload.word];
      state.duet.lastPalette = payload.palette;
      state.duet.baseImageUrl = payload.baseImageUrl || null;
      state.currentWord = payload.word;
      state.currentPalette = payload.palette;
      state.settings.duration = payload.duration || state.settings.duration;
      online.phase = 'duet_playing';

      if (payload.activePlayerId === online.meId) {
        state.color = state.currentPalette[0];
        state.eraser = false;
        $('drawSub').textContent = `Online-Duett · Schritt ${payload.step} · Du bist dran!`;
        $('drawWord').textContent = state.currentWord;
        $('btnRerollWord').classList.remove('hidden');
        $('btnFinishDraw').classList.remove('hidden');
        const playerCount = Math.max(2, online.players.length || state.duet.players.length);
        $('btnFinishDraw').textContent = (payload.step % playerCount === 0) ? 'Fertig! Ergebnis zeigen' : 'Fertig! Weitergeben';
        $('btnExportPng').classList.add('hidden');
        if (payload.baseImageUrl) {
          loadCanvasFromUrl(payload.baseImageUrl);
        } else {
          resetCanvas();
        }
        renderToolbar();
        showScreen('draw');
        startTimer(state.settings.duration);
      } else {
        stopTimer();
        $('btnRerollWord').classList.add('hidden');
        $('waitingBadge').textContent = `Online-Duett · Schritt ${payload.step}`;
        $('waitingTitle').textContent = `${payload.activePlayerName} zeichnet gerade...`;
        $('waitingDesc').textContent = 'Danach bekommst du das Bild und deinen Begriff!';
        showScreen('waiting');
      }
    });

    channel.on('broadcast', { event: 'duet_word_update' }, ({ payload }) => {
      if (Array.isArray(payload.words)) state.duet.words = payload.words;
      if (payload.word && state.duet.step === payload.step) {
        state.currentWord = payload.word;
      }
    });

    channel.on('broadcast', { event: 'duet_result' }, ({ payload }) => {
      stopTimer();
      online.phase = 'duet_result';
      state.duet.words = payload.words || state.duet.words;
      state.duet.baseImageUrl = payload.imageUrl;
      state.duet.step = payload.step || state.duet.step;
      $('duetResultWords').textContent = state.duet.words.join(' + ');
      $('duetResultImg').src = payload.imageUrl;
      $('duetResultPlayers').textContent = `Gemeinsam gemalt von ${state.duet.players.join(', ')}`;
      $('btnRerollWord').classList.add('hidden');
      showScreen('duet-result');
    });

    channel.subscribe(async (status) => {
      if (status === 'SUBSCRIBED') {
        online.phase = 'duet_lobby';
        await channel.track({
          id: online.meId,
          name: online.meName,
          isHost: online.isHost,
          joinedAt: Date.now()
        });
        $('waitingBadge').textContent = `Duett-Raum: ${online.roomCode}`;
        $('waitingTitle').textContent = isHost ? 'Warte auf deinen Mitspieler...' : 'Verbunden!';
        $('waitingDesc').textContent = isHost
          ? `Teile den Code ${online.roomCode}. Sobald alle beigetreten sind (mind. 2), starte das Spiel!`
          : 'Warte darauf, dass der Host startet...';
        renderDuetOnlineLobbyList();
        showScreen('waiting');
      }
    });
    online.channel = channel;
  }

  $('btnDuetOnlineCreate').addEventListener('click', () => {
    joinDuetOnlineRoom(generateRoomCode(), true);
  });

  $('btnDuetOnlineJoin').addEventListener('click', () => {
    const code = $('duetOnlineRoom').value.trim().toUpperCase();
    if (!code) {
      $('duetOnlineStatus').textContent = 'Bitte einen Raum-Code eingeben.';
      return;
    }
    joinDuetOnlineRoom(code, false);
  });

  $('btnRerollWord').addEventListener('click', () => {
    if (state.mode !== 'duet') return;
    const entry = pickWord();
    state.currentWord = entry.word;
    if (state.duet.words.length >= state.duet.step) {
      state.duet.words[state.duet.step - 1] = entry.word;
    } else {
      state.duet.words.push(entry.word);
    }
    $('drawWord').textContent = entry.word;
    if (state.duet.isOnline && online.channel) {
      online.channel.send({
        type: 'broadcast',
        event: 'duet_word_update',
        payload: { step: state.duet.step, word: entry.word, words: state.duet.words }
      });
    }
  });

  // Optional: Noch eine Runde am selben Bild weiterzeichnen
  $('btnDuetContinue').addEventListener('click', () => {
    const currentImg = $('duetResultImg').src;
    if (!currentImg) return;
    if (state.duet.isOnline && online.channel) {
      const nextStep = state.duet.step + 1;
      const entry = pickWord();
      const nextWords = [...state.duet.words, entry.word];
      const nextPalette = buildDifferentPalette(state.duet.lastPalette, entry.colors);
      const nextIdx = (nextStep - 1) % Math.max(1, online.players.length);
      const nextPlayer = online.players[nextIdx] || { id: online.meId, name: online.meName };
      online.channel.send({
        type: 'broadcast',
        event: 'duet_turn',
        payload: {
          step: nextStep,
          activePlayerId: nextPlayer.id,
          activePlayerName: nextPlayer.name,
          word: entry.word,
          words: nextWords,
          palette: nextPalette,
          duration: state.settings.duration,
          baseImageUrl: currentImg
        }
      });
    } else {
      startLocalDuetStep(currentImg);
    }
  });

  $('btnDuetAgain').addEventListener('click', () => {
    if (state.duet.isOnline && online.channel) {
      const entry = pickWord();
      const pal = buildRoundPalette(entry.colors);
      const firstPlayer = online.players[0] || { id: online.meId, name: online.meName };
      online.channel.send({
        type: 'broadcast',
        event: 'duet_turn',
        payload: {
          step: 1,
          activePlayerId: firstPlayer.id,
          activePlayerName: firstPlayer.name,
          word: entry.word,
          words: [entry.word],
          palette: pal,
          duration: state.settings.duration,
          baseImageUrl: null
        }
      });
    } else {
      showScreen('duet-setup');
    }
  });

  $('btnDuetExport').addEventListener('click', async () => {
    const dataUrl = $('duetResultImg').src;
    const title = state.duet.words.join(' + ') || 'Maysterwerk Duett';
    if (navigator.canShare) {
      try {
        const res = await fetch(dataUrl);
        const blob = await res.blob();
        const file = new File([blob], 'maysterwerk-duett.png', { type: 'image/png' });
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title });
          return;
        }
      } catch {}
    }
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = 'maysterwerk-duett.png';
    a.click();
  });

  // Online-Raum mit fester Supabase Realtime Verbindung

  function generateRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
    return code;
  }

  function broadcastLobbySync() {
    if (!online.channel || !online.isHost) return;
    online.channel.send({
      type: 'broadcast',
      event: 'lobby_sync',
      payload: {
        rounds: state.settings.rounds,
        duration: state.settings.duration,
        colorCount: state.settings.colorCount,
        categories: state.settings.categories,
        extraTimeMap: online.extraTimeMap
      }
    });
  }

  function renderOnlineLobbySettings() {
    const rWrap = $('onlineRoundsPills');
    rWrap.innerHTML = '';
    ROUND_OPTIONS.forEach((r) => {
      const b = document.createElement('button');
      b.className = `pill ${state.settings.rounds === r ? 'active' : ''}`;
      b.textContent = `${r} Runden`;
      b.onclick = () => { state.settings.rounds = r; renderOnlineLobbySettings(); broadcastLobbySync(); };
      rWrap.appendChild(b);
    });
    const tWrap = $('onlineTimePills');
    tWrap.innerHTML = '';
    TIME_OPTIONS.forEach((t) => {
      const b = document.createElement('button');
      b.className = `pill ${state.settings.duration === t ? 'active' : ''}`;
      b.textContent = `${t} s`;
      b.onclick = () => { state.settings.duration = t; renderOnlineLobbySettings(); broadcastLobbySync(); };
      tWrap.appendChild(b);
    });
    $('onlineColorCountRange').value = String(state.settings.colorCount);
    $('onlineColorCountLabel').textContent = String(state.settings.colorCount);
    renderCategoryPillsInto($('onlineCategoryPills'));
  }

  $('onlineColorCountRange').addEventListener('input', (e) => {
    state.settings.colorCount = Number(e.target.value);
    $('onlineColorCountLabel').textContent = String(state.settings.colorCount);
  });

  function renderOnlinePlayerList() {
    const wrap = $('onlinePlayerList');
    wrap.innerHTML = '';
    online.players.forEach((p) => {
      const hasExtra = !!online.extraTimeMap[p.id];
      const row = document.createElement('div');
      row.className = 'player-item';
      if (online.isHost) {
        row.innerHTML = `
          <span class="player-name">${escapeHtml(p.name)} ${p.isHost ? '👑' : ''}</span>
          <button class="toggle-chip ${hasExtra ? 'active' : ''}" data-online-extra="${escapeHtml(p.id)}">+10s</button>
        `;
      } else {
        row.innerHTML = `
          <span class="player-name">${escapeHtml(p.name)} ${p.isHost ? '👑' : ''}</span>
          <span class="hint">${hasExtra ? '+10s' : ''}</span>
        `;
      }
      wrap.appendChild(row);
    });
    if (online.isHost) {
      wrap.querySelectorAll('[data-online-extra]').forEach((btn) => {
        btn.onclick = () => {
          const pid = btn.dataset.onlineExtra;
          online.extraTimeMap[pid] = !online.extraTimeMap[pid];
          renderOnlinePlayerList();
          broadcastLobbySync();
        };
      });
    }
    $('btnOnlineStart').classList.toggle('hidden', !online.isHost || online.players.length < 3);
    $('onlineHostSettings').classList.toggle('hidden', !online.isHost);
    $('onlineLobbyWait').classList.toggle('hidden', online.isHost);
  }

  function leaveOnlineChannel() {
    if (online.channel && sb) {
      sb.removeChannel(online.channel);
      online.channel = null;
    }
  }

  async function joinOnlineRoom(roomCode, isHost) {
    if (!sb) {
      $('onlineStatus').textContent = 'Supabase Client konnte nicht geladen werden (offline?).';
      return;
    }
    const name = $('onlineName').value.trim();
    if (!name) {
      $('onlineStatus').textContent = 'Bitte zuerst deinen Namen eingeben.';
      return;
    }
    leaveOnlineChannel();
    online.roomCode = roomCode.toUpperCase();
    online.meName = name;
    online.isHost = isHost;
    online.submissions = {};
    online.votes = {};
    $('onlineStatus').textContent = `Verbinde mit Raum ${online.roomCode}...`;

    const channel = sb.channel(`maysterwerke-${online.roomCode}`, {
      config: { presence: { key: online.meId }, broadcast: { self: true } }
    });

    function checkOnlineDrawCompletion() {
      if (!online.isHost || online.phase !== 'drawing' && online.phase !== 'waiting_draw') return;
      const expected = online.activePlayerIds.length ? online.activePlayerIds : state.players.map((p) => p.id);
      const presentIds = new Set(online.players.map((p) => p.id));
      const stillInRound = expected.filter((id) => presentIds.has(id) || !!online.submissions[id]);
      const allDone = stillInRound.length > 0 && stillInRound.every((id) => !!online.submissions[id]);
      if (allDone) {
        online.activePlayerIds = stillInRound;
        const validIds = stillInRound.filter((id) => online.submissions[id] && online.submissions[id].hasInk);
        online.channel.send({
          type: 'broadcast',
          event: 'start_voting',
          payload: { isRunoff: false, candidateIds: validIds }
        });
      }
    }

    function checkOnlineVoteCompletion() {
      if (!online.isHost || (online.phase !== 'voting' && online.phase !== 'waiting_vote')) return;
      const expected = online.activePlayerIds.length ? online.activePlayerIds : state.players.map((p) => p.id);
      const presentIds = new Set(online.players.map((p) => p.id));
      const stillInRound = expected.filter((id) => presentIds.has(id) || !!online.votes[id]);
      const allVoted = stillInRound.length > 0 && stillInRound.every((id) => !!online.votes[id]);
      if (allVoted) {
        const counts = {};
        state.voteCandidates.forEach((id) => { counts[id] = 0; });
        Object.values(online.votes).forEach((tid) => {
          if (counts[tid] !== undefined) counts[tid] += 1;
        });
        let maxV = -1;
        Object.values(counts).forEach((v) => { if (v > maxV) maxV = v; });
        const leaders = Object.keys(counts).filter((id) => counts[id] === maxV);
        // Update host scoreMap before broadcasting
        leaders.forEach((id) => {
          online.scoreMap[id] = (online.scoreMap[id] || 0) + 1;
        });
        online.channel.send({
          type: 'broadcast',
          event: 'round_result',
          payload: { leaders, counts, isRunoff: false, scoreMap: online.scoreMap }
        });
      }
    }

    channel.on('presence', { event: 'sync' }, () => {
      const pState = channel.presenceState();
      const list = [];
      Object.values(pState).forEach((entries) => {
        if (entries && entries[0]) list.push(entries[0]);
      });
      // Keep stable order & restore persistent scores on reconnect
      state.players.forEach((pl) => {
        if (typeof pl.score === 'number') {
          online.scoreMap[pl.id] = Math.max(online.scoreMap[pl.id] || 0, pl.score);
        }
      });
      online.players = list.sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0));
      state.players = online.players.map((p) => ({
        id: p.id,
        name: p.name,
        extraTime: !!online.extraTimeMap[p.id],
        score: online.scoreMap[p.id] || 0
      }));
      renderOnlinePlayerList();
      if (online.isHost) {
        checkOnlineDrawCompletion();
        checkOnlineVoteCompletion();
      }
    });

    channel.on('broadcast', { event: 'lobby_sync' }, ({ payload }) => {
      if (typeof payload.rounds === 'number') state.settings.rounds = payload.rounds;
      if (typeof payload.duration === 'number') state.settings.duration = payload.duration;
      if (typeof payload.colorCount === 'number') state.settings.colorCount = payload.colorCount;
      if (Array.isArray(payload.categories)) state.settings.categories = payload.categories;
      if (payload.extraTimeMap && typeof payload.extraTimeMap === 'object') {
        online.extraTimeMap = payload.extraTimeMap;
      }
      if (payload.scoreMap && typeof payload.scoreMap === 'object') {
        Object.entries(payload.scoreMap).forEach(([id, sc]) => {
          online.scoreMap[id] = Math.max(online.scoreMap[id] || 0, Number(sc) || 0);
          const p = state.players.find((pl) => pl.id === id);
          if (p) p.score = online.scoreMap[id];
        });
      }
      renderOnlineLobbySettings();
      renderOnlinePlayerList();
    });

    channel.on('broadcast', { event: 'round_start' }, ({ payload }) => {
      state.mode = 'online';
      state.round = payload.round;
      state.settings.rounds = payload.totalRounds;
      state.settings.duration = payload.duration;
      if (Array.isArray(payload.categories)) state.settings.categories = payload.categories;
      if (payload.extraTimeMap && typeof payload.extraTimeMap === 'object') {
        online.extraTimeMap = payload.extraTimeMap;
      }
      online.activePlayerIds = Array.isArray(payload.activePlayerIds)
        ? payload.activePlayerIds
        : state.players.map((p) => p.id);
      online.phase = 'drawing';
      online.lastRoundStart = payload;
      state.currentWord = payload.word;
      state.currentPalette = payload.palette;
      state.isRunoff = false;
      online.submissions = {};
      online.votes = {};
      state.color = state.currentPalette[0];
      state.eraser = false;
      $('drawSub').textContent = `Runde ${state.round}/${state.settings.rounds} · Online`;
      $('drawWord').textContent = state.currentWord;
      $('btnFinishDraw').classList.remove('hidden');
      $('btnExportPng').classList.add('hidden');
      resetCanvas();
      renderToolbar();
      showScreen('draw');
      const extraSec = online.extraTimeMap[online.meId] ? 10 : 0;
      startTimer(state.settings.duration + extraSec);
    });

    channel.on('broadcast', { event: 'draw_submit' }, ({ payload }) => {
      online.submissions[payload.playerId] = {
        dataUrl: payload.dataUrl,
        hasInk: payload.hasInk
      };
      const expected = online.activePlayerIds.length ? online.activePlayerIds : state.players.map((p) => p.id);
      const doneCount = expected.filter((id) => !!online.submissions[id]).length;
      if (online.isHost) {
        checkOnlineDrawCompletion();
      } else {
        $('waitingDesc').textContent = `${doneCount} / ${expected.length} Bilder abgegeben...`;
      }
    });

    channel.on('broadcast', { event: 'start_voting' }, ({ payload }) => {
      online.phase = 'voting';
      online.lastVotePayload = payload;
      state.isRunoff = payload.isRunoff;
      state.voteCandidates = payload.candidateIds;
      online.votes = {};
      state.submissions = Object.entries(online.submissions).map(([pid, s]) => ({
        playerId: pid,
        dataUrl: s.dataUrl,
        hasInk: s.hasInk
      }));

      if (payload.candidateIds.length <= 1) {
        $('resultBadge').textContent = `Runde ${state.round} / ${state.settings.rounds}`;
        $('resultTitle').textContent = 'Zu wenige Bilder';
        $('resultDesc').textContent = 'Weniger als 2 Bilder gezeichnet – keine Punkte.';
        $('resultWinners').innerHTML = '';
        renderScoreboard('scoreboard');
        $('btnNextRound').classList.toggle('hidden', !online.isHost);
        showScreen('result');
        return;
      }

      const eligible = payload.candidateIds.filter((id) => id !== online.meId);
      if (!eligible.length) {
        $('waitingBadge').textContent = 'Abstimmung';
        $('waitingTitle').textContent = 'Du hast kein fremdes Bild zur Wahl';
        $('waitingDesc').textContent = 'Warte auf die Stimmen der anderen...';
        showScreen('waiting');
        return;
      }

      $('galleryTitle').textContent = state.isRunoff ? '⚡ Stichwahl' : 'Galerie-Voting';
      $('gallerySub').textContent = `Begriff: ${state.currentWord}`;
      $('galleryVoterBadge').textContent = online.meName;
      const grid = $('galleryGrid');
      grid.innerHTML = '';
      grid.dataset.locked = '0';

      [...eligible].sort(() => Math.random() - 0.5).forEach((pid, idx) => {
        const sub = online.submissions[pid];
        if (!sub) return;
        const card = document.createElement('div');
        card.className = 'art-card';
        card.innerHTML = `
          <img src="${sub.dataUrl}" alt="Bild ${idx + 1}" />
          <button class="btn btn-primary btn-sm btn-block">Stimme geben</button>
        `;
        card.querySelector('button').onclick = () => {
          if (grid.dataset.locked === '1') return;
          grid.dataset.locked = '1';
          grid.querySelectorAll('.art-card').forEach((c) => {
            c.querySelector('button').disabled = true;
            if (c !== card) c.classList.add('dimmed');
          });
          card.classList.add('voted');
          const pop = document.createElement('div');
          pop.className = 'vote-pop';
          pop.textContent = '👍';
          card.appendChild(pop);

          online.channel.send({
            type: 'broadcast',
            event: 'vote_cast',
            payload: { voterId: online.meId, targetId: pid }
          });

          setTimeout(() => {
            grid.dataset.locked = '0';
            if (Object.keys(online.votes).length < state.players.length) {
              $('waitingBadge').textContent = 'Abstimmung';
              $('waitingTitle').textContent = 'Stimme abgegeben!';
              $('waitingDesc').textContent = 'Warte auf die anderen Spieler...';
              online.phase = 'waiting_vote';
              showScreen('waiting');
            }
          }, 700);
        };
        grid.appendChild(card);
      });
      showScreen('gallery');
    });

    channel.on('broadcast', { event: 'vote_cast' }, ({ payload }) => {
      online.votes[payload.voterId] = payload.targetId;
      if (online.isHost) { checkOnlineVoteCompletion(); }
      if (false && Object.keys(online.votes).length >= state.players.length) {
        const counts = {};
        state.voteCandidates.forEach((id) => { counts[id] = 0; });
        Object.values(online.votes).forEach((tid) => {
          counts[tid] = (counts[tid] || 0) + 1;
        });
        let maxV = -1;
        Object.values(counts).forEach((v) => { if (v > maxV) maxV = v; });
        const leaders = Object.keys(counts).filter((id) => counts[id] === maxV);
        online.channel.send({
          type: 'broadcast',
          event: 'round_result',
          payload: { leaders, counts, isRunoff: false }
        });
      }
    });

    channel.on('broadcast', { event: 'round_result' }, ({ payload }) => {
      online.phase = 'result';
      payload.leaders.forEach((id) => {
        online.scoreMap[id] = (online.scoreMap[id] || 0) + 1;
        const p = state.players.find((pl) => pl.id === id);
        if (p) p.score = online.scoreMap[id];
      });
      if (payload.scoreMap && typeof payload.scoreMap === 'object') {
        Object.entries(payload.scoreMap).forEach(([id, sc]) => {
          online.scoreMap[id] = Math.max(online.scoreMap[id] || 0, Number(sc) || 0);
          const p = state.players.find((pl) => pl.id === id);
          if (p) p.score = online.scoreMap[id];
        });
      }
      state.votes = payload.counts;
      const winnerNames = payload.leaders.map((id) => state.players.find((p) => p.id === id)?.name || id).join(' & ');
      $('resultBadge').textContent = payload.isRunoff ? '⚡ Ergebnis der Stichwahl' : `Runde ${state.round} / ${state.settings.rounds}`;
      $('resultTitle').textContent = payload.leaders.length > 1 ? `Unentschieden: ${winnerNames}` : `Sieger: ${winnerNames}`;
      $('resultDesc').textContent = `Begriff „${state.currentWord}“ · +1 Punkt für ${winnerNames}`;
      const winGrid = $('resultWinners');
      winGrid.innerHTML = '';
      payload.leaders.forEach((id) => {
        const sub = online.submissions[id];
        const p = state.players.find((pl) => pl.id === id);
        if (!sub || !p) return;
        const c = document.createElement('div');
        c.className = 'art-card voted';
        c.innerHTML = `<img src="${sub.dataUrl}" alt="${escapeHtml(p.name)}" /><div style="text-align:center;font-weight:700;">${escapeHtml(p.name)} (${payload.counts[id] || 0} Stimmen)</div>`;
        winGrid.appendChild(c);
      });
      renderScoreboard('scoreboard');
      $('btnNextRound').textContent = state.round >= state.settings.rounds ? 'Endstand anzeigen 🏆' : 'Nächste Runde';
      $('btnNextRound').classList.toggle('hidden', !online.isHost);
      showScreen('result');
    });

    channel.on('broadcast', { event: 'game_over' }, () => {
      const sorted = [...state.players].sort((a, b) => b.score - a.score);
      const top = sorted[0]?.score ?? 0;
      const champs = sorted.filter((p) => p.score === top).map((p) => p.name).join(' & ');
      $('finalWinner').textContent = `${champs}!`;
      renderScoreboard('finalScoreboard');
      showScreen('gameover');
    });

    channel.subscribe(async (status) => {
      if (status === 'SUBSCRIBED') {
        await channel.track({
          id: online.meId,
          name: online.meName,
          extraTime: online.meExtra,
          isHost: online.isHost,
          joinedAt: Date.now()
        });
        $('lobbyRoomCode').textContent = online.roomCode;
        renderOnlineLobbySettings();
        renderOnlinePlayerList();
        showScreen('online-lobby');
      }
    });
    online.channel = channel;
  }

  $('btnOnlineCreate').addEventListener('click', () => {
    joinOnlineRoom(generateRoomCode(), true);
  });

  $('btnOnlineJoin').addEventListener('click', () => {
    const code = $('onlineRoom').value.trim().toUpperCase();
    if (!code) {
      $('onlineStatus').textContent = 'Bitte einen Raum-Code eingeben.';
      return;
    }
    joinOnlineRoom(code, false);
  });

  function sendOnlineRoundStart(roundNum) {
    const entry = pickWord();
    const palette = buildRoundPalette(entry.colors);
    const activePlayerIds = online.players.map((p) => p.id);
    online.channel.send({
      type: 'broadcast',
      event: 'round_start',
      payload: {
        round: roundNum,
        totalRounds: state.settings.rounds,
        duration: state.settings.duration,
        categories: state.settings.categories,
        extraTimeMap: online.extraTimeMap,
        scoreMap: online.scoreMap,
        activePlayerIds,
        word: entry.word,
        palette
      }
    });
  }

  $('btnOnlineStart').addEventListener('click', () => {
    online.scoreMap = {};
    state.players.forEach((p) => { p.score = 0; });
    state.usedWords.clear();
    sendOnlineRoundStart(1);
  });

  // Canvas engine
  const canvas = $('drawCanvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  function resetCanvas() {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    state.history = [];
    state.hasInk = false;
    saveSnapshot();
  }

  function loadCanvasFromUrl(url) {
    const img = new Image();
    img.onload = () => {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0);
      state.history = [];
      state.hasInk = true;
      saveSnapshot();
      state.duet.baseHistoryIndex = 0;
    };
    img.src = url;
  }

  function saveSnapshot() {
    if (state.history.length > 20) state.history.shift();
    state.history.push(canvas.toDataURL('image/png'));
  }

  function getPos(e) {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY
    };
  }


  let toastTimer = null;
  function showCanvasToast(msg) {
    const el = $('canvasToast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2100);
  }

  function hexToRgba(hex) {
    const clean = hex.replace('#', '');
    const n = parseInt(clean, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
  }

  function colorsMatch(data, idx, tr, tg, tb, ta, tol) {
    return (
      Math.abs(data[idx] - tr) <= tol &&
      Math.abs(data[idx + 1] - tg) <= tol &&
      Math.abs(data[idx + 2] - tb) <= tol &&
      Math.abs(data[idx + 3] - ta) <= tol
    );
  }

  // Returns true if filled, false if area was open (touched canvas border) or unchanged
  function floodFill(startX, startY, fillHex) {
    const w = canvas.width;
    const h = canvas.height;
    const sx = Math.max(0, Math.min(w - 1, Math.round(startX)));
    const sy = Math.max(0, Math.min(h - 1, Math.round(startY)));

    const img = ctx.getImageData(0, 0, w, h);
    const data = img.data;
    const startIdx = (sy * w + sx) * 4;
    const tr = data[startIdx];
    const tg = data[startIdx + 1];
    const tb = data[startIdx + 2];
    const ta = data[startIdx + 3];

    const [fr, fg, fb, fa] = hexToRgba(fillHex);
    const tol = 58;

    if (colorsMatch(data, startIdx, fr, fg, fb, fa, 14)) {
      return true; // already same color
    }

    const visited = new Uint8Array(w * h);
    const fillMask = new Uint8Array(w * h);
    const stack = [sy * w + sx];
    const filledPixels = [];
    let touchedBorder = false;

    while (stack.length > 0) {
      const p = stack.pop();
      if (visited[p]) continue;
      visited[p] = 1;

      const x = p % w;
      const y = (p - x) / w;
      const idx = p * 4;

      if (!colorsMatch(data, idx, tr, tg, tb, ta, tol)) continue;

      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) {
        touchedBorder = true;
        break;
      }

      fillMask[p] = 1;
      filledPixels.push(p);
      stack.push(p - 1);
      stack.push(p + 1);
      stack.push(p - w);
      stack.push(p + w);
    }

    if (touchedBorder) {
      showCanvasToast('Linie nicht geschlossen – Fläche kann nicht gefüllt werden');
      return false;
    }

    // 1. Kernfläche füllen
    for (let i = 0; i < filledPixels.length; i++) {
      const p = filledPixels[i];
      const idx = p * 4;
      data[idx] = fr;
      data[idx + 1] = fg;
      data[idx + 2] = fb;
      data[idx + 3] = fa;
    }

    // 2. Echte morphologische Dilatation (2px in 8-Nachbarschaft) auf Basis von fillMask:
    // Ignoriert `visited` vollständig, sodass auch vom BFS abgelehnte Anti-Aliasing-Randpixel
    // lückenlos mit der Füllfarbe überdeckt werden.
    let frontier = filledPixels;
    for (let pass = 0; pass < 2; pass++) {
      const nextFrontier = [];
      for (let i = 0; i < frontier.length; i++) {
        const p = frontier[i];
        const x = p % w;
        const y = (p - x) / w;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = x + dx;
            if (nx < 0 || nx >= w) continue;
            const np = ny * w + nx;
            if (fillMask[np] === 0) {
              fillMask[np] = 1;
              const nIdx = np * 4;
              data[nIdx] = fr;
              data[nIdx + 1] = fg;
              data[nIdx + 2] = fb;
              data[nIdx + 3] = fa;
              nextFrontier.push(np);
            }
          }
        }
      }
      frontier = nextFrontier;
    }

    ctx.putImageData(img, 0, 0);
    if (!state.eraser) state.hasInk = true;
    saveSnapshot();
    return true;
  }

  let lastTapTime = 0;
  let lastTapPt = null;

  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    state.drawing = true;
    const pt = getPos(e);
    const now = Date.now();
    if (lastTapPt && now - lastTapTime < 340) {
      const dist = Math.hypot(pt.x - lastTapPt.x, pt.y - lastTapPt.y);
      if (dist < 32) {
        lastTapTime = 0;
        lastTapPt = null;
        state.drawing = false;
        // Vorherigen Snapshot (vor dem 1. Tipp) wiederherstellen, damit kein Tipp-Punkt/Ring bleibt
        if (state.history.length >= 2) {
          const prevUrl = state.history[state.history.length - 2];
          const img = new Image();
          img.onload = () => {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, 0, 0);
            state.history.pop();
            const fillCol = state.eraser ? '#ffffff' : state.color;
            floodFill(pt.x, pt.y, fillCol);
          };
          img.src = prevUrl;
          return;
        }
        const fillCol = state.eraser ? '#ffffff' : state.color;
        floodFill(pt.x, pt.y, fillCol);
        return;
      }
    }
    lastTapTime = now;
    lastTapPt = pt;
    state.lastPt = pt;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, state.size / 2, 0, Math.PI * 2);
    ctx.fillStyle = state.eraser ? '#ffffff' : state.color;
    ctx.fill();
    if (!state.eraser) state.hasInk = true;
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!state.drawing) return;
    e.preventDefault();
    const pt = getPos(e);
    ctx.beginPath();
    ctx.moveTo(state.lastPt.x, state.lastPt.y);
    ctx.lineTo(pt.x, pt.y);
    ctx.strokeStyle = state.eraser ? '#ffffff' : state.color;
    ctx.lineWidth = state.size;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
    state.lastPt = pt;
    if (!state.eraser) state.hasInk = true;
  });

  const endStroke = () => {
    if (!state.drawing) return;
    state.drawing = false;
    saveSnapshot();
  };
  canvas.addEventListener('pointerup', endStroke);
  canvas.addEventListener('pointercancel', endStroke);

  function renderToolbar() {
    const pal = $('colorPalette');
    pal.innerHTML = '';
    state.currentPalette.forEach((hex) => {
      const s = document.createElement('button');
      s.className = `color-swatch ${!state.eraser && state.color === hex ? 'active' : ''}`;
      s.style.background = hex;
      s.onclick = () => { state.eraser = false; state.color = hex; renderToolbar(); };
      pal.appendChild(s);
    });

    const sizes = $('sizePicker');
    sizes.innerHTML = '';
    BRUSH_SIZES.forEach((sz) => {
      const b = document.createElement('button');
      b.className = `size-btn ${state.size === sz ? 'active' : ''}`;
      b.innerHTML = `<span class="size-dot" style="width:${Math.max(6, sz)}px;height:${Math.max(6, sz)}px;"></span>`;
      b.onclick = () => { state.size = sz; renderToolbar(); };
      sizes.appendChild(b);
    });

    $('btnEraser').classList.toggle('btn-primary', state.eraser);
  }

  $('btnEraser').onclick = () => { state.eraser = !state.eraser; renderToolbar(); };
  $('btnUndo').onclick = () => {
    const minLen = state.mode === 'duet' && state.duet.step >= 2 && state.duet.baseImageUrl ? Math.max(1, state.duet.baseHistoryIndex + 1) : 1;
    if (state.history.length <= minLen) return;
    state.history.pop();
    const img = new Image();
    img.onload = () => ctx.drawImage(img, 0, 0);
    img.src = state.history[state.history.length - 1];
  };
  $('btnClear').onclick = () => {
    if (state.mode === 'duet' && state.duet.step >= 2 && state.duet.baseImageUrl) {
      loadCanvasFromUrl(state.duet.baseImageUrl);
    } else {
      resetCanvas();
    }
  };

  // Free Draw
  function startFreeDraw() {
    stopTimer();
    state.currentPalette = FULL_PALETTE.slice();
    state.color = FULL_PALETTE[0];
    state.eraser = false;
    $('drawSub').textContent = 'Freies Malen';
    $('drawWord').textContent = 'Lass deiner Kreativität freien Lauf!';
    $('drawTimer').textContent = '∞';
    $('drawTimer').classList.remove('urgent');
    $('btnFinishDraw').classList.add('hidden');
    $('btnExportPng').classList.remove('hidden');
    resetCanvas();
    renderToolbar();
    showScreen('draw');
  }

  $('btnExportPng').onclick = async () => {
    const dataUrl = canvas.toDataURL('image/png');
    if (navigator.canShare) {
      try {
        const res = await fetch(dataUrl);
        const blob = await res.blob();
        const file = new File([blob], 'maysterwerk.png', { type: 'image/png' });
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: 'Mein Maysterwerk' });
          return;
        }
      } catch {}
    }
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = 'maysterwerk.png';
    a.click();
  };

  // Pass & Play Flow
  $('btnStartGame').addEventListener('click', () => {
    if (state.players.length < 3) {
      alert('Für das normale Mal-Battle werden mindestens 3 Spieler benötigt. Zu zweit probiert gerne „Bild weiterzeichnen“!');
      return;
    }
    state.players.forEach((p) => { p.score = 0; });
    state.round = 1;
    state.usedWords.clear();
    startRound();
  });

  function startRound() {
    const entry = pickWord();
    state.currentWord = entry.word;
    state.currentPalette = buildRoundPalette(entry.colors);
    state.submissions = [];
    state.turnIndex = 0;
    state.isRunoff = false;
    showHandoff();
  }

  function showHandoff() {
    const p = state.players[state.turnIndex];
    $('handoffRound').textContent = `Runde ${state.round} / ${state.settings.rounds}`;
    $('handoffPlayer').textContent = `${p.name} ist dran!`;
    $('handoffExtra').classList.toggle('hidden', !p.extraTime);
    showScreen('handoff');
  }

  $('btnRevealWord').onclick = () => {
    if (state.mode === 'duet') {
      const pCount = Math.max(2, state.duet.players.length);
      const pIdx = (state.duet.step - 1) % pCount;
      const pname = state.duet.players[pIdx] || `Spieler ${pIdx + 1}`;
      const isLastInRound = (state.duet.step % pCount === 0);
      state.color = state.currentPalette[0];
      state.eraser = false;
      $('drawSub').textContent = `Bild weiterzeichnen · Schritt ${state.duet.step} · ${pname}`;
      $('drawWord').textContent = state.currentWord;
      $('btnRerollWord').classList.remove('hidden');
      $('btnFinishDraw').classList.remove('hidden');
      $('btnFinishDraw').textContent = isLastInRound ? 'Fertig! Ergebnis zeigen' : 'Fertig! Weitergeben';
      $('btnExportPng').classList.add('hidden');
      if (state.duet.baseImageUrl) {
        loadCanvasFromUrl(state.duet.baseImageUrl);
      } else {
        resetCanvas();
      }
      renderToolbar();
      showScreen('draw');
      startTimer(state.settings.duration);
      return;
    }
    $('btnRerollWord').classList.add('hidden');
    $('btnFinishDraw').textContent = 'Fertig! Abgeben';
    const p = state.players[state.turnIndex];
    state.color = state.currentPalette[0];
    state.eraser = false;
    $('drawSub').textContent = `Runde ${state.round}/${state.settings.rounds} · ${p.name}`;
    $('drawWord').textContent = state.currentWord;
    $('btnFinishDraw').classList.remove('hidden');
    $('btnExportPng').classList.add('hidden');
    resetCanvas();
    renderToolbar();
    showScreen('draw');
    startTimer(state.settings.duration + (p.extraTime ? 10 : 0));
  };

  function startTimer(seconds) {
    stopTimer();
    state.timeLeft = seconds;
    updateTimerUI();
    state.timerId = setInterval(() => {
      state.timeLeft -= 1;
      updateTimerUI();
      if (state.timeLeft <= 0) {
        submitDrawing();
      }
    }, 1000);
  }

  function stopTimer() {
    if (state.timerId) {
      clearInterval(state.timerId);
      state.timerId = null;
    }
  }

  function updateTimerUI() {
    const el = $('drawTimer');
    el.textContent = String(Math.max(0, state.timeLeft));
    el.classList.toggle('urgent', state.timeLeft <= 5);
  }

  $('btnFinishDraw').onclick = () => submitDrawing();

  function submitDrawing() {
    stopTimer();
    if (state.mode === 'duet') {
      const currentImgUrl = canvas.toDataURL('image/png');
      const pCount = state.duet.isOnline
        ? Math.max(2, online.players.length)
        : Math.max(2, state.duet.players.length);
      const isLastInRound = (state.duet.step % pCount === 0);
      if (state.duet.isOnline && online.channel) {
        if (!isLastInRound) {
          const nextStep = state.duet.step + 1;
          const entry = pickWord();
          const nextWords = [...state.duet.words, entry.word];
          const nextPalette = buildDifferentPalette(state.duet.lastPalette, entry.colors);
          const nextIdx = (nextStep - 1) % Math.max(1, online.players.length);
          const nextPlayer = online.players[nextIdx] || { id: online.meId, name: online.meName };
          online.channel.send({
            type: 'broadcast',
            event: 'duet_turn',
            payload: {
              step: nextStep,
              activePlayerId: nextPlayer.id,
              activePlayerName: nextPlayer.name,
              word: entry.word,
              words: nextWords,
              palette: nextPalette,
              duration: state.settings.duration,
              baseImageUrl: currentImgUrl
            }
          });
        } else {
          online.channel.send({
            type: 'broadcast',
            event: 'duet_result',
            payload: {
              step: state.duet.step,
              words: state.duet.words,
              imageUrl: currentImgUrl
            }
          });
        }
        return;
      }
      if (!isLastInRound) {
        startLocalDuetStep(currentImgUrl);
      } else {
        state.duet.baseImageUrl = currentImgUrl;
        $('duetResultWords').textContent = state.duet.words.join(' + ');
        $('duetResultImg').src = currentImgUrl;
        $('duetResultPlayers').textContent = `Gemeinsam gemalt von ${state.duet.players.join(', ')}`;
        $('btnRerollWord').classList.add('hidden');
        showScreen('duet-result');
      }
      return;
    }
    if (state.mode === 'online' && online.channel) {
      online.channel.send({
        type: 'broadcast',
        event: 'draw_submit',
        payload: {
          playerId: online.meId,
          dataUrl: canvas.toDataURL('image/png'),
          hasInk: state.hasInk
        }
      });
      $('waitingBadge').textContent = `Runde ${state.round} / ${state.settings.rounds}`;
      $('waitingTitle').textContent = 'Bild abgegeben!';
      $('waitingDesc').textContent = 'Warte auf die anderen Spieler...';
      showScreen('waiting');
      return;
    }
    const p = state.players[state.turnIndex];
    state.submissions.push({
      playerId: p.id,
      dataUrl: canvas.toDataURL('image/png'),
      hasInk: state.hasInk
    });
    state.turnIndex += 1;
    if (state.turnIndex < state.players.length) {
      showHandoff();
    } else {
      beginVoting(false, state.submissions.filter((s) => s.hasInk).map((s) => s.playerId));
    }
  }

  function beginVoting(isRunoff, candidateIds) {
    state.isRunoff = isRunoff;
    state.voteCandidates = candidateIds;
    state.votes = {};
    candidateIds.forEach((id) => { state.votes[id] = 0; });

    // Edge case: 0 or 1 valid drawings -> skip gallery
    if (candidateIds.length <= 1) {
      $('resultBadge').textContent = `Runde ${state.round} / ${state.settings.rounds}`;
      $('resultTitle').textContent = 'Zu wenige Bilder';
      $('resultDesc').textContent = 'Es wurden weniger als 2 Bilder gezeichnet – keine Punkte in dieser Runde.';
      $('resultWinners').innerHTML = '';
      renderScoreboard('scoreboard');
      showScreen('result');
      return;
    }

    state.voterIndex = 0;
    showVoteHandoff();
  }

  function showVoteHandoff() {
    const voter = state.players[state.voterIndex];
    const eligible = state.voteCandidates.filter((id) => id !== voter.id);
    if (!eligible.length) {
      advanceVoter();
      return;
    }
    $('voteRoundBadge').textContent = state.isRunoff ? '⚡ Stichwahl' : `Runde ${state.round} Voting`;
    $('votePlayerTitle').textContent = `${voter.name} stimmt ab`;
    showScreen('vote-handoff');
  }

  $('btnOpenGallery').onclick = () => {
    const voter = state.players[state.voterIndex];
    $('galleryTitle').textContent = state.isRunoff ? '⚡ Stichwahl' : 'Galerie-Voting';
    $('gallerySub').textContent = `Begriff: ${state.currentWord}`;
    $('galleryVoterBadge').textContent = voter.name;
    const grid = $('galleryGrid');
    grid.innerHTML = '';

    const eligible = state.voteCandidates.filter((id) => id !== voter.id);
    // Anonymized shuffled order
    const shuffled = [...eligible].sort(() => Math.random() - 0.5);
    shuffled.forEach((pid, idx) => {
      const sub = state.submissions.find((s) => s.playerId === pid);
      const card = document.createElement('div');
      card.className = 'art-card';
      card.innerHTML = `
        <img src="${sub.dataUrl}" alt="Bild ${idx + 1}" />
        <button class="btn btn-primary btn-sm btn-block">Stimme geben</button>
      `;
      card.querySelector('button').onclick = () => {
        if (grid.dataset.locked === '1') return;
        grid.dataset.locked = '1';
        state.votes[pid] = (state.votes[pid] || 0) + 1;

        grid.querySelectorAll('.art-card').forEach((c) => {
          c.querySelector('button').disabled = true;
          if (c !== card) c.classList.add('dimmed');
        });
        card.classList.add('voted');
        const pop = document.createElement('div');
        pop.className = 'vote-pop';
        pop.textContent = '👍';
        card.appendChild(pop);

        setTimeout(() => {
          grid.dataset.locked = '0';
          advanceVoter();
        }, 700);
      };
      grid.appendChild(card);
    });
    showScreen('gallery');
  };

  function advanceVoter() {
    state.voterIndex += 1;
    if (state.voterIndex < state.players.length) {
      showVoteHandoff();
    } else {
      evaluateVotes();
    }
  }

  function evaluateVotes() {
    let maxVotes = -1;
    Object.values(state.votes).forEach((v) => { if (v > maxVotes) maxVotes = v; });
    const leaders = Object.keys(state.votes).filter((id) => state.votes[id] === maxVotes);

    // Bei Unentschieden erhalten alle Spieler mit der höchsten Stimmenanzahl einen Punkt

    leaders.forEach((id) => {
      const p = state.players.find((pl) => pl.id === id);
      if (p) p.score += 1;
    });

    const winnerNames = leaders.map((id) => state.players.find((p) => p.id === id)?.name).join(' & ');
    $('resultBadge').textContent = state.isRunoff ? '⚡ Ergebnis der Stichwahl' : `Runde ${state.round} / ${state.settings.rounds}`;
    $('resultTitle').textContent = leaders.length > 1 ? `Unentschieden: ${winnerNames}` : `Sieger: ${winnerNames}`;
    $('resultDesc').textContent = `Begriff „${state.currentWord}“ · +1 Punkt für ${winnerNames}`;

    const winGrid = $('resultWinners');
    winGrid.innerHTML = '';
    leaders.forEach((id) => {
      const sub = state.submissions.find((s) => s.playerId === id);
      const p = state.players.find((pl) => pl.id === id);
      const c = document.createElement('div');
      c.className = 'art-card voted';
      c.innerHTML = `<img src="${sub.dataUrl}" alt="${escapeHtml(p.name)}" /><div style="text-align:center;font-weight:700;">${escapeHtml(p.name)} (${state.votes[id]} Stimmen)</div>`;
      winGrid.appendChild(c);
    });

    renderScoreboard('scoreboard');
    $('btnNextRound').textContent = state.round >= state.settings.rounds ? 'Endstand anzeigen 🏆' : 'Nächste Runde';
    showScreen('result');
  }

  function renderScoreboard(targetId) {
    const wrap = $(targetId);
    wrap.innerHTML = '';
    const sorted = [...state.players].sort((a, b) => b.score - a.score);
    const top = sorted[0]?.score ?? 0;
    sorted.forEach((p) => {
      const row = document.createElement('div');
      row.className = `scoreboard-row ${p.score === top && top > 0 ? 'leader' : ''}`;
      row.innerHTML = `<span>${escapeHtml(p.name)}</span><span>${p.score} Pkt</span>`;
      wrap.appendChild(row);
    });
  }

  $('btnNextRound').onclick = () => {
    if (state.mode === 'online' && online.channel && online.isHost) {
      if (state.round >= state.settings.rounds) {
        online.channel.send({ type: 'broadcast', event: 'game_over', payload: {} });
      } else {
        sendOnlineRoundStart(state.round + 1);
      }
      return;
    }
    if (state.round >= state.settings.rounds) {
      const sorted = [...state.players].sort((a, b) => b.score - a.score);
      const top = sorted[0].score;
      const champs = sorted.filter((p) => p.score === top).map((p) => p.name).join(' & ');
      $('finalWinner').textContent = `${champs}!`;
      renderScoreboard('finalScoreboard');
      showScreen('gameover');
    } else {
      state.round += 1;
      startRound();
    }
  };

  $('btnPlayAgain').onclick = () => showScreen('setup');

  // Reconnect resilience when screen locks or app switches in Online mode
  document.addEventListener('visibilitychange', () => {
    if (state.mode !== 'online' || !online.roomCode || !online.meName) return;
    if (document.visibilityState === 'visible') {
      clearTimeout(online.reconnectTimer);
      online.reconnectTimer = setTimeout(() => {
        if (!online.channel || online.channel.state !== 'joined') {
          if (online.isDuetRoom) {
            joinDuetOnlineRoom(online.roomCode, online.isHost);
          } else {
            joinOnlineRoom(online.roomCode, online.isHost);
          }
        }
      }, 300);
    }
  });

  // Init
  renderRoundPills();
  renderTimePills();
  renderPlayers();
  loadWords();
})();
