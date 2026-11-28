import { PokerScene3D } from './scene3d.js';

const appEl = document.getElementById('app');

const SUIT_SYMBOLS = { s: '♠', h: '♥', d: '♦', c: '♣' };
const RANK_LABELS = {
  2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8',
  9: '9', 10: '10', 11: 'J', 12: 'Q', 13: 'K', 14: 'A',
};

const PRESETS = {
  casual: {
    startingChips: 1000,
    smallBlind: 10,
    bigBlind: 20,
    blindsMode: 'fixed',
    escalateEveryHands: 5,
    turnMode: 'untimed',
    turnSeconds: 30,
  },
  standard: {
    startingChips: 1500,
    smallBlind: 10,
    bigBlind: 20,
    blindsMode: 'fixed',
    escalateEveryHands: 5,
    turnMode: 'timed',
    turnSeconds: 30,
  },
  turbo: {
    startingChips: 500,
    smallBlind: 25,
    bigBlind: 50,
    blindsMode: 'escalating',
    escalateEveryHands: 3,
    turnMode: 'timed',
    turnSeconds: 20,
  },
};

function getClientId() {
  let id = localStorage.getItem('holdem_client_id');
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem('holdem_client_id', id);
  }
  return id;
}

const clientId = getClientId();
let savedName = localStorage.getItem('holdem_name') || '';
let ws = null;
let roomState = null;
let currentCode = '';
let activeModal = null; // null | 'donate' | 'host'
let toastMsg = '';
let toastTimer = null;
let raiseAmount = 0;
let scene3d = null;
let lastPlayShellMounted = false;

function showToast(msg) {
  toastMsg = msg;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastMsg = '';
    renderToastOnly();
  }, 3200);
  renderToastOnly();
}

function renderToastOnly() {
  const existing = document.querySelector('.toast');
  if (existing) existing.remove();
  if (toastMsg) {
    const div = document.createElement('div');
    div.className = 'toast';
    div.textContent = toastMsg;
    document.body.appendChild(div);
  }
}

function send(msg) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function connectToRoom(code, name = '') {
  currentCode = code.toUpperCase();
  if (ws) {
    ws.close();
    ws = null;
  }

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const params = new URLSearchParams({
    clientId,
    name,
  });
  ws = new WebSocket(`${proto}//${location.host}/api/rooms/${currentCode}/ws?${params}`);

  ws.addEventListener('open', () => {
    if (name) {
      send({ type: 'join_lobby', name });
    }
  });

  ws.addEventListener('message', (evt) => {
    const data = JSON.parse(evt.data);
    if (data.type === 'state') {
      const prevTurn = roomState?.players?.find((p) => p.isTurn)?.id;
      roomState = data.state;
      const newTurn = roomState?.players?.find((p) => p.isTurn)?.id;
      if (newTurn !== prevTurn) {
        raiseAmount = 0;
      }
      render();
    } else if (data.type === 'error' || data.type === 'info') {
      showToast(data.message);
    }
  });

  ws.addEventListener('close', () => {
    if (currentCode) {
      setTimeout(() => {
        if (currentCode && (!ws || ws.readyState === WebSocket.CLOSED)) {
          connectToRoom(currentCode, savedName);
        }
      }, 2000);
    }
  });
}

async function createRoom(name) {
  if (!name.trim()) return showToast('Enter your name first.');
  savedName = name.trim();
  localStorage.setItem('holdem_name', savedName);

  const res = await fetch('/api/rooms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hostClientId: clientId }),
  });
  const data = await res.json();
  updateUrl(data.roomCode);
  connectToRoom(data.roomCode, savedName);
}

async function joinRoom(code, name) {
  const cleanCode = code.trim().toUpperCase();
  if (cleanCode.length !== 4) return showToast('Enter a 4-letter room code.');
  if (!name.trim()) return showToast('Enter your name first.');

  const check = await fetch(`/api/rooms/${cleanCode}/exists`).then((r) => r.json());
  if (!check.exists) return showToast(`Room ${cleanCode} not found.`);

  savedName = name.trim();
  localStorage.setItem('holdem_name', savedName);
  updateUrl(cleanCode);
  connectToRoom(cleanCode, savedName);
}

