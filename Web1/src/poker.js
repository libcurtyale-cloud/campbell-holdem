// Pure Texas Hold'em deck, 7-card hand evaluator, side-pot calculator, and AI decision logic.

export const SUITS = ['s', 'h', 'd', 'c'];
export const RANKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];

const RANK_LABELS = {
  2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8',
  9: '9', 10: '10', 11: 'J', 12: 'Q', 13: 'K', 14: 'A',
};

const CATEGORY_NAMES = [
  'High Card',
  'One Pair',
  'Two Pair',
  'Three of a Kind',
  'Straight',
  'Flush',
  'Full House',
  'Four of a Kind',
  'Straight Flush',
];

export function formatCard(card) {
  return `${RANK_LABELS[card.rank]}${card.suit}`;
}

export function createShuffledDeck() {
  const deck = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      deck.push({ rank, suit });
    }
  }
  // Cryptographic Fisher-Yates shuffle
  const rand = new Uint32Array(deck.length);
  crypto.getRandomValues(rand);
  for (let i = deck.length - 1; i > 0; i--) {
    const j = rand[i] % (i + 1);
    const tmp = deck[i];
    deck[i] = deck[j];
    deck[j] = tmp;
  }
  return deck;
}

function evaluateFive(cards) {
  const ranks = cards.map((c) => c.rank).sort((a, b) => b - a);
  const suits = cards.map((c) => c.suit);
  const isFlush = suits.every((s) => s === suits[0]);

  // Check straight (including A-2-3-4-5 wheel)
  const uniqueRanks = [...new Set(ranks)];
  let straightHigh = 0;
  if (uniqueRanks.length === 5) {
    if (uniqueRanks[0] - uniqueRanks[4] === 4) {
      straightHigh = uniqueRanks[0];
    } else if (
      uniqueRanks[0] === 14 &&
      uniqueRanks[1] === 5 &&
      uniqueRanks[2] === 4 &&
      uniqueRanks[3] === 3 &&
      uniqueRanks[4] === 2
    ) {
      straightHigh = 5;
    }
  }

  // Count rank frequencies
  const counts = new Map();
  for (const r of ranks) {
    counts.set(r, (counts.get(r) || 0) + 1);
  }
  const groups = [...counts.entries()].sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return b[0] - a[0];
  });

  let category = 0;
  let kickers = [];

  if (isFlush && straightHigh > 0) {
    category = 8;
    kickers = [straightHigh];
  } else if (groups[0][1] === 4) {
    category = 7;
    kickers = [groups[0][0], groups[1][0]];
  } else if (groups[0][1] === 3 && groups[1][1] === 2) {
    category = 6;
    kickers = [groups[0][0], groups[1][0]];
  } else if (isFlush) {
    category = 5;
    kickers = ranks;
  } else if (straightHigh > 0) {
    category = 4;
    kickers = [straightHigh];
  } else if (groups[0][1] === 3) {
    category = 3;
    kickers = [groups[0][0], ...groups.slice(1).map((g) => g[0])];
  } else if (groups[0][1] === 2 && groups[1][1] === 2) {
    category = 2;
    kickers = [groups[0][0], groups[1][0], groups[2][0]];
  } else if (groups[0][1] === 2) {
    category = 1;
    kickers = [groups[0][0], ...groups.slice(1).map((g) => g[0])];
  } else {
    category = 0;
    kickers = ranks;
  }

  let categoryName = CATEGORY_NAMES[category];
  if (category === 8 && straightHigh === 14) {
    categoryName = 'Royal Flush';
  }

  return { category, categoryName, kickers, bestFive: cards };
}

export function compareHands(a, b) {
  if (a.category !== b.category) return a.category - b.category;
  const len = Math.max(a.kickers.length, b.kickers.length);
  for (let i = 0; i < len; i++) {
    const ka = a.kickers[i] || 0;
    const kb = b.kickers[i] || 0;
    if (ka !== kb) return ka - kb;
  }
  return 0;
}

export function evaluateHand(cards) {
  if (cards.length < 5) {
    throw new Error(`Need at least 5 cards to evaluate, got ${cards.length}`);
  }
  if (cards.length === 5) {
    return evaluateFive(cards);
  }
  let best = null;
  const n = cards.length;
  for (let i = 0; i < n - 4; i++) {
    for (let j = i + 1; j < n - 3; j++) {
      for (let k = j + 1; k < n - 2; k++) {
        for (let l = k + 1; l < n - 1; l++) {
          for (let m = l + 1; m < n; m++) {
            const hand = evaluateFive([cards[i], cards[j], cards[k], cards[l], cards[m]]);
            if (!best || compareHands(hand, best) > 0) {
              best = hand;
            }
          }
        }
      }
    }
  }
  return best;
}

