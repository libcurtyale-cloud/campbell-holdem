import {
  createShuffledDeck,
  evaluateHand,
  compareHands,
  computeSidePots,
  decideAiAction,
} from './poker.js';

const AI_NAMES = [
  'Ace Bot',
  'Maverick AI',
  'Lady Luck',
  'Chip Shark',
  'River Rat',
  'Bluff Master',
  'Pocket Rocket',
  'High Roller',
  'Wild Card',
];

export class PokerRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sessions = new Map(); // ws -> { clientId, role, name }
    this.room = null;
    this.state.blockConcurrencyWhile(async () => {
      const saved = await this.state.storage.get('room');
      if (saved) {
        this.room = saved;
      }
    });
  }

  async saveRoom() {
    if (this.room) {
      await this.state.storage.put('room', this.room);
    }
  }

  ensureRoom(code = 'ROOM') {
    if (!this.room) {
      this.room = {
        code,
        created: false,
        hostClientId: null,
        settings: {
          startingChips: 1000,
          smallBlind: 10,
          bigBlind: 20,
          blindsMode: 'fixed', // 'fixed' | 'escalating'
          escalateEveryHands: 5,
          turnMode: 'untimed', // 'untimed' | 'timed'
          turnSeconds: 30,
          maxPlayers: 10,
        },
        status: 'lobby', // 'lobby' | 'playing'
        players: [],
        spectators: [],
        joinRequest: null,
        game: {
          handNumber: 0,
          phase: 'idle',
          dealerIndex: -1,
          sbIndex: -1,
          bbIndex: -1,
          turnIndex: -1,
          turnDeadline: null,
          showdownDeadline: null,
          smallBlind: 10,
          bigBlind: 20,
          currentBet: 0,
          lastRaise: 20,
          pot: 0,
          communityCards: [],
          deck: [],
          wentToShowdown: false,
          winners: [],
          actionLog: [],
        },
      };
    }
    return this.room;
  }

  log(msg) {
    if (!this.room) return;
    this.room.game.actionLog.unshift(msg);
    if (this.room.game.actionLog.length > 25) {
      this.room.game.actionLog.length = 25;
    }
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname.endsWith('/init') && request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const room = this.ensureRoom(body.code || 'ROOM');
      room.created = true;
      if (body.hostClientId && !room.hostClientId) {
        room.hostClientId = body.hostClientId;
      }
      await this.saveRoom();
      return Response.json({ ok: true, code: room.code });
    }

    if (url.pathname.endsWith('/exists')) {
      const exists = Boolean(this.room && this.room.created);
      return Response.json({ exists });
    }

    if (request.headers.get('Upgrade') === 'websocket') {
      const room = this.ensureRoom(url.searchParams.get('code') || 'ROOM');
      if (!room.created) {
        room.created = true;
      }
      const clientId = url.searchParams.get('clientId') || crypto.randomUUID();
      const role = url.searchParams.get('role') === 'tv' ? 'tv' : 'player';
      const name = (url.searchParams.get('name') || '').trim().slice(0, 20);

      if (role === 'player' && !room.hostClientId) {
        room.hostClientId = clientId;
      }

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      server.accept();

      const session = { clientId, role, name };
      this.sessions.set(server, session);

      // Update connection status if already seated
      if (role === 'player') {
        const existing = room.players.find((p) => p.clientId === clientId);
        if (existing) {
          existing.connected = true;
          if (name) existing.name = name;
        } else if (name) {
          this.addOrUpdateSpectator(clientId, name);
        }
      }

      server.addEventListener('message', (evt) => {
        this.onMessage(server, evt.data).catch((err) => {
          this.sendTo(server, { type: 'error', message: err.message || 'Server error' });
        });
      });

      server.addEventListener('close', () => {
        this.onClose(server);
      });

      this.broadcastState();
      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response('Not found', { status: 404 });
  }

  addOrUpdateSpectator(clientId, name) {
    if (!this.room) return;
    if (this.room.players.some((p) => p.clientId === clientId)) return;
    const spec = this.room.spectators.find((s) => s.clientId === clientId);
    if (spec) {
      if (name) spec.name = name;
    } else {
      this.room.spectators.push({ clientId, name: name || 'Guest' });
    }
  }

  onClose(ws) {
    const session = this.sessions.get(ws);
    this.sessions.delete(ws);
    if (!session || !this.room) return;

    // Check if another socket for same clientId is still open
    const stillConnected = [...this.sessions.values()].some(
      (s) => s.clientId === session.clientId && s.role === 'player'
    );
    if (!stillConnected && session.role === 'player') {
      const player = this.room.players.find((p) => p.clientId === session.clientId);
      if (player) {
        player.connected = false;
      }
      this.room.spectators = this.room.spectators.filter((s) => s.clientId !== session.clientId);
      this.broadcastState();
    }
  }

  async onMessage(ws, raw) {
    const session = this.sessions.get(ws);
    if (!session || !this.room) return;

    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    const room = this.room;
    const isHost = session.clientId === room.hostClientId;

    // TV View is strictly read-only
    if (session.role === 'tv') {
      return;
    }

    switch (msg.type) {
      case 'join_lobby': {
        const cleanName = String(msg.name || '').trim().slice(0, 20);
        if (!cleanName) {
          return this.sendTo(ws, { type: 'error', message: 'Please enter a display name.' });
        }
        session.name = cleanName;
        if (!room.hostClientId) {
          room.hostClientId = session.clientId;
        }

        const alreadySeated = room.players.find((p) => p.clientId === session.clientId);
        if (alreadySeated) {
          alreadySeated.name = cleanName;
          alreadySeated.connected = true;
          this.broadcastState();
          await this.saveRoom();
          return;
        }

        if (room.status === 'lobby') {
          if (room.players.length >= room.settings.maxPlayers) {
            this.addOrUpdateSpectator(session.clientId, cleanName);
            this.sendTo(ws, { type: 'info', message: 'Table is full. You are watching as a spectator.' });
          } else {
            this.seatPlayer(session.clientId, cleanName, false, false);
            this.log(`${cleanName} joined the table.`);
          }
        } else {
          // Game already in progress -> join as spectator, can request to be played in
          this.addOrUpdateSpectator(session.clientId, cleanName);
          this.log(`${cleanName} is watching the table.`);
        }
        this.broadcastState();
        await this.saveRoom();
        break;
      }

      case 'update_settings': {
        if (!isHost) return;
        const s = msg.settings || {};
        if (room.status === 'lobby') {
          if (typeof s.startingChips === 'number' && s.startingChips >= 50 && s.startingChips <= 1000000) {
            room.settings.startingChips = Math.round(s.startingChips);
            for (const p of room.players) {
              p.chips = room.settings.startingChips;
            }
          }
        }
        if (typeof s.smallBlind === 'number' && s.smallBlind >= 1 && s.smallBlind <= 100000) {
          room.settings.smallBlind = Math.round(s.smallBlind);
        }
        if (typeof s.bigBlind === 'number' && s.bigBlind >= room.settings.smallBlind * 2) {
          room.settings.bigBlind = Math.round(s.bigBlind);
        } else if (typeof s.smallBlind === 'number') {
          room.settings.bigBlind = room.settings.smallBlind * 2;
        }
        if (s.blindsMode === 'fixed' || s.blindsMode === 'escalating') {
          room.settings.blindsMode = s.blindsMode;
        }
        if (typeof s.escalateEveryHands === 'number' && s.escalateEveryHands >= 1 && s.escalateEveryHands <= 50) {
          room.settings.escalateEveryHands = Math.round(s.escalateEveryHands);
        }
        if (s.turnMode === 'untimed' || s.turnMode === 'timed') {
          room.settings.turnMode = s.turnMode;
        }
        if (typeof s.turnSeconds === 'number' && s.turnSeconds >= 10 && s.turnSeconds <= 180) {
          room.settings.turnSeconds = Math.round(s.turnSeconds);
        }
        if (typeof s.maxPlayers === 'number' && s.maxPlayers >= 2 && s.maxPlayers <= 10) {
          room.settings.maxPlayers = Math.max(room.players.length, Math.round(s.maxPlayers));
        }
        this.broadcastState();
        await this.saveRoom();
        break;
      }

      case 'add_ai': {
        if (!isHost) return;
        if (room.players.length >= room.settings.maxPlayers || room.players.length >= 10) {
          return this.sendTo(ws, { type: 'error', message: 'Table is already at max seats.' });
        }
        const usedNames = new Set(room.players.map((p) => p.name));
        const aiName = AI_NAMES.find((n) => !usedNames.has(n)) || `Bot ${room.players.length + 1}`;
        const waiting = room.status === 'playing' && room.game.phase !== 'idle' && room.game.phase !== 'showdown';
        this.seatPlayer(`ai_${crypto.randomUUID()}`, aiName, true, waiting);
        this.log(`${aiName} (AI) took a seat.`);
        this.broadcastState();
        await this.saveRoom();
        break;
      }

      case 'remove_player': {
        if (!isHost) return;
        const targetId = msg.playerId;
        const idx = room.players.findIndex((p) => p.id === targetId);
        if (idx === -1) return;
        const target = room.players[idx];
        if (target.clientId === room.hostClientId) {
          return this.sendTo(ws, { type: 'error', message: 'Host cannot remove themselves.' });
        }
        // If mid-hand, fold them first so pot/turn stays consistent
        if (room.status === 'playing' && room.game.phase !== 'idle' && room.game.phase !== 'showdown') {
          if (!target.folded && !target.waitingForNextHand) {
            target.folded = true;
            if (room.game.turnIndex === idx) {
              this.advanceTurnOrStreet();
            }
          }
        }
        room.players.splice(idx, 1);
        // Adjust indices if needed
        if (room.game.dealerIndex >= room.players.length) room.game.dealerIndex = 0;
        if (room.game.turnIndex > idx) room.game.turnIndex--;
        this.log(`${target.name} was removed from the table.`);
        this.broadcastState();
        await this.saveRoom();
        break;
      }

      case 'start_game': {
        if (!isHost) return;
        const eligible = room.players.filter((p) => p.chips > 0);
        if (eligible.length < 2) {
          return this.sendTo(ws, { type: 'error', message: 'Need at least 2 players with chips to start.' });
        }
        room.status = 'playing';
        room.game.handNumber = 0;
        room.game.dealerIndex = -1;
        await this.startNewHand();
        break;
      }

      case 'next_hand': {
        if (!isHost) return;
        if (room.status === 'playing' && (room.game.phase === 'showdown' || room.game.phase === 'idle')) {
          await this.startNewHand();
        }
        break;
      }

      case 'reset_game': {
        if (!isHost) return;
        room.status = 'lobby';
        room.joinRequest = null;
        room.game = {
          handNumber: 0,
          phase: 'idle',
          dealerIndex: -1,
          sbIndex: -1,
          bbIndex: -1,
          turnIndex: -1,
          turnDeadline: null,
          showdownDeadline: null,
          smallBlind: room.settings.smallBlind,
          bigBlind: room.settings.bigBlind,
          currentBet: 0,
          lastRaise: room.settings.bigBlind,
          pot: 0,
          communityCards: [],
          deck: [],
          wentToShowdown: false,
          winners: [],
          actionLog: ['Game reset to lobby.'],
        };
        for (const p of room.players) {
          p.chips = room.settings.startingChips;
          p.holeCards = [];
          p.currentBet = 0;
          p.totalHandBet = 0;
          p.folded = false;
          p.allIn = false;
          p.hasActed = false;
          p.waitingForNextHand = false;
          p.lastAction = '';
        }
        await this.state.storage.deleteAlarm();
        this.broadcastState();
        await this.saveRoom();
        break;
      }

      case 'request_join_table': {
        if (room.players.some((p) => p.clientId === session.clientId)) return;
        if (room.players.length >= room.settings.maxPlayers || room.players.length >= 10) {
          return this.sendTo(ws, { type: 'error', message: 'Table is full (max 10 seats).' });
        }
        if (room.joinRequest) {
          return this.sendTo(ws, { type: 'error', message: 'A join vote is already in progress.' });
        }
        const spec = room.spectators.find((s) => s.clientId === session.clientId);
        const reqName = (spec && spec.name) || session.name || 'Guest';
        const humanVoters = room.players.filter((p) => !p.isAi);
        if (humanVoters.length === 0) {
          this.seatPlayer(session.clientId, reqName, false, true);
          room.spectators = room.spectators.filter((s) => s.clientId !== session.clientId);
          this.log(`${reqName} will be dealt in next hand.`);
          this.broadcastState();
          await this.saveRoom();
          return;
        }
        room.joinRequest = {
          clientId: session.clientId,
          name: reqName,
          votes: {},
        };
        this.log(`${reqName} requested to join the table (needs everyone's approval).`);
        this.broadcastState();
        await this.saveRoom();
        break;
      }

      case 'vote_join_request': {
        if (!room.joinRequest) return;
        const voter = room.players.find((p) => p.clientId === session.clientId && !p.isAi);
        if (!voter) return;

        if (!msg.approve) {
          const declinedName = room.joinRequest.name;
          room.joinRequest = null;
          this.log(`${voter.name} declined ${declinedName}'s join request.`);
          this.broadcastState();
          await this.saveRoom();
          return;
        }

        room.joinRequest.votes[voter.id] = true;
        const humanVoters = room.players.filter((p) => !p.isAi);
        const allApproved = humanVoters.every((p) => room.joinRequest.votes[p.id] === true);
        if (allApproved) {
          const { clientId, name } = room.joinRequest;
          room.joinRequest = null;
          if (room.players.length < room.settings.maxPlayers && room.players.length < 10) {
            const waiting = room.game.phase !== 'idle' && room.game.phase !== 'showdown';
            this.seatPlayer(clientId, name, false, waiting);
            room.spectators = room.spectators.filter((s) => s.clientId !== clientId);
            this.log(`Everyone approved! ${name} is joining the table.`);
          }
        }
        this.broadcastState();
        await this.saveRoom();
        break;
      }

      case 'donate_chips': {
        const donor = room.players.find((p) => p.clientId === session.clientId);
        const recipient = room.players.find((p) => p.id === msg.toPlayerId);
        const amount = Math.floor(Number(msg.amount));
        if (!donor || !recipient || donor.id === recipient.id) return;
        if (!Number.isFinite(amount) || amount <= 0) {
          return this.sendTo(ws, { type: 'error', message: 'Enter a valid chip amount to donate.' });
        }
        if (amount > donor.chips) {
          return this.sendTo(ws, { type: 'error', message: 'You cannot donate more chips than your available stack.' });
        }
        donor.chips -= amount;
        recipient.chips += amount;
        this.log(`${donor.name} donated ${amount} chips to ${recipient.name}.`);
        this.broadcastState();
        await this.saveRoom();
        break;
      }

      case 'player_action': {
        if (room.status !== 'playing') return;
        const g = room.game;
        if (g.turnIndex < 0 || g.phase === 'showdown' || g.phase === 'idle') return;
        const currentPlayer = room.players[g.turnIndex];
        if (!currentPlayer || currentPlayer.clientId !== session.clientId) return;

        await this.handlePlayerAction(currentPlayer, msg.action, msg.amount);
        break;
      }
    }
  }

  seatPlayer(clientId, name, isAi, waitingForNextHand) {
    const id = isAi ? clientId : `p_${crypto.randomUUID().slice(0, 8)}`;
    this.room.players.push({
      id,
      clientId,
      name,
      isAi,
      chips: this.room.settings.startingChips,
      seatIndex: this.room.players.length,
      connected: true,
      holeCards: [],
      currentBet: 0,
      totalHandBet: 0,
      folded: waitingForNextHand,
      allIn: false,
      hasActed: false,
      waitingForNextHand,
      lastAction: waitingForNextHand ? 'Waiting' : '',
    });
  }

  async startNewHand() {
    const room = this.room;
    const g = room.game;

    // Clear waiting flags for anyone with chips
    for (const p of room.players) {
      p.waitingForNextHand = p.chips <= 0;
      p.holeCards = [];
      p.currentBet = 0;
      p.totalHandBet = 0;
      p.folded = p.chips <= 0;
      p.allIn = false;
      p.hasActed = false;
      p.lastAction = p.chips <= 0 ? 'Out of chips' : '';
    }

    const activePlayers = room.players.filter((p) => p.chips > 0);
    if (activePlayers.length < 2) {
      g.phase = 'idle';
      g.turnIndex = -1;
      g.turnDeadline = null;
      g.showdownDeadline = null;
      this.log('Waiting for at least 2 players with chips (donate chips or reset).');
      await this.state.storage.deleteAlarm();
      this.broadcastState();
      await this.saveRoom();
      return;
    }

    g.handNumber += 1;
    g.winners = [];
    g.communityCards = [];
    g.wentToShowdown = false;
    g.showdownDeadline = null;
    g.pot = 0;
    g.currentBet = 0;

    // Blinds calculation (fixed vs escalating)
    let sb = room.settings.smallBlind;
    let bb = room.settings.bigBlind;
    if (room.settings.blindsMode === 'escalating') {
      const level = Math.floor((g.handNumber - 1) / room.settings.escalateEveryHands);
      const mult = Math.pow(2, Math.min(level, 8));
      sb = room.settings.smallBlind * mult;
      bb = room.settings.bigBlind * mult;
    }
    g.smallBlind = sb;
    g.bigBlind = bb;
    g.lastRaise = bb;

    // Rotate dealer button among players with chips
    g.dealerIndex = this.nextActiveIndex(g.dealerIndex);

    // Heads-up vs 3+ players blind positions
    if (activePlayers.length === 2) {
      g.sbIndex = g.dealerIndex;
      g.bbIndex = this.nextActiveIndex(g.dealerIndex);
    } else {
      g.sbIndex = this.nextActiveIndex(g.dealerIndex);
      g.bbIndex = this.nextActiveIndex(g.sbIndex);
    }

    // Shuffle & deal 2 hole cards to each active player
    g.deck = createShuffledDeck();
    for (const p of room.players) {
      if (!p.waitingForNextHand) {
        p.holeCards = [g.deck.pop(), g.deck.pop()];
      }
    }

    // Post blinds
    this.postBlind(room.players[g.sbIndex], sb, 'SB');
    this.postBlind(room.players[g.bbIndex], bb, 'BB');
    g.currentBet = Math.max(room.players[g.sbIndex].currentBet, room.players[g.bbIndex].currentBet);

    g.phase = 'preflop';
    this.log(`--- Hand #${g.handNumber} (Blinds ${sb}/${bb}) ---`);

    // First to act pre-flop is left of BB
    g.turnIndex = this.nextCanActIndex(g.bbIndex);
    await this.scheduleNextAlarm();
    this.broadcastState();
    await this.saveRoom();
  }

  postBlind(player, amount, label) {
    const paid = Math.min(player.chips, amount);
    player.chips -= paid;
    player.currentBet += paid;
    player.totalHandBet += paid;
    this.room.game.pot += paid;
    if (player.chips === 0) {
      player.allIn = true;
    }
    player.lastAction = `${label} ${paid}`;
  }

  nextActiveIndex(fromIndex) {
    const n = this.room.players.length;
    for (let step = 1; step <= n; step++) {
      const idx = (fromIndex + step + n) % n;
      const p = this.room.players[idx];
      if (!p.waitingForNextHand && !p.folded) return idx;
    }
    return -1;
  }

  nextCanActIndex(fromIndex) {
    const n = this.room.players.length;
    for (let step = 1; step <= n; step++) {
      const idx = (fromIndex + step + n) % n;
      const p = this.room.players[idx];
      if (!p.waitingForNextHand && !p.folded && !p.allIn) return idx;
    }
    return -1;
  }

  async handlePlayerAction(player, action, rawAmount) {
    const g = this.room.game;
    const toCall = Math.max(0, g.currentBet - player.currentBet);

    if (action === 'fold') {
      player.folded = true;
      player.hasActed = true;
      player.lastAction = 'Fold';
      this.log(`${player.name} folded.`);
    } else if (action === 'check') {
      if (toCall > 0) return; // Invalid check when facing bet
      player.hasActed = true;
      player.lastAction = 'Check';
      this.log(`${player.name} checked.`);
    } else if (action === 'call') {
      const paid = Math.min(player.chips, toCall);
      player.chips -= paid;
      player.currentBet += paid;
      player.totalHandBet += paid;
      g.pot += paid;
      player.hasActed = true;
      if (player.chips === 0) {
        player.allIn = true;
        player.lastAction = `All-In ${player.currentBet}`;
        this.log(`${player.name} called ${paid} (All-In).`);
      } else {
        player.lastAction = paid === 0 ? 'Check' : `Call ${paid}`;
        this.log(`${player.name} ${paid === 0 ? 'checked' : `called ${paid}`}.`);
      }
    } else if (action === 'raise') {
      const targetBet = Math.floor(Number(rawAmount));
      const maxTotal = player.currentBet + player.chips;
      if (!Number.isFinite(targetBet) || targetBet <= g.currentBet) return;
      const clampedTarget = Math.min(targetBet, maxTotal);
      const minRaiseTo = Math.min(maxTotal, g.currentBet + Math.max(g.bigBlind, g.lastRaise));
      if (clampedTarget < minRaiseTo && clampedTarget < maxTotal) return;

      const added = clampedTarget - player.currentBet;
      const raiseDelta = clampedTarget - g.currentBet;
      if (raiseDelta >= g.lastRaise) {
        g.lastRaise = raiseDelta;
      }

      player.chips -= added;
      player.currentBet = clampedTarget;
      player.totalHandBet += added;
      g.pot += added;
      g.currentBet = clampedTarget;
      player.hasActed = true;
      if (player.chips === 0) {
        player.allIn = true;
        player.lastAction = `All-In ${clampedTarget}`;
        this.log(`${player.name} went All-In to ${clampedTarget}!`);
      } else {
        player.lastAction = `Raise ${clampedTarget}`;
        this.log(`${player.name} raised to ${clampedTarget}.`);
      }

      // Re-open action for other non-folded, non-all-in players
      for (const other of this.room.players) {
        if (other.id !== player.id && !other.folded && !other.allIn && !other.waitingForNextHand) {
          other.hasActed = false;
        }
      }
    } else {
      return;
    }

    await this.advanceTurnOrStreet();
  }

  async advanceTurnOrStreet() {
    const room = this.room;
    const g = room.game;

    const remaining = room.players.filter((p) => !p.waitingForNextHand && !p.folded);
    if (remaining.length === 1) {
      // Everyone else folded -> uncontested win (hole cards stay hidden!)
      const winner = remaining[0];
      winner.chips += g.pot;
      g.phase = 'showdown';
      g.wentToShowdown = false;
      g.turnIndex = -1;
      g.turnDeadline = null;
      g.winners = [{ playerId: winner.id, name: winner.name, amount: g.pot, handName: 'Opponents Folded' }];
      this.log(`${winner.name} wins ${g.pot} chips (all others folded).`);
      g.showdownDeadline = Date.now() + 6500;
      await this.scheduleNextAlarm();
      this.broadcastState();
      await this.saveRoom();
      return;
    }

    // Check if betting round is complete
    const canAct = room.players.filter((p) => !p.waitingForNextHand && !p.folded && !p.allIn);
    const roundDone = canAct.every((p) => p.hasActed && p.currentBet === g.currentBet);

    if (!roundDone) {
      g.turnIndex = this.nextCanActIndex(g.turnIndex);
      await this.scheduleNextAlarm();
      this.broadcastState();
      await this.saveRoom();
      return;
    }

    // Move to next street
    for (const p of room.players) {
      p.currentBet = 0;
      p.hasActed = false;
      if (!p.folded && !p.allIn && !p.waitingForNextHand) {
        p.lastAction = '';
      }
    }
    g.currentBet = 0;
    g.lastRaise = g.bigBlind;

    // If <= 1 player can still bet (everyone else is all-in), run out remaining streets to showdown
    const runOutAll = canAct.length <= 1;

    const advanceStreet = () => {
      if (g.phase === 'preflop') {
        g.phase = 'flop';
        g.communityCards.push(g.deck.pop(), g.deck.pop(), g.deck.pop());
        this.log('Flop dealt.');
      } else if (g.phase === 'flop') {
        g.phase = 'turn';
        g.communityCards.push(g.deck.pop());
        this.log('Turn dealt.');
      } else if (g.phase === 'turn') {
        g.phase = 'river';
        g.communityCards.push(g.deck.pop());
        this.log('River dealt.');
      } else if (g.phase === 'river') {
        g.phase = 'showdown';
      }
    };

    if (runOutAll) {
      while (g.phase !== 'showdown') {
        advanceStreet();
      }
      await this.resolveShowdown();
      return;
    }

    advanceStreet();
    if (g.phase === 'showdown') {
      await this.resolveShowdown();
      return;
    }

    g.turnIndex = this.nextCanActIndex(g.dealerIndex);
    await this.scheduleNextAlarm();
    this.broadcastState();
    await this.saveRoom();
  }

  async resolveShowdown() {
    const room = this.room;
    const g = room.game;
    g.phase = 'showdown';
    g.wentToShowdown = true;
    g.turnIndex = -1;
    g.turnDeadline = null;

    const contenders = room.players.filter((p) => !p.waitingForNextHand && !p.folded);
    const evalMap = new Map();
    for (const p of contenders) {
      evalMap.set(p.id, evaluateHand([...p.holeCards, ...g.communityCards]));
    }

    const pots = computeSidePots(room.players);
    const payouts = new Map();

    for (const pot of pots) {
      const eligible = contenders.filter((p) => pot.eligibleIds.includes(p.id));
      if (eligible.length === 0) continue;

      let bestEval = null;
      let potWinners = [];
      for (const p of eligible) {
        const ev = evalMap.get(p.id);
        if (!bestEval) {
          bestEval = ev;
          potWinners = [p];
        } else {
          const cmp = compareHands(ev, bestEval);
          if (cmp > 0) {
            bestEval = ev;
            potWinners = [p];
          } else if (cmp === 0) {
            potWinners.push(p);
          }
        }
      }

      const share = Math.floor(pot.amount / potWinners.length);
      let remainder = pot.amount % potWinners.length;
      for (const w of potWinners) {
        const extra = remainder > 0 ? 1 : 0;
        if (remainder > 0) remainder--;
        payouts.set(w.id, (payouts.get(w.id) || 0) + share + extra);
      }
    }

    g.winners = [];
    for (const [playerId, amount] of payouts.entries()) {
      const p = room.players.find((pl) => pl.id === playerId);
      if (p) {
        p.chips += amount;
        const ev = evalMap.get(playerId);
        g.winners.push({
          playerId,
          name: p.name,
          amount,
          handName: ev ? ev.categoryName : 'Winner',
        });
        this.log(`${p.name} wins ${amount} with ${ev ? ev.categoryName : 'best hand'}!`);
      }
    }

    g.showdownDeadline = Date.now() + 7000;
    await this.scheduleNextAlarm();
    this.broadcastState();
    await this.saveRoom();
  }

  async scheduleNextAlarm() {
    const g = this.room.game;
    if (g.phase === 'showdown' && g.showdownDeadline) {
      await this.state.storage.setAlarm(g.showdownDeadline);
      return;
    }
    if (g.turnIndex >= 0 && g.phase !== 'idle' && g.phase !== 'showdown') {
      const current = this.room.players[g.turnIndex];
      if (current && current.isAi) {
        g.turnDeadline = null;
        await this.state.storage.setAlarm(Date.now() + 900);
        return;
      }
      if (this.room.settings.turnMode === 'timed') {
        g.turnDeadline = Date.now() + this.room.settings.turnSeconds * 1000;
        await this.state.storage.setAlarm(g.turnDeadline);
        return;
      }
    }
    g.turnDeadline = null;
    await this.state.storage.deleteAlarm();
  }

  async alarm() {
    if (!this.room || this.room.status !== 'playing') return;
    const g = this.room.game;
    const now = Date.now();

    if (g.phase === 'showdown' && g.showdownDeadline && now >= g.showdownDeadline - 50) {
      await this.startNewHand();
      return;
    }

    if (g.turnIndex >= 0 && g.phase !== 'idle' && g.phase !== 'showdown') {
      const current = this.room.players[g.turnIndex];
      if (!current) return;

      if (current.isAi) {
        const decision = decideAiAction(current, {
          currentBet: g.currentBet,
          bigBlind: g.bigBlind,
          lastRaise: g.lastRaise,
          pot: g.pot,
          communityCards: g.communityCards,
        });
        await this.handlePlayerAction(current, decision.action, decision.amount);
        return;
      }

      if (this.room.settings.turnMode === 'timed' && g.turnDeadline && now >= g.turnDeadline - 50) {
        const toCall = Math.max(0, g.currentBet - current.currentBet);
        this.log(`${current.name} timed out.`);
        await this.handlePlayerAction(current, toCall === 0 ? 'check' : 'fold');
      }
    }
  }

  sanitizeForSession(session) {
    const room = this.room;
    const g = room.game;
    const showAllHands = g.phase === 'showdown' && g.wentToShowdown;

    return {
      code: room.code,
      status: room.status,
      isHost: session.role === 'player' && session.clientId === room.hostClientId,
      myClientId: session.clientId,
      role: session.role,
      settings: room.settings,
      spectators: room.spectators,
      joinRequest: room.joinRequest,
      players: room.players.map((p, idx) => {
        const isSelf = session.role === 'player' && p.clientId === session.clientId;
        const reveal = isSelf || (showAllHands && !p.folded && !p.waitingForNextHand);
        return {
          id: p.id,
          name: p.name,
          isAi: p.isAi,
          isHost: p.clientId === room.hostClientId,
          isSelf,
          chips: p.chips,
          connected: p.connected,
          currentBet: p.currentBet,
          folded: p.folded,
          allIn: p.allIn,
          waitingForNextHand: p.waitingForNextHand,
          lastAction: p.lastAction,
          isDealer: idx === g.dealerIndex,
          isSB: idx === g.sbIndex,
          isBB: idx === g.bbIndex,
          isTurn: idx === g.turnIndex,
          hasCards: p.holeCards.length === 2 && !p.folded && !p.waitingForNextHand,
          holeCards: reveal ? p.holeCards : null,
        };
      }),
      game: {
        handNumber: g.handNumber,
        phase: g.phase,
        smallBlind: g.smallBlind,
        bigBlind: g.bigBlind,
        currentBet: g.currentBet,
        lastRaise: g.lastRaise,
        pot: g.pot,
        communityCards: g.communityCards,
        turnDeadline: g.turnDeadline,
        showdownDeadline: g.showdownDeadline,
        winners: g.winners,
        actionLog: g.actionLog,
      },
    };
  }

  sendTo(ws, payload) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Ignore closed sockets
    }
  }

  broadcastState() {
    for (const [ws, session] of this.sessions.entries()) {
      this.sendTo(ws, {
        type: 'state',
        state: this.sanitizeForSession(session),
      });
    }
  }
}