function updateUrl(code) {
  const url = new URL(location.href);
  url.searchParams.set('room', code);
  url.searchParams.delete('tv');
  history.replaceState({}, '', url);
}

function renderCardHtml(card, mini = false) {
  if (!card) {
    return `<div class="playing-card back ${mini ? 'mini' : ''}"></div>`;
  }
  const isRed = card.suit === 'h' || card.suit === 'd';
  return `<div class="playing-card ${isRed ? 'red' : ''} ${mini ? 'mini' : ''}">
    <span>${RANK_LABELS[card.rank]}</span>
    <span>${SUIT_SYMBOLS[card.suit]}</span>
  </div>`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function disposeScene() {
  if (scene3d) {
    scene3d.dispose();
    scene3d = null;
  }
  lastPlayShellMounted = false;
}

function renderHome() {
  disposeScene();
  const hasInviteCode = currentCode.length === 4;

  appEl.innerHTML = `
    <div class="home-wrap">
      <div class="hero">
        <h1>♠ Campbell Hold'em ♥</h1>
        <p>3D Tabletop Texas Hold'em with physical chips &amp; crisp 2D cards.</p>
      </div>

      <div class="name-bar">
        <label for="player-name">1. Your Display Name</label>
        <input id="player-name" type="text" maxlength="20" placeholder="Enter your name (e.g. Alex)" value="${escapeHtml(savedName)}" />
      </div>

      <div class="home-grid">
        <div class="card-box ${hasInviteCode ? '' : 'highlight'}">
          <h2>2A. Host a Table</h2>
          <p>Start a new 2–10 seat table, pick a preset or custom blinds, and invite friends or AI players.</p>
          <div style="margin-top:auto;">
            <button id="btn-create" class="btn-primary">Create New Table</button>
          </div>
        </div>

        <div class="card-box ${hasInviteCode ? 'highlight' : ''}">
          <h2>2B. Join a Table</h2>
          <p>Got a 4-letter room code from a friend? Enter it below to take a seat.</p>
          <label for="join-code">Room Code</label>
          <input id="join-code" class="code-input" type="text" maxlength="4" placeholder="ABCD" value="${escapeHtml(currentCode)}" />
          <button id="btn-join" class="btn-primary">Join Table</button>
        </div>
      </div>
    </div>
  `;

  const nameInput = document.getElementById('player-name');
  document.getElementById('btn-create').onclick = () => {
    createRoom(nameInput.value);
  };
  document.getElementById('btn-join').onclick = () => {
    joinRoom(document.getElementById('join-code').value, nameInput.value);
  };
}

function renderTopBar(s, inGame = false) {
  const blindsText = `${s.game.smallBlind || s.settings.smallBlind}/${s.game.bigBlind || s.settings.bigBlind} (${s.settings.blindsMode === 'escalating' ? 'Escalating' : 'Fixed'})`;
  const timerText = s.settings.turnMode === 'timed' ? `⏱ ${s.settings.turnSeconds}s` : 'Untimed';
  const me = s.players.find((p) => p.isSelf);

  return `
    <header class="topbar">
      <div class="topbar-left">
        <span class="room-pill">ROOM: ${s.code}</span>
        ${s.status === 'playing' ? `<span class="info-pill">Hand #${s.game.handNumber}</span>` : ''}
        <span class="info-pill">Blinds: ${blindsText}</span>
        <span class="info-pill">${timerText}</span>
      </div>
      <div class="topbar-right">
        ${inGame ? `<button id="btn-reset-cam" class="btn-secondary btn-sm">Reset Camera</button>` : ''}
        ${me && me.chips > 0 ? `<button id="btn-donate" class="btn-secondary btn-sm">Donate Chips</button>` : ''}
        ${s.isHost ? `<button id="btn-host-panel" class="btn-secondary btn-sm">Host Controls</button>` : ''}
      </div>
    </header>
  `;
}

function bindTopBarEvents() {
  const camBtn = document.getElementById('btn-reset-cam');
  if (camBtn && scene3d) {
    camBtn.onclick = () => scene3d.resetCamera();
  }
  const donateBtn = document.getElementById('btn-donate');
  if (donateBtn) {
    donateBtn.onclick = () => {
      activeModal = 'donate';
      render();
    };
  }
  const hostBtn = document.getElementById('btn-host-panel');
  if (hostBtn) {
    hostBtn.onclick = () => {
      activeModal = 'host';
      render();
    };
  }
}

function renderSettingsForm(s) {
  const disabled = s.isHost ? '' : 'disabled';
  const inGame = s.status === 'playing' ? 'disabled' : '';
  const escDisabled = !s.isHost || s.settings.blindsMode !== 'escalating' ? 'disabled' : '';
  const secDisabled = !s.isHost || s.settings.turnMode !== 'timed' ? 'disabled' : '';

  return `
    ${
      s.isHost && s.status === 'lobby'
        ? `<div class="preset-row">
            <button type="button" class="preset-btn" data-preset="casual">
              <strong>Casual</strong>
              <span>1,000 · 10/20 · Untimed</span>
            </button>
            <button type="button" class="preset-btn" data-preset="standard">
              <strong>Standard</strong>
              <span>1,500 · 10/20 · 30s</span>
            </button>
            <button type="button" class="preset-btn" data-preset="turbo">
              <strong>Turbo</strong>
              <span>500 · 25/50 · 20s</span>
            </button>
          </div>`
        : ''
    }
    <div class="settings-grid">
      <div>
        <label>Starting Chips</label>
        <input id="set-chips" class="auto-setting" type="number" min="50" max="1000000" value="${s.settings.startingChips}" ${disabled} ${inGame} />
      </div>
      <div>
        <label>Max Seats (2–10)</label>
        <input id="set-max" class="auto-setting" type="number" min="2" max="10" value="${s.settings.maxPlayers}" ${disabled} />
      </div>
      <div>
        <label>Small Blind</label>
        <input id="set-sb" class="auto-setting" type="number" min="1" value="${s.settings.smallBlind}" ${disabled} />
      </div>
      <div>
        <label>Big Blind</label>
        <input id="set-bb" class="auto-setting" type="number" min="2" value="${s.settings.bigBlind}" ${disabled} />
      </div>
      <div>
        <label>Blinds Mode</label>
        <select id="set-blinds-mode" class="auto-setting" ${disabled}>
          <option value="fixed" ${s.settings.blindsMode === 'fixed' ? 'selected' : ''}>Fixed Blinds</option>
          <option value="escalating" ${s.settings.blindsMode === 'escalating' ? 'selected' : ''}>Escalating Blinds</option>
        </select>
      </div>
      <div>
        <label>Escalate Every (Hands)</label>
        <input id="set-escalate" class="auto-setting" type="number" min="1" max="50" value="${s.settings.escalateEveryHands}" ${escDisabled} />
      </div>
      <div>
        <label>Turn Timer</label>
        <select id="set-turn-mode" class="auto-setting" ${disabled}>
          <option value="untimed" ${s.settings.turnMode === 'untimed' ? 'selected' : ''}>Untimed</option>
          <option value="timed" ${s.settings.turnMode === 'timed' ? 'selected' : ''}>Timed</option>
        </select>
      </div>
      <div>
        <label>Turn Seconds</label>
        <input id="set-turn-sec" class="auto-setting" type="number" min="10" max="180" value="${s.settings.turnSeconds}" ${secDisabled} />
      </div>
    </div>
  `;
}

function sendCurrentSettings() {
  const chipsEl = document.getElementById('set-chips');
  if (!chipsEl) return;
  send({
    type: 'update_settings',
    settings: {
      startingChips: Number(chipsEl.value),
      maxPlayers: Number(document.getElementById('set-max').value),
      smallBlind: Number(document.getElementById('set-sb').value),
      bigBlind: Number(document.getElementById('set-bb').value),
      blindsMode: document.getElementById('set-blinds-mode').value,
      escalateEveryHands: Number(document.getElementById('set-escalate').value),
      turnMode: document.getElementById('set-turn-mode').value,
      turnSeconds: Number(document.getElementById('set-turn-sec').value),
    },
  });
}

function bindSettingsEvents(s) {
  if (!s.isHost) return;
  document.querySelectorAll('.auto-setting').forEach((el) => {
    el.onchange = () => {
      sendCurrentSettings();
      showToast('Settings saved.');
    };
  });
  document.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.onclick = () => {
      const preset = PRESETS[btn.dataset.preset];
      if (!preset) return;
      send({
        type: 'update_settings',
        settings: {
          ...preset,
          maxPlayers: s.settings.maxPlayers,
        },
      });
      showToast(`Applied ${btn.dataset.preset} preset.`);
    };
  });
}

function renderLobby(s) {
  disposeScene();
  const needMore = s.players.length < 2;

  appEl.innerHTML = `
    ${renderTopBar(s, false)}
    <div class="lobby-wrap">
      <div class="card-box">
        <h2>Table &amp; Players (${s.players.length}/${s.settings.maxPlayers})</h2>
        <div class="invite-box">
          <div>
            <div style="font-size:0.74rem;color:var(--text-muted);font-weight:700;">INVITE CODE</div>
            <div class="invite-code">${s.code}</div>
          </div>
          <button id="btn-copy-link" class="btn-secondary btn-sm">Copy Invite Link</button>
        </div>

        ${
          needMore
            ? `<div class="lobby-hint">Add at least 1 more player (invite a friend or click <strong>+ Add AI Player</strong>) to deal.</div>`
            : ''
        }

        <div class="player-list">
          ${s.players
            .map(
              (p) => `
            <div class="player-row">
              <div>
                <strong>${escapeHtml(p.name)}</strong>
                ${p.isHost ? '<span class="tag tag-gold">HOST</span>' : ''}
                ${p.isAi ? '<span class="tag">AI</span>' : ''}
                ${p.isSelf ? '<span class="tag">YOU</span>' : ''}
              </div>
              <div style="display:flex;align-items:center;gap:8px;">
                <span style="color:var(--gold);font-weight:700;">${p.chips}</span>
                ${s.isHost && !p.isHost ? `<button class="btn-danger btn-sm btn-remove" data-id="${p.id}">Remove</button>` : ''}
              </div>
            </div>`
            )
            .join('')}
        </div>

        ${
          s.isHost
            ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:auto;">
                <button id="btn-add-ai" class="btn-secondary" ${s.players.length >= s.settings.maxPlayers ? 'disabled' : ''}>+ Add AI Player</button>
                <button id="btn-start-game" class="btn-primary" style="flex:1;" ${needMore ? 'disabled' : ''}>Deal First Hand</button>
              </div>`
            : `<p style="color:var(--text-muted);margin:auto 0 0;">Waiting for host to deal the first hand…</p>`
        }
      </div>

      <div class="card-box">
        <h2>Game Setup</h2>
        <p>${s.isHost ? 'Pick a quick preset or customize below — changes save automatically.' : 'Host controls the table rules.'}</p>
        ${renderSettingsForm(s)}
      </div>
    </div>
    ${renderModals(s)}
  `;

  bindTopBarEvents();
  bindSettingsEvents(s);
  bindModalEvents(s);

  document.getElementById('btn-copy-link').onclick = () => {
    const link = `${location.origin}/?room=${s.code}`;
    navigator.clipboard?.writeText(link);
    showToast('Invite link copied!');
  };

  document.querySelectorAll('.btn-remove').forEach((btn) => {
    btn.onclick = () => send({ type: 'remove_player', playerId: btn.dataset.id });
  });

  const aiBtn = document.getElementById('btn-add-ai');
  if (aiBtn) aiBtn.onclick = () => send({ type: 'add_ai' });

  const startBtn = document.getElementById('btn-start-game');
  if (startBtn) startBtn.onclick = () => send({ type: 'start_game' });
}

function renderSeatBadge(p, s) {
  const classes = [
    'seat-card',
    p.isTurn ? 'active-turn' : '',
    p.folded ? 'folded' : '',
    p.isSelf ? 'self-seat' : '',
  ]
    .filter(Boolean)
    .join(' ');

  let cardsHtml = '';
  if (p.holeCards && p.holeCards.length === 2) {
    cardsHtml = `<div class="seat-mini-cards">${renderCardHtml(p.holeCards[0], true)}${renderCardHtml(p.holeCards[1], true)}</div>`;
  } else if (p.hasCards) {
    cardsHtml = `<div class="seat-mini-cards">${renderCardHtml(null, true)}${renderCardHtml(null, true)}</div>`;
  }

  let countdownHtml = '';
  if (p.isTurn && s.settings.turnMode === 'timed' && s.game.turnDeadline) {
    const secs = Math.max(0, Math.ceil((s.game.turnDeadline - Date.now()) / 1000));
    countdownHtml = `<span class="badge-bet turn-timer" data-deadline="${s.game.turnDeadline}">⏱ ${secs}s</span>`;
  }

  return `
    <div class="${classes}" data-seat-id="${p.id}" style="left:50%;top:50%;">
      <div class="seat-header">
        <span class="seat-name">${escapeHtml(p.name)}${p.isAi ? ' 🤖' : ''}</span>
        <span class="seat-chips">${p.chips}</span>
      </div>
      <div class="seat-meta">
        ${p.isDealer ? '<span class="badge-d">D</span>' : ''}
        ${p.isSB ? '<span class="badge-blind">SB</span>' : ''}
        ${p.isBB ? '<span class="badge-blind">BB</span>' : ''}
        ${p.currentBet > 0 ? `<span class="badge-bet">Bet ${p.currentBet}</span>` : ''}
        ${p.lastAction ? `<span class="tag" style="margin-left:0">${escapeHtml(p.lastAction)}</span>` : ''}
        ${countdownHtml}
      </div>
      ${cardsHtml}
    </div>
  `;
}

function renderBoardOverlay(s) {
  const g = s.game;
  const communityHtml = g.communityCards.length
    ? g.communityCards.map((c) => renderCardHtml(c)).join('')
    : `<span style="color:rgba(255,255,255,0.5);font-size:0.85rem;">Waiting for flop…</span>`;

  const winnerHtml =
    g.phase === 'showdown' && g.winners.length
      ? `<div class="winner-banner">
          ${g.winners.map((w) => `🏆 <strong>${escapeHtml(w.name)}</strong> wins ${w.amount} (${escapeHtml(w.handName)})`).join('<br/>')}
        </div>`
      : '';

  return `
    <div class="board-overlay">
      <div class="pot-display">POT: ${g.pot}</div>
      <div class="community-cards">${communityHtml}</div>
      ${winnerHtml}
    </div>
  `;
}

function renderChipLegend() {
  return `
    <div class="chip-legend">
      <div style="font-weight:700;color:var(--gold);margin-bottom:2px;">Physical Chips</div>
      <div class="chip-dot-row"><span class="chip-dot" style="background:#f3f3f3;"></span> 1</div>
      <div class="chip-dot-row"><span class="chip-dot" style="background:#c93232;"></span> 5</div>
      <div class="chip-dot-row"><span class="chip-dot" style="background:#2b63c9;"></span> 25</div>
      <div class="chip-dot-row"><span class="chip-dot" style="background:#269956;"></span> 100</div>
      <div class="chip-dot-row"><span class="chip-dot" style="background:#222226;"></span> 500</div>
    </div>
  `;
}

function renderJoinVoteBanner(s) {
  const jr = s.joinRequest;
  if (!jr) return '';
  const me = s.players.find((p) => p.isSelf && !p.isAi);
  const myVote = me ? jr.votes[me.id] : undefined;

  return `
    <div class="vote-banner">
      <div>
        <strong>${escapeHtml(jr.name)}</strong> wants to join next hand.
      </div>
      ${
        me && myVote === undefined
          ? `<div style="display:flex;gap:8px;">
              <button id="btn-vote-yes" class="btn-success btn-sm">Approve</button>
              <button id="btn-vote-no" class="btn-danger btn-sm">Decline</button>
            </div>`
          : `<span style="color:var(--gold);font-size:0.82rem;">Waiting for votes…</span>`
      }
    </div>
  `;
}

function renderPlayerConsole(s) {
  const me = s.players.find((p) => p.isSelf);
  const g = s.game;

  if (!me) {
    return `
      <div class="player-console">
        <div>
          <strong>Spectating</strong> — Hand in progress.
        </div>
        <div class="actions-area">
          ${
            s.joinRequest && s.joinRequest.clientId === s.myClientId
              ? `<span style="color:var(--gold);">Waiting for players to approve…</span>`
              : `<button id="btn-req-join" class="btn-primary" style="width:auto;" ${s.players.length >= s.settings.maxPlayers ? 'disabled' : ''}>Request to Join Table</button>`
          }
        </div>
      </div>
    `;
  }

  const handHtml =
    me.holeCards && me.holeCards.length === 2
      ? me.holeCards.map((c) => renderCardHtml(c)).join('')
      : `<span style="color:var(--text-muted);font-size:0.88rem;">${me.waitingForNextHand ? 'Waiting for next hand…' : 'No cards'}</span>`;

  let actionsHtml = '';
  if (me.isTurn && g.phase !== 'showdown' && g.phase !== 'idle') {
    const toCall = Math.max(0, g.currentBet - me.currentBet);
    const maxTotal = me.currentBet + me.chips;
    const minRaiseTo = Math.min(maxTotal, g.currentBet + Math.max(g.bigBlind, g.lastRaise));
    if (raiseAmount < minRaiseTo || raiseAmount > maxTotal) {
      raiseAmount = minRaiseTo;
    }

    actionsHtml = `
      <button id="act-fold" class="btn-danger">Fold</button>
      ${
        toCall === 0
          ? `<button id="act-check" class="btn-secondary">Check</button>`
          : `<button id="act-call" class="btn-success">Call ${Math.min(toCall, me.chips)}</button>`
      }
      ${
        maxTotal > g.currentBet
          ? `<div class="raise-box">
              <input id="raise-range" type="range" min="${minRaiseTo}" max="${maxTotal}" step="1" value="${raiseAmount}" />
              <input id="raise-num" type="number" min="${minRaiseTo}" max="${maxTotal}" value="${raiseAmount}" />
              <button id="act-raise" class="btn-primary" style="width:auto;">${g.currentBet === 0 ? 'Bet' : 'Raise'} ${raiseAmount}</button>
            </div>`
          : ''
      }
    `;
  } else if (g.phase === 'showdown' && s.isHost) {
    actionsHtml = `<button id="btn-next-hand" class="btn-primary" style="width:auto;">Deal Next Hand</button>`;
  } else if (g.phase === 'idle' && s.isHost) {
    actionsHtml = `<button id="btn-next-hand" class="btn-primary" style="width:auto;">Deal Hand</button>`;
  } else {
    const turnPlayer = s.players.find((p) => p.isTurn);
    actionsHtml = `<span style="color:var(--text-muted);font-size:0.9rem;">${turnPlayer ? `Waiting on ${escapeHtml(turnPlayer.name)}…` : 'Between hands…'}</span>`;
  }

  return `
    <div class="player-console">
      <div class="my-hand-area">
        ${handHtml}
        <div>
          <div style="font-weight:700;">${escapeHtml(me.name)}</div>
          <div style="color:var(--gold);font-weight:800;">Stack: ${me.chips}</div>
        </div>
      </div>
      <div class="actions-area">${actionsHtml}</div>
    </div>
  `;
}

function renderModals(s) {
  if (!activeModal) return '';
  if (activeModal === 'donate') {
    const me = s.players.find((p) => p.isSelf);
    const others = s.players.filter((p) => !p.isSelf);
    return `
      <div class="modal-backdrop" id="modal-bg">
        <div class="modal-card">
          <h2 style="margin-top:0;color:var(--gold);">Donate Virtual Chips</h2>
          <p style="color:var(--text-muted);font-size:0.9rem;">Send chips to any player at the table. Your stack: <strong>${me ? me.chips : 0}</strong></p>
          <label>Recipient</label>
          <select id="donate-to">
            ${others.map((p) => `<option value="${p.id}">${escapeHtml(p.name)} (${p.chips} chips${p.chips === 0 ? ' - OUT' : ''})</option>`).join('')}
          </select>
          <label>Amount</label>
          <input id="donate-amt" type="number" min="1" max="${me ? me.chips : 0}" value="${Math.min(100, me ? me.chips : 0)}" />
          <div style="display:flex;gap:8px;justify-content:flex-end;">
            <button id="modal-close" class="btn-secondary">Cancel</button>
            <button id="btn-send-chips" class="btn-primary" style="width:auto;" ${others.length === 0 || !me || me.chips <= 0 ? 'disabled' : ''}>Send Chips</button>
          </div>
        </div>
      </div>
    `;
  }

  if (activeModal === 'host' && s.isHost) {
    return `
      <div class="modal-backdrop" id="modal-bg">
        <div class="modal-card" style="max-width:520px;">
          <h2 style="margin-top:0;color:var(--gold);">Host Controls</h2>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;">
            <button id="host-add-ai" class="btn-secondary btn-sm" ${s.players.length >= s.settings.maxPlayers ? 'disabled' : ''}>+ Add AI Player</button>
            <button id="host-reset" class="btn-danger btn-sm">Reset to Lobby</button>
          </div>
          <div class="player-list">
            ${s.players
              .map(
                (p) => `
              <div class="player-row">
                <span>${escapeHtml(p.name)} (${p.chips}) ${p.isAi ? '🤖' : ''}</span>
                ${!p.isHost ? `<button class="btn-danger btn-sm host-kick" data-id="${p.id}">Remove</button>` : '<span class="tag tag-gold">HOST</span>'}
              </div>`
              )
              .join('')}
          </div>
          <h3 style="color:var(--gold);margin:12px 0 8px;">Table Settings</h3>
          ${renderSettingsForm(s)}
          <div style="display:flex;justify-content:flex-end;margin-top:12px;">
            <button id="modal-close" class="btn-secondary">Close</button>
          </div>
        </div>
      </div>
    `;
  }
  return '';
}

function bindModalEvents(s) {
  const closeBtn = document.getElementById('modal-close');
  if (closeBtn) {
    closeBtn.onclick = () => {
      activeModal = null;
      render();
    };
  }
  const sendBtn = document.getElementById('btn-send-chips');
  if (sendBtn) {
    sendBtn.onclick = () => {
      const toPlayerId = document.getElementById('donate-to').value;
      const amount = Number(document.getElementById('donate-amt').value);
      send({ type: 'donate_chips', toPlayerId, amount });
      activeModal = null;
      render();
    };
  }
  const addAi = document.getElementById('host-add-ai');
  if (addAi) addAi.onclick = () => send({ type: 'add_ai' });
  const resetBtn = document.getElementById('host-reset');
  if (resetBtn) {
    resetBtn.onclick = () => {
      send({ type: 'reset_game' });
      activeModal = null;
    };
  }
  document.querySelectorAll('.host-kick').forEach((btn) => {
    btn.onclick = () => send({ type: 'remove_player', playerId: btn.dataset.id });
  });
  bindSettingsEvents(s);
}

function updateProjectedSeats(projected) {
  const stage = document.querySelector('.stage-3d-wrap');
  if (!stage) return;
  const w = stage.clientWidth;
  const h = stage.clientHeight;

  for (const p of projected) {
    const el = document.querySelector(`.seat-card[data-seat-id="${p.id}"]`);
    if (!el) continue;
    if (!p.visible) {
      el.style.opacity = '0';
      continue;
    }
    el.style.opacity = '';
    const clampedX = Math.max(84, Math.min(w - 84, p.x));
    const clampedY = Math.max(122, Math.min(h - 46, p.y));
    el.style.left = `${clampedX}px`;
    el.style.top = `${clampedY}px`;
  }
}

function renderPlaying(s) {
  if (!lastPlayShellMounted) {
    appEl.innerHTML = `
      <div class="play-shell">
        <div id="topbar-slot"></div>
        <div class="stage-3d-wrap">
          <canvas id="table-canvas"></canvas>
          <div class="hud-overlay" id="hud-layer"></div>
        </div>
        <div id="console-slot"></div>
      </div>
      <div id="modals-slot"></div>
    `;
    const canvas = document.getElementById('table-canvas');
    scene3d = new PokerScene3D(canvas, updateProjectedSeats);
    lastPlayShellMounted = true;
  }

  document.getElementById('topbar-slot').innerHTML = renderTopBar(s, true);
  document.getElementById('hud-layer').innerHTML = `
    ${renderChipLegend()}
    ${renderBoardOverlay(s)}
    ${renderJoinVoteBanner(s)}
    <div class="seat-layer">
      ${s.players.map((p) => renderSeatBadge(p, s)).join('')}
    </div>
  `;
  document.getElementById('console-slot').innerHTML = renderPlayerConsole(s);
  document.getElementById('modals-slot').innerHTML = renderModals(s);

  if (scene3d) {
    scene3d.updateState(s);
  }

  bindTopBarEvents();
  bindModalEvents(s);

  const yesBtn = document.getElementById('btn-vote-yes');
  if (yesBtn) yesBtn.onclick = () => send({ type: 'vote_join_request', approve: true });
  const noBtn = document.getElementById('btn-vote-no');
  if (noBtn) noBtn.onclick = () => send({ type: 'vote_join_request', approve: false });

  const reqJoinBtn = document.getElementById('btn-req-join');
  if (reqJoinBtn) reqJoinBtn.onclick = () => send({ type: 'request_join_table' });

  const foldBtn = document.getElementById('act-fold');
  if (foldBtn) foldBtn.onclick = () => send({ type: 'player_action', action: 'fold' });
  const checkBtn = document.getElementById('act-check');
  if (checkBtn) checkBtn.onclick = () => send({ type: 'player_action', action: 'check' });
  const callBtn = document.getElementById('act-call');
  if (callBtn) callBtn.onclick = () => send({ type: 'player_action', action: 'call' });

  const rangeEl = document.getElementById('raise-range');
  const numEl = document.getElementById('raise-num');
  const raiseBtn = document.getElementById('act-raise');
  if (rangeEl && numEl && raiseBtn) {
    rangeEl.oninput = () => {
      raiseAmount = Number(rangeEl.value);
      numEl.value = raiseAmount;
      raiseBtn.textContent = `${s.game.currentBet === 0 ? 'Bet' : 'Raise'} ${raiseAmount}`;
    };
    numEl.oninput = () => {
      raiseAmount = Number(numEl.value);
      rangeEl.value = raiseAmount;
      raiseBtn.textContent = `${s.game.currentBet === 0 ? 'Bet' : 'Raise'} ${raiseAmount}`;
    };
    raiseBtn.onclick = () => send({ type: 'player_action', action: 'raise', amount: raiseAmount });
  }

  const nextHandBtn = document.getElementById('btn-next-hand');
  if (nextHandBtn) nextHandBtn.onclick = () => send({ type: 'next_hand' });
}

function render() {
  if (!roomState) {
    renderHome();
    return;
  }
  if (roomState.status === 'lobby') {
    renderLobby(roomState);
  } else {
    renderPlaying(roomState);
  }
}

// Live turn countdown ticker
setInterval(() => {
  document.querySelectorAll('.turn-timer').forEach((el) => {
    const deadline = Number(el.dataset.deadline);
    if (deadline) {
      const secs = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      el.textContent = `⏱ ${secs}s`;
    }
  });
}, 250);

// Handle ?room=CODE on initial load
(function initFromUrl() {
  const params = new URLSearchParams(location.search);
  const code = (params.get('room') || '').trim().toUpperCase();
  if (code.length === 4) {
    currentCode = code;
    if (savedName) {
      joinRoom(code, savedName);
      return;
    }
  }
  render();
})();
