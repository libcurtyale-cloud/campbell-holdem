const appEl = document.getElementById('app');

const SUIT_SYMBOLS = { s: '♠', h: '♥', d: '♦', c: '♣' };
const RANK_LABELS = {
  2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8',
  9: '9', 10: '10', 11: 'J', 12: 'Q', 13: 'K', 14: 'A',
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
let currentRole = 'player'; // 'player' | 'tv'
let currentCode = '';
let activeModal = null; // null | 'donate' | 'host'
let toastMsg = '';
let toastTimer = null;
let raiseAmount = 0;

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

function connectToRoom(code, role, name = '') {
  currentCode = code.toUpperCase();
  currentRole = role;
  if (ws) {
    ws.close();
    ws = null;
  }

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const params = new URLSearchParams({
    clientId,
    role,
    name,
  });
  ws = new WebSocket(`${proto}//${location.host}/api/rooms/${currentCode}/ws?${params}`);

  ws.addEventListener('open', () => {
    if (role === 'player' && name) {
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
    // Auto-reconnect if still in a room
    if (currentCode) {
      setTimeout(() => {
        if (currentCode && (!ws || ws.readyState === WebSocket.CLOSED)) {
          connectToRoom(currentCode, currentRole, savedName);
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
  updateUrl(data.roomCode, false);
  connectToRoom(data.roomCode, 'player', savedName);
}

async function joinRoom(code, name) {
  const cleanCode = code.trim().toUpperCase();
  if (cleanCode.length !== 4) return showToast('Enter a 4-letter room code.');
  if (!name.trim()) return showToast('Enter your name first.');

  const check = await fetch(`/api/rooms/${cleanCode}/exists`).then((r) => r.json());
  if (!check.exists) return showToast(`Room ${cleanCode} not found.`);

  savedName = name.trim();
  localStorage.setItem('holdem_name', savedName);
  updateUrl(cleanCode, false);
  connectToRoom(cleanCode, 'player', savedName);
}

async function openTvView(code) {
  const cleanCode = code.trim().toUpperCase();
  if (cleanCode.length !== 4) return showToast('Enter a 4-letter room code.');
  const check = await fetch(`/api/rooms/${cleanCode}/exists`).then((r) => r.json());
  if (!check.exists) return showToast(`Room ${cleanCode} not found.`);

  updateUrl(cleanCode, true);
  connectToRoom(cleanCode, 'tv');
}

function updateUrl(code, isTv) {
  const url = new URL(location.href);
  url.searchParams.set('room', code);
  if (isTv) url.searchParams.set('tv', '1');
  else url.searchParams.delete('tv');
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

function renderHome() {
  appEl.innerHTML = `
    <div class="home-wrap">
      <div class="hero">
        <h1>♠ Campbell Hold'em ♥</h1>
        <p>Jackbox-style Texas Hold'em Poker — play on any device, no TV required.</p>
      </div>
      <div class="home-grid">
        <div class="card-box">
          <h2>Create a Room</h2>
          <p>Start a new table (2–10 seats) and get a 4-letter room code.</p>
          <label for="create-name">Your Name</label>
          <input id="create-name" type="text" maxlength="20" placeholder="e.g. Alex" value="${escapeHtml(savedName)}" />
          <button id="btn-create" class="btn-primary">Create Room</button>
        </div>

        <div class="card-box">
          <h2>Join a Room</h2>
          <p>Enter a friend's 4-letter room code to sit at the table.</p>
          <label for="join-code">Room Code</label>
          <input id="join-code" class="code-input" type="text" maxlength="4" placeholder="ABCD" value="${escapeHtml(currentCode)}" />
          <label for="join-name">Your Name</label>
          <input id="join-name" type="text" maxlength="20" placeholder="e.g. Jordan" value="${escapeHtml(savedName)}" />
          <button id="btn-join" class="btn-primary">Join Room</button>
        </div>

        <div class="card-box">
          <h2>Open TV / Host Display</h2>
          <p>Optional non-playing landscape window for any existing room code.</p>
          <label for="tv-code">Room Code</label>
          <input id="tv-code" class="code-input" type="text" maxlength="4" placeholder="ABCD" value="${escapeHtml(currentCode)}" />
          <button id="btn-tv" class="btn-secondary" style="width:100%">Open TV View</button>
        </div>
      </div>
    </div>
  `;

  document.getElementById('btn-create').onclick = () => {
    createRoom(document.getElementById('create-name').value);
  };
  document.getElementById('btn-join').onclick = () => {
    joinRoom(
      document.getElementById('join-code').value,
      document.getElementById('join-name').value
    );
  };
  document.getElementById('btn-tv').onclick = () => {
    openTvView(document.getElementById('tv-code').value);
  };
}

function renderTopBar(s) {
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
        ${s.role === 'tv' ? `<span class="info-pill" style="color:var(--gold)">TV Display (Non-Playing)</span>` : ''}
      </div>
      <div class="topbar-right">
        ${s.role === 'player' ? `<button id="btn-open-tv" class="btn-secondary btn-sm">Open TV View</button>` : ''}
        ${me && me.chips > 0 ? `<button id="btn-donate" class="btn-secondary btn-sm">Donate Chips</button>` : ''}
        ${s.isHost ? `<button id="btn-host-panel" class="btn-secondary btn-sm">Host Controls</button>` : ''}
      </div>
    </header>
  `;
}

function bindTopBarEvents(s) {
  const tvBtn = document.getElementById('btn-open-tv');
  if (tvBtn) {
    tvBtn.onclick = () => {
      window.open(`/?room=${s.code}&tv=1`, '_blank', 'noopener');
    };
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
  return `
    <div class="settings-grid">
      <div>
        <label>Starting Chips</label>
        <input id="set-chips" type="number" min="50" max="1000000" value="${s.settings.startingChips}" ${disabled} ${inGame} />
      </div>
      <div>
        <label>Max Seats (2–10)</label>
        <input id="set-max" type="number" min="2" max="10" value="${s.settings.maxPlayers}" ${disabled} />
      </div>
      <div>
        <label>Small Blind</label>
        <input id="set-sb" type="number" min="1" value="${s.settings.smallBlind}" ${disabled} />
      </div>
      <div>
        <label>Big Blind</label>
        <input id="set-bb" type="number" min="2" value="${s.settings.bigBlind}" ${disabled} />
      </div>
      <div>
        <label>Blinds Mode</label>
        <select id="set-blinds-mode" ${disabled}>
          <option value="fixed" ${s.settings.blindsMode === 'fixed' ? 'selected' : ''}>Fixed Blinds</option>
          <option value="escalating" ${s.settings.blindsMode === 'escalating' ? 'selected' : ''}>Escalating Blinds</option>
        </select>
      </div>
      <div>
        <label>Escalate Every (Hands)</label>
        <input id="set-escalate" type="number" min="1" max="50" value="${s.settings.escalateEveryHands}" ${disabled} />
      </div>
      <div>
        <label>Turn Timer</label>
        <select id="set-turn-mode" ${disabled}>
          <option value="untimed" ${s.settings.turnMode === 'untimed' ? 'selected' : ''}>Untimed</option>
          <option value="timed" ${s.settings.turnMode === 'timed' ? 'selected' : ''}>Timed</option>
        </select>
      </div>
      <div>
        <label>Turn Seconds</label>
        <input id="set-turn-sec" type="number" min="10" max="180" value="${s.settings.turnSeconds}" ${disabled} />
      </div>
    </div>
    ${s.isHost ? `<button id="btn-save-settings" class="btn-secondary" style="width:100%;margin-top:6px;">Apply Settings</button>` : ''}
  `;
}

function bindSettingsEvents() {
  const saveBtn = document.getElementById('btn-save-settings');
  if (!saveBtn) return;
  saveBtn.onclick = () => {
    send({
      type: 'update_settings',
      settings: {
        startingChips: Number(document.getElementById('set-chips').value),
        maxPlayers: Number(document.getElementById('set-max').value),
        smallBlind: Number(document.getElementById('set-sb').value),
        bigBlind: Number(document.getElementById('set-bb').value),
        blindsMode: document.getElementById('set-blinds-mode').value,
        escalateEveryHands: Number(document.getElementById('set-escalate').value),
        turnMode: document.getElementById('set-turn-mode').value,
        turnSeconds: Number(document.getElementById('set-turn-sec').value),
      },
    });
    showToast('Settings updated.');
  };
}

function renderLobby(s) {
  appEl.innerHTML = `
    ${renderTopBar(s)}
    <div class="lobby-wrap">
      <div class="card-box">
        <h2>Players (${s.players.length}/${s.settings.maxPlayers})</h2>
        <p>Share code <strong style="color:var(--gold)">${s.code}</strong> or <button id="btn-copy-link" class="btn-secondary btn-sm">Copy Invite Link</button></p>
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
            ? `<div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button id="btn-add-ai" class="btn-secondary" ${s.players.length >= s.settings.maxPlayers ? 'disabled' : ''}>+ Add AI Seat</button>
                <button id="btn-start-game" class="btn-primary" style="flex:1;" ${s.players.length < 2 ? 'disabled' : ''}>Start Texas Hold'em</button>
              </div>`
            : `<p style="color:var(--text-muted);margin:0;">Waiting for host to start the game…</p>`
        }
      </div>

      <div class="card-box">
        <h2>Table Rules & Settings</h2>
        <p>${s.isHost ? 'Customize rules before dealing.' : 'Host controls table settings.'}</p>
        ${renderSettingsForm(s)}
      </div>
    </div>
  `;

  bindTopBarEvents(s);
  bindSettingsEvents();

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

function renderSeat(p, s) {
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
    <div class="${classes}">
      <div class="seat-header">
        <span>${escapeHtml(p.name)}${p.isAi ? ' 🤖' : ''}</span>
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

function renderFeltTable(s) {
  const g = s.game;
  const communityHtml = g.communityCards.length
    ? g.communityCards.map((c) => renderCardHtml(c)).join('')
    : `<span style="color:rgba(255,255,255,0.45);font-size:0.9rem;">Waiting for flop…</span>`;

  const winnerHtml =
    g.phase === 'showdown' && g.winners.length
      ? `<div class="winner-banner">
          ${g.winners.map((w) => `🏆 <strong>${escapeHtml(w.name)}</strong> wins ${w.amount} (${escapeHtml(w.handName)})`).join('<br/>')}
        </div>`
      : '';

  return `
    <div class="felt-table-outer">
      <div class="felt-table-inner">
        <div class="seats-grid">
          ${s.players.map((p) => renderSeat(p, s)).join('')}
        </div>
        <div class="board-center">
          <div class="pot-display">POT: ${g.pot}</div>
          <div class="community-cards">${communityHtml}</div>
          ${winnerHtml}
        </div>
      </div>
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
        <strong>${escapeHtml(jr.name)}</strong> wants to join the table next hand (everyone must approve).
      </div>
      ${
        me && myVote === undefined
          ? `<div style="display:flex;gap:8px;">
              <button id="btn-vote-yes" class="btn-success btn-sm">Approve</button>
              <button id="btn-vote-no" class="btn-danger btn-sm">Decline</button>
            </div>`
          : `<span style="color:var(--gold);font-size:0.85rem;">Waiting for all players to vote…</span>`
      }
    </div>
  `;
}

function renderPlayerConsole(s) {
  const me = s.players.find((p) => p.isSelf);
  const g = s.game;

  if (!me) {
    // Spectator who joined mid-game
    return `
      <div class="player-console">
        <div>
          <strong>Spectator Mode</strong> — Game is in progress.
        </div>
        <div class="actions-area">
          ${
            s.joinRequest && s.joinRequest.clientId === s.myClientId
              ? `<span style="color:var(--gold);">Waiting for seated players to approve your request…</span>`
              : `<button id="btn-req-join" class="btn-primary" style="width:auto;" ${s.players.length >= s.settings.maxPlayers ? 'disabled' : ''}>Request to Join Table</button>`
          }
        </div>
      </div>
    `;
  }

  const handHtml =
    me.holeCards && me.holeCards.length === 2
      ? me.holeCards.map((c) => renderCardHtml(c)).join('')
      : `<span style="color:var(--text-muted);font-size:0.9rem;">${me.waitingForNextHand ? 'Waiting for next hand…' : 'No cards'}</span>`;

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
    actionsHtml = `<span style="color:var(--text-muted);">${turnPlayer ? `Waiting on ${escapeHtml(turnPlayer.name)}…` : 'Between hands…'}</span>`;
  }

  return `
    <div class="player-console">
      <div class="my-hand-area">
        ${handHtml}
        <div>
          <div style="font-weight:700;">${escapeHtml(me.name)}</div>
          <div style="color:var(--gold);font-weight:700;">Stack: ${me.chips}</div>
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
          <p style="color:var(--text-muted);font-size:0.9rem;">Send chips to any player (whether they are in or out of chips). Your available stack: <strong>${me ? me.chips : 0}</strong></p>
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
          <h2 style="margin-top:0;color:var(--gold);">Host Room Controls</h2>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;">
            <button id="host-add-ai" class="btn-secondary btn-sm" ${s.players.length >= s.settings.maxPlayers ? 'disabled' : ''}>+ Add AI Seat</button>
            <button id="host-reset" class="btn-danger btn-sm">Reset Game to Lobby</button>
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
          <h3 style="color:var(--gold);margin:12px 0 8px;">Settings</h3>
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
  bindSettingsEvents();
}

function renderPlaying(s) {
  if (s.role === 'tv') {
    appEl.innerHTML = `
      ${renderTopBar(s)}
      <div class="tv-stage">
        <div>${renderFeltTable(s)}</div>
        <aside class="log-panel">
          <h3>Table Feed</h3>
          <div class="log-list">
            ${s.game.actionLog.map((line) => `<div>${escapeHtml(line)}</div>`).join('')}
          </div>
        </aside>
      </div>
    `;
    bindTopBarEvents(s);
    return;
  }

  appEl.innerHTML = `
    ${renderTopBar(s)}
    <main class="table-stage">
      ${renderJoinVoteBanner(s)}
      ${renderFeltTable(s)}
      ${renderPlayerConsole(s)}
    </main>
    ${renderModals(s)}
  `;

  bindTopBarEvents(s);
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
  if (roomState.status === 'lobby' && roomState.role !== 'tv') {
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

// Handle ?room=CODE&tv=1 on initial load
(function initFromUrl() {
  const params = new URLSearchParams(location.search);
  const code = (params.get('room') || '').trim().toUpperCase();
  const isTv = params.get('tv') === '1';
  if (code.length === 4) {
    currentCode = code;
    if (isTv) {
      openTvView(code);
      return;
    }
    if (savedName) {
      joinRoom(code, savedName);
      return;
    }
  }
  render();
})();