/**
 * Computes main pot and side pots from players' totalHandBet amounts.
 * Returns array of { amount, eligibleIds }.
 */
export function computeSidePots(players) {
  const contributors = players.filter((p) => p.totalHandBet > 0);
  if (contributors.length === 0) return [];

  const levels = [...new Set(contributors.map((p) => p.totalHandBet))].sort((a, b) => a - b);
  const rawPots = [];
  let prev = 0;

  for (const level of levels) {
    const delta = level - prev;
    if (delta <= 0) continue;
    const inLevel = contributors.filter((p) => p.totalHandBet >= level);
    const amount = delta * inLevel.length;
    const eligibleIds = inLevel.filter((p) => !p.folded).map((p) => p.id);
    rawPots.push({ amount, eligibleIds });
    prev = level;
  }

  // Merge consecutive pots with identical eligibleIds (caused by folded players' bet levels)
  const merged = [];
  for (const pot of rawPots) {
    const key = pot.eligibleIds.slice().sort().join(',');
    const last = merged[merged.length - 1];
    if (last && last.eligibleIds.slice().sort().join(',') === key) {
      last.amount += pot.amount;
    } else {
      merged.push(pot);
    }
  }
  return merged;
}

/**
 * Simple, fun AI decision maker for optional AI seats.
 */
export function decideAiAction(player, game) {
  const toCall = Math.max(0, game.currentBet - player.currentBet);
  const canCheck = toCall === 0;
  const maxTotalBet = player.currentBet + player.chips;
  const minRaiseIncrement = Math.max(game.bigBlind, game.lastRaise || game.bigBlind);
  const minRaiseTo = Math.min(maxTotalBet, game.currentBet + minRaiseIncrement);

  const randByte = new Uint32Array(1);
  crypto.getRandomValues(randByte);
  const roll = (randByte[0] % 1000) / 1000;

  // Estimate hand strength 0..1
  let strength = 0.35;
  const hole = player.holeCards || [];
  if (hole.length === 2) {
    if (game.communityCards.length >= 3) {
      const evalRes = evaluateHand([...hole, ...game.communityCards]);
      // Category 0..8 -> map to strength
      const baseByCat = [0.22, 0.48, 0.66, 0.78, 0.84, 0.88, 0.93, 0.97, 0.99];
      strength = baseByCat[evalRes.category] || 0.3;
      if (evalRes.category === 1 && evalRes.kickers[0] >= 11) strength += 0.08;
    } else {
      // Pre-flop heuristic
      const [c1, c2] = hole;
      const hi = Math.max(c1.rank, c2.rank);
      const lo = Math.min(c1.rank, c2.rank);
      const suited = c1.suit === c2.suit;
      const paired = hi === lo;
      if (paired) {
        strength = 0.58 + (hi / 14) * 0.35;
      } else {
        strength = 0.2 + (hi / 14) * 0.28 + (lo / 14) * 0.14 + (suited ? 0.06 : 0) + (hi - lo <= 2 ? 0.04 : 0);
      }
    }
  }

  // Pot odds factor
  const potAfterCall = Math.max(1, game.pot + toCall);
  const potOdds = toCall / potAfterCall;

  // Occasional bluff / looseness
  const effectiveStrength = Math.min(1, Math.max(0, strength + (roll - 0.5) * 0.18));

  if (canCheck) {
    if (effectiveStrength > 0.72 && player.chips > game.bigBlind && roll > 0.3) {
      const betSize = Math.min(
        maxTotalBet,
        Math.max(minRaiseTo, Math.round((game.pot * 0.5 + game.bigBlind) / 5) * 5)
      );
      if (betSize > game.currentBet) {
        return { action: 'raise', amount: betSize };
      }
    }
    return { action: 'check' };
  }

  // Facing a bet
  if (toCall >= player.chips) {
    // All-in call decision
    if (effectiveStrength >= 0.55 || (potOdds < 0.25 && effectiveStrength >= 0.42)) {
      return { action: 'call' };
    }
    return { action: 'fold' };
  }

  if (effectiveStrength > 0.80 && roll > 0.35 && maxTotalBet > game.currentBet) {
    const raiseTo = Math.min(
      maxTotalBet,
      Math.max(minRaiseTo, game.currentBet + minRaiseIncrement * 2)
    );
    if (raiseTo > game.currentBet) {
      return { action: 'raise', amount: raiseTo };
    }
  }

  if (effectiveStrength >= potOdds + 0.12 || toCall <= game.bigBlind * 1.5 && effectiveStrength >= 0.32) {
    return { action: 'call' };
  }

  return { action: 'fold' };
}
