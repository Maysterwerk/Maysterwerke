(() => {
  'use strict';

  const FULL_PALETTE = [
    '#111827', '#ef4444', '#3b82f6', '#22c55e', '#f59e0b',
    '#a855f7', '#ec4899', '#06b6d4', '#84cc16', '#92400e'
  ];
  const BRUSH_SIZES = [4, 10, 20];
  const ROUND_OPTIONS = [3, 5, 7, 10];
  const TIME_OPTIONS = [15, 30, 45, 60];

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
      { id: 'p2', name: 'Spieler 2', extraTime: false, score: 0 }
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
    timeLeft: 0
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

  function pickWord() {
    const cats = state.wordsData.categories;
    const keys = state.settings.categories.includes('ALL')
      ? Object.keys(cats)
      : state.settings.categories;
    let pool = [];
    keys.forEach((k) => {
      if (cats[k]) pool.push(...cats[k].words);
    });
    const unused = pool.filter((w) => !state.usedWords.has(w));
    const source = unused.length ? unused : pool;
    if (!unused.length) state.usedWords.clear();
    const word = source[Math.floor(Math.random() * source.length)];
    state.usedWords.add(word);
    return word;
  }

  function buildRoundPalette() {
    const n = state.settings.colorCount;
    // Always keep dark ink as first option, shuffle the rest
    const rest = FULL_PALETTE.slice(1).sort(() => Math.random() - 0.5);
    return [FULL_PALETTE[0], ...rest.slice(0, Math.max(2, n - 1))];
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

  function renderCategoryPills() {
    if (!state.wordsData) return;
    const wrap = $('categoryPills');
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
      };
      wrap.appendChild(b);
    });
  }

  function renderPlayers() {
    const wrap = $('playerList');
    wrap.innerHTML = '';
    state.players.forEach((p, idx) => {
      const div = document.createElement('div');
      div.className = 'player-item';
      div.innerHTML = `
        <span class="player-name">${escapeHtml(p.name)}</span>
        <div class="row">
          <button class="toggle-chip ${p.extraTime ? 'active' : ''}" data-extra="${idx}">+10s</button>
          ${state.players.length > 2 ? `<button class="btn btn-sm btn-danger" data-del="${idx}">✕</button>` : ''}
        </div>
      `;
      wrap.appendChild(div);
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

  $('modeFree').addEventListener('click', () => {
    state.mode = 'free';
    startFreeDraw();
  });

  // Online placeholder / Supabase Realtime hook
  $('btnOnlineJoin').addEventListener('click', () => {
    const url = $('sbUrl').value.trim();
    const key = $('sbKey').value.trim();
    const name = $('onlineName').value.trim();
    const room = $('onlineRoom').value.trim().toUpperCase();
    if (!url || !key || !name || !room) {
      $('onlineStatus').textContent = 'Bitte alle Felder ausfüllen (Supabase URL, Anon Key, Name, Raum-Code).';
      return;
    }
    localStorage.setItem('mw_sb_url', url);
    localStorage.setItem('mw_sb_key', key);
    $('onlineStatus').textContent = `Konfiguration für Raum "${room}" gespeichert. Lade Supabase Realtime im Deployment nach (siehe README.md).`;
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
    const tol = 32;

    if (colorsMatch(data, startIdx, fr, fg, fb, fa, 12)) {
      return true; // already same color
    }

    const visited = new Uint8Array(w * h);
    const stack = [sy * w + sx];
    const toFill = [];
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

      toFill.push(idx);
      stack.push(p - 1);
      stack.push(p + 1);
      stack.push(p - w);
      stack.push(p + w);
    }

    if (touchedBorder) {
      showCanvasToast('Linie nicht geschlossen – Fläche kann nicht gefüllt werden');
      return false;
    }

    for (let i = 0; i < toFill.length; i++) {
      const idx = toFill[i];
      data[idx] = fr;
      data[idx + 1] = fg;
      data[idx + 2] = fb;
      data[idx + 3] = fa;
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
    if (lastTapPt && now - lastTapTime < 300) {
      const dist = Math.hypot(pt.x - lastTapPt.x, pt.y - lastTapPt.y);
      if (dist < 28) {
        lastTapTime = 0;
        lastTapPt = null;
        state.drawing = false;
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
    if (state.history.length <= 1) return;
    state.history.pop();
    const img = new Image();
    img.onload = () => ctx.drawImage(img, 0, 0);
    img.src = state.history[state.history.length - 1];
  };
  $('btnClear').onclick = () => resetCanvas();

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
    state.players.forEach((p) => { p.score = 0; });
    state.round = 1;
    state.usedWords.clear();
    startRound();
  });

  function startRound() {
    state.currentWord = pickWord();
    state.currentPalette = buildRoundPalette();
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

    if (leaders.length > 1 && !state.isRunoff) {
      beginVoting(true, leaders);
      return;
    }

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

  // Init
  renderRoundPills();
  renderTimePills();
  renderPlayers();
  loadWords();
})();
