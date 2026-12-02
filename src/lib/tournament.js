// Round robin via the standard "circle method": fix one team, rotate the
// rest each round. If the team count is odd, a null "bye" seat is added —
// whoever draws it sits out that round.
export function generateRoundRobin(teamIds) {
  let arr = [...teamIds];
  if (arr.length % 2 !== 0) arr.push(null);

  const n = arr.length;
  const rounds = n - 1;
  const half = n / 2;
  const matches = [];

  for (let r = 0; r < rounds; r++) {
    for (let i = 0; i < half; i++) {
      const a = arr[i];
      const b = arr[n - 1 - i];
      if (a !== null && b !== null) {
        matches.push({ round: r + 1, matchIndex: i, team1: a, team2: b, isBye: false });
      } else {
        const solo = a !== null ? a : b;
        if (solo !== null) {
          matches.push({ round: r + 1, matchIndex: i, team1: solo, team2: null, isBye: true });
        }
      }
    }
    // Rotate everyone except the fixed first seat.
    arr = [arr[0], arr[n - 1], ...arr.slice(1, n - 1)];
  }

  return matches;
}

function nextPowerOfTwo(n) {
  return Math.pow(2, Math.ceil(Math.log2(Math.max(n, 1))));
}

// Standard bracket seeding order (the same pattern tournament brackets
// use, e.g. 1v8, 4v5, 2v7, 3v6 for a field of 8) — this is what makes
// byes land on the top seeds and spread out, instead of stacking
// multiple byes onto one team when the field isn't a power of two.
function seedOrder(size) {
  let seeds = [1];
  while (seeds.length < size) {
    const n = seeds.length * 2;
    const next = [];
    for (const s of seeds) next.push(s, n + 1 - s);
    seeds = next;
  }
  return seeds;
}

// Builds a single-elimination bracket skeleton: round 1 has real teams
// seeded in standard bracket order (padded with byes up to the next
// power of two), every later round is empty placeholder matches
// waiting for winners to advance into them. Team order given is
// treated as seed order (first team = top seed). Returns a flat list;
// round r's match at matchIndex i feeds into round r+1's match at
// matchIndex floor(i/2), slot (i % 2) + 1 — the caller links these
// ids after inserting rows into the database.
export function buildBracketSkeleton(teamIds) {
  const size = nextPowerOfTwo(teamIds.length);
  const order = seedOrder(size);
  const slots = order.map((seed) => (seed <= teamIds.length ? teamIds[seed - 1] : null));

  const totalRounds = Math.log2(size);
  const matches = [];

  for (let i = 0; i < size / 2; i++) {
    const team1 = slots[i * 2];
    const team2 = slots[i * 2 + 1];
    matches.push({
      round: 1,
      matchIndex: i,
      team1,
      team2,
      isBye: !team1 || !team2,
    });
  }

  let count = size / 2;
  for (let r = 2; r <= totalRounds; r++) {
    count = count / 2;
    for (let i = 0; i < count; i++) {
      matches.push({ round: r, matchIndex: i, team1: null, team2: null, isBye: false });
    }
  }

  return matches;
}

// Names a bracket round based on how many rounds remain until the final —
// e.g. with 3 total rounds: round 1 = Quarterfinals, round 2 = Semifinals,
// round 3 = Final. Falls back to "Round of N" for anything bigger.
export function roundLabel(roundNumber, totalRounds) {
  const fromEnd = totalRounds - roundNumber;
  if (fromEnd === 0) return "FINAL";
  if (fromEnd === 1) return "SEMIFINALS";
  if (fromEnd === 2) return "QUARTERFINALS";
  const teamsInRound = Math.pow(2, fromEnd + 1);
  return `ROUND OF ${teamsInRound}`;
}

function pairKey(a, b) {
  return [a, b].sort().join("|");
}
function teamPairKey(teamA, teamB) {
  return [[...teamA].sort().join(","), [...teamB].sort().join(",")].sort().join("|");
}

// Generates ONE open-play round: dynamically pairs players (doubles) or
// matches them directly (singles). Players with fewer games played so
// far are prioritized for inclusion — this is what lets a latecomer
// catch up to everyone else's total over subsequent rounds. Repeat
// partners/opponents are avoided where possible, but with small groups
// or many rounds a repeat is sometimes unavoidable — this is a fairness
// heuristic, not a mathematically perfect covering design.
// Picks which players fill this round's limited slots. Normally that's
// just "whoever has played the fewest games" — but when mixed doubles is
// required, picking purely by that rule can accidentally select an
// unbalanced group (e.g. 3 men + 1 woman out of 6 players) that literally
// cannot form all-mixed pairs no matter how good the pairing step is.
// This aims for an even men/women split first, then applies the
// fewest-games priority within each gender.
export function selectRoundPool(rankedPlayers, activeCount, genderMode, matchType) {
  if (matchType !== "doubles" || (genderMode !== "mixed" && genderMode !== "grouped")) {
    return rankedPlayers.slice(0, activeCount).map((p) => p.id);
  }
  if (genderMode === "mixed") {
    // Start from ordinary fair selection — do NOT always maximize how many
    // women are included. With few women relative to men (e.g. 3 women,
    // 10 men), always cramming in every available woman every round means
    // she plays every single round while men merely rotate through the
    // leftover slots — women end up playing far more total games than any
    // individual man. Only adjust the fair selection if it's not actually
    // feasible: every included woman needs an available male partner.
    const initial = rankedPlayers.slice(0, activeCount);
    const initialWomen = initial.filter((p) => p.gender === "women");
    const totalNonWomen = rankedPlayers.filter((p) => p.gender !== "women").length;
    const maxFeasibleWomen = Math.min(Math.floor(activeCount / 2), totalNonWomen);
    if (initialWomen.length <= maxFeasibleWomen) return initial.map((p) => p.id);
    const keptWomen = initialWomen.slice(0, maxFeasibleWomen);
    const initialNonWomen = initial.filter((p) => p.gender !== "women");
    const selectedIds = new Set(initial.map((p) => p.id));
    const excess = initialWomen.length - maxFeasibleWomen;
    const backfill = rankedPlayers.filter((p) => !selectedIds.has(p.id) && p.gender !== "women").slice(0, excess);
    return [...keptWomen, ...initialNonWomen, ...backfill].slice(0, activeCount).map((p) => p.id);
  }
  // Grouped mode: start from ordinary fair selection, then round the
  // number of women in it down to a multiple of 4 — an EVEN number of
  // women's TEAMS (not just an even number of women) — so they can
  // always be paired fully against each other with zero crossover into
  // a mixed match. The women bumped out are backfilled with the next
  // fairest non-women; if there aren't enough non-women available to
  // backfill, the round simply runs smaller rather than crossing anyone
  // over. Bumped women get priority again next round since they'll have
  // played fewer games — this is the direct cost of guaranteeing no
  // cross-gender matches: a group smaller than 4 women sits out that
  // round, and a roster with fewer than 4 women total never plays in
  // this mode at all.
  const initial = rankedPlayers.slice(0, activeCount);
  const initialWomen = initial.filter((p) => p.gender === "women");
  const excess = initialWomen.length % 4;
  if (excess === 0) return initial.map((p) => p.id);
  const keptWomen = initialWomen.slice(0, initialWomen.length - excess);
  const nonWomenInInitial = initial.filter((p) => p.gender !== "women");
  const selectedIds = new Set(initial.map((p) => p.id));
  const backfill = rankedPlayers.filter((p) => !selectedIds.has(p.id) && p.gender !== "women").slice(0, excess);
  return [...keptWomen, ...nonWomenInInitial, ...backfill].slice(0, activeCount).map((p) => p.id);
}

export function generateOpenPlayRound({ players, matchType, gamesPlayed, pastPartners, pastOpponents, genderById = {}, requireMixedForWomen = false, groupWomensDoubles = false, maxAttempts = 300, fixedTeams = [] }) {
  // Locked partners ("fixed pairs" inside an open play): each is kept together
  // as a ready-made team; everyone else still rotates around them.
  const fixed = fixedTeams.filter(([a, b]) => players.includes(a) && players.includes(b));
  const fixedKeys = new Set(fixed.map(([a, b]) => pairKey(a, b)));
  const sorted = [...players].sort((a, b) => (gamesPlayed[a] || 0) - (gamesPlayed[b] || 0));
  const isWoman = (p) => genderById[p] === "women";
  const isWomensTeam = (team) => team.length > 0 && team.every(isWoman);

  // Two mutually-exclusive preferences for a woman's partner: forced
  // mixed (never another woman, unless truly no man is left this round),
  // or the opposite — grouped women's doubles (prefer another woman,
  // falling back to a man only if no woman partner is available).
  function partnerPool(p, candidates) {
    if (requireMixedForWomen && isWoman(p)) {
      const nonWomen = candidates.filter((o) => !isWoman(o));
      if (nonWomen.length > 0) return nonWomen;
    }
    if (groupWomensDoubles && isWoman(p)) {
      const women = candidates.filter(isWoman);
      if (women.length > 0) return women;
    }
    return candidates;
  }

  if (matchType === "singles") {
    const used = new Set();
    const matches = [];
    for (const p of sorted) {
      if (used.has(p)) continue;
      let opp = sorted.find((o) => o !== p && !used.has(o) && !pastOpponents.has(pairKey(p, o)));
      if (!opp) opp = sorted.find((o) => o !== p && !used.has(o));
      if (opp) {
        used.add(p); used.add(opp);
        matches.push({ team1: [p], team2: [opp] });
      }
    }
    return { matches, sitOut: sorted.filter((p) => !used.has(p)) };
  }

  // Doubles: form partnerships first, then match partnerships against each other.
  //
  // A single greedy pass (take the first partner who hasn't been partnered
  // before) can paint itself into a corner: an early player grabs the one
  // partner a later player needed, forcing a repeat even though a different
  // overall pairing would have had none. So instead we run many randomized
  // attempts, score each one by how many repeat partnerships / opponents /
  // gender-rule violations it produced, and keep the best. The loop stops
  // early the moment an attempt scores perfectly.
  function shuffled(arr) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function attemptDoubles(order, shuffleTeams = false) {
    // When mixed doubles is required, women must be matched BEFORE men start
    // pairing off with each other — otherwise men can greedily exhaust each
    // other as partners first, leaving no man available for a woman even
    // though plenty existed overall. Grouped women's doubles needs the same
    // reordering so women aren't snapped up as someone else's mixed fallback.
    let partneringOrder = order;
    if (requireMixedForWomen || groupWomensDoubles) {
      partneringOrder = [...order.filter(isWoman), ...order.filter((p) => !isWoman(p))];
    }
    const usedForPartner = new Set(fixed.flat());
    const partnerships = fixed.map((t) => [...t]);
    for (const p of partneringOrder) {
      if (usedForPartner.has(p)) continue;
      const candidates = partneringOrder.filter((o) => o !== p && !usedForPartner.has(o));
      const pool = partnerPool(p, candidates);
      let partner = pool.find((o) => !pastPartners.has(pairKey(p, o)));
      if (!partner) partner = pool[0];
      if (partner) {
        usedForPartner.add(p); usedForPartner.add(partner);
        partnerships.push([p, partner]);
      }
    }
    const sitOutFromPartner = order.filter((p) => !usedForPartner.has(p));
    if (shuffleTeams && fixed.length > 0) {
      // Vary which teams meet, so locked teams don't always draw the same opponents.
      for (let i = partnerships.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [partnerships[i], partnerships[j]] = [partnerships[j], partnerships[i]];
      }
    }

    const usedForMatch = new Set();
    const matches = [];
    for (let i = 0; i < partnerships.length; i++) {
      const teamA = partnerships[i];
      const keyA = teamA.join(",");
      if (usedForMatch.has(keyA)) continue;
      let bestJ = -1;
      let bestIsWomensMatch = false;
      for (let j = i + 1; j < partnerships.length; j++) {
        const teamB = partnerships[j];
        const keyB = teamB.join(",");
        if (usedForMatch.has(keyB)) continue;
        const noRepeat = !pastOpponents.has(teamPairKey(teamA, teamB));
        // When grouping women's doubles, a women's team facing another
        // women's team is the priority — even over avoiding a repeat
        // opponent — since the whole point is keeping women's matches
        // separate from mixed/men's matches.
        const isWomensMatch = groupWomensDoubles && isWomensTeam(teamA) && isWomensTeam(teamB);
        if (bestJ === -1) { bestJ = j; bestIsWomensMatch = isWomensMatch; continue; }
        if (groupWomensDoubles && isWomensTeam(teamA)) {
          if (isWomensMatch && !bestIsWomensMatch) { bestJ = j; bestIsWomensMatch = true; continue; }
          if (isWomensMatch === bestIsWomensMatch && noRepeat) { bestJ = j; break; }
          continue;
        }
        if (noRepeat) { bestJ = j; break; }
      }
      if (bestJ !== -1) {
        usedForMatch.add(keyA);
        usedForMatch.add(partnerships[bestJ].join(","));
        matches.push({ team1: teamA, team2: partnerships[bestJ] });
      }
    }
    const matchedPlayers = new Set(matches.flatMap((m) => [...m.team1, ...m.team2]));
    const sitOut = [...sitOutFromPartner, ...partnerships.flat().filter((p) => !matchedPlayers.has(p))];

    // Score: lower is better. Repeat partners dominate (that's what players
    // notice most), then gender-rule violations, then repeat opponents.
    let repeatPartners = 0, repeatOpponents = 0, violations = 0;
    for (const m of matches) {
      for (const team of [m.team1, m.team2]) {
        const isLocked = team.length === 2 && fixedKeys.has(pairKey(team[0], team[1]));
        if (!isLocked && team.length === 2 && pastPartners.has(pairKey(team[0], team[1]))) repeatPartners++;
        if (!isLocked && requireMixedForWomen && team.length === 2 && team.every(isWoman)) violations++;
      }
      if (pastOpponents.has(teamPairKey(m.team1, m.team2))) repeatOpponents++;
      if (groupWomensDoubles && (isWomensTeam(m.team1) !== isWomensTeam(m.team2))) violations++;
    }
    const score = violations * 100000 + repeatPartners * 1000 + repeatOpponents;
    return { matches, sitOut, score, repeatPartners };
  }

  // First attempt keeps the original fairness-sorted order (so behavior is
  // identical to before whenever that order already works); the rest shuffle.
  let best = attemptDoubles(sorted);
  const MAX_ATTEMPTS = maxAttempts;
  for (let attempt = 1; attempt < MAX_ATTEMPTS && best.score > 0; attempt++) {
    const result = attemptDoubles(shuffled(sorted), true);
    if (result.matches.length < best.matches.length) continue; // never trade away matches for fewer repeats
    if (result.score < best.score || result.matches.length > best.matches.length) best = result;
  }

  return { matches: best.matches, sitOut: best.sitOut, score: best.score };
}

// Picks WHO plays and HOW they pair up, together. selectRoundPool alone
// takes the top-N by fewest games, which for small rounds (e.g. a single
// match) leaves the pairing step only a handful of ways to split whichever
// players happened to be picked — forcing repeat partners long before
// they're mathematically unavoidable. Here, players with fewer games than
// the cutoff still ALWAYS play (fairness is untouched); only players tied
// at the same games-played count are shuffled, so the best combination of
// tied players — the one giving the fewest repeats — wins.
// Locked partners must always take the court together. After the normal fair
// selection, pull in the partner of anyone chosen, then trim back to the slot
// count by benching the LOWEST-priority free players first (and only then a
// whole locked pair) — so people who've played the fewest games still play.
export function completeLockedPairs(pool, rankedPlayers, count, lockedPairs) {
  const partnerOf = new Map();
  for (const [a, b] of lockedPairs) { partnerOf.set(a, b); partnerOf.set(b, a); }
  if (partnerOf.size === 0) return pool;
  const rank = new Map(rankedPlayers.map((p, i) => [p.id, i]));
  const chosen = new Set(pool);
  for (const id of pool) {
    const q = partnerOf.get(id);
    if (q !== undefined && rank.has(q)) chosen.add(q);
  }
  let arr = [...chosen].sort((x, y) => rank.get(x) - rank.get(y));
  while (arr.length > count) {
    let idx = -1;
    for (let i = arr.length - 1; i >= 0; i--) if (!partnerOf.has(arr[i])) { idx = i; break; }
    if (idx >= 0) arr.splice(idx, 1);
    else {
      const last = arr[arr.length - 1];
      const q = partnerOf.get(last);
      arr = arr.filter((x) => x !== last && x !== q);
    }
  }
  return arr;
}

// Turns players' fixed_partner links into a clean list of [a, b] pairs:
// both must be active, in the given list, and point at each other.
export function lockedPairsFrom(players, partnerOfId) {
  const byId = new Map(players.filter((p) => p.active).map((p) => [p.id, p]));
  const seen = new Set();
  const out = [];
  for (const p of byId.values()) {
    const q = partnerOfId(p);
    if (!q || !byId.has(q) || seen.has(p.id) || seen.has(q)) continue;
    if (partnerOfId(byId.get(q)) !== p.id) continue;
    seen.add(p.id); seen.add(q);
    out.push([p.id, q]);
  }
  return out;
}

export function generateBestOpenPlayRound({
  rankedPlayers, activeCount, genderMode, matchType, gamesPlayed,
  pastPartners, pastOpponents, genderById = {},
  requireMixedForWomen = false, groupWomensDoubles = false, outerAttempts = 30, catchUp = true,
  lockedPairs = [],
}) {
  function tieShuffledOrder() {
    const groups = new Map();
    for (const p of rankedPlayers) {
      const g = gamesPlayed[p.id] || 0;
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(p);
    }
    return [...groups.keys()].sort((a, b) => a - b).flatMap((g) => {
      const arr = [...groups.get(g)];
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      return arr;
    });
  }

  // In mixed-doubles mode, an all-male pair is something to avoid when it's
  // avoidable — but only by choosing among players who are TIED on games
  // played (this helper only ever shuffles ties), so fairness is untouched:
  // it never puts someone with more games on court just to include a woman.
  // When fairness itself dictates an all-male pair (e.g. few women, or the
  // women are ahead on games), every candidate has it and nothing changes.
  const lockedKeys = new Set(lockedPairs.map(([a, b]) => pairKey(a, b)));
  function malePairPenalty(matches) {
    if (genderMode !== "mixed") return 0;
    let n = 0;
    for (const m of matches) {
      for (const team of [m.team1, m.team2]) {
        if (team.length === 2 && !lockedKeys.has(pairKey(team[0], team[1])) && !team.some((id) => genderById[id] === "women")) n++;
      }
    }
    return n * 5000;
  }

  function bestForCount(count) {
    let best = null;
    for (let attempt = 0; attempt < outerAttempts; attempt++) {
      const order = attempt === 0 ? rankedPlayers : tieShuffledOrder();
      let pool = selectRoundPool(order, count, genderMode, matchType);
      if (matchType === "doubles" && lockedPairs.length > 0) pool = completeLockedPairs(pool, order, count, lockedPairs);
      if (pool.length < (matchType === "doubles" ? 4 : 2)) continue;
      const result = generateOpenPlayRound({
        players: pool, matchType, gamesPlayed, pastPartners, pastOpponents,
        genderById, requireMixedForWomen, groupWomensDoubles, maxAttempts: 40,
        fixedTeams: matchType === "doubles" ? lockedPairs : [],
      });
      const score = (result.score ?? 0) + malePairPenalty(result.matches);
      if (
        !best ||
        result.matches.length > best.matches.length ||
        (result.matches.length === best.matches.length && score < best.score)
      ) {
        best = { ...result, score, pool };
      }
      if (best.score === 0 && best.matches.length > 0) break;
    }
    return best || { matches: [], sitOut: [], score: 0, pool: [] };
  }

  let count = activeCount;
  let result = bestForCount(count);

  // Catch-up: a player can only play once per time-slot, so when several
  // matches run at once and everyone fits (e.g. 8 players on 2 courts), a
  // latecomer gains exactly one game per slot — the same as everyone else —
  // and never closes the gap. If playing this many matches would put
  // someone who's AHEAD on court while another player is 2+ games behind,
  // run one fewer concurrent match instead (leaving a court idle), so the
  // players who are ahead rotate out and the stragglers catch up. Always
  // runs at least one match. Skipped for grouped women's doubles, where
  // some players can be deliberately held out for long stretches.
  if (catchUp && genderMode !== "grouped") {
    const perMatch = matchType === "doubles" ? 4 : 2;
    const minAll = Math.min(...rankedPlayers.map((p) => gamesPlayed[p.id] || 0));
    while (count > perMatch) {
      const ids = result.matches.flatMap((m) => [...m.team1, ...m.team2]);
      if (ids.length === 0) break;
      const maxPlaying = Math.max(...ids.map((id) => gamesPlayed[id] || 0));
      if (maxPlaying - minAll <= 1) break;
      count -= perMatch;
      result = bestForCount(count);
    }
  }
  return result;
}

// Rebuilds per-player games-played counts and the sets of past
// partnerships/opponent-team pairings from every match played so far,
// in the exact shape generateOpenPlayRound expects. Called fresh every
// time rounds are generated — the very first generation, after a
// latecomer joins mid-session, or "generate more rounds" once earlier
// ones are finished — so rotation always continues fairly from
// wherever the session actually is, with no separate state to track.
export function buildOpenPlayHistory(matches, teamsById) {
  const gamesPlayed = {};
  const pastPartners = new Set();
  const pastOpponents = new Set();

  function resolvePlayers(teamId) {
    const t = teamsById[teamId];
    if (!t || !t.player1_id) return [];
    return [t.player1_id, t.player2_id].filter(Boolean);
  }

  for (const m of matches) {
    if (!m.team1_id || !m.team2_id) continue;
    const p1s = resolvePlayers(m.team1_id);
    const p2s = resolvePlayers(m.team2_id);
    if (p1s.length === 2) pastPartners.add(pairKey(p1s[0], p1s[1]));
    if (p2s.length === 2) pastPartners.add(pairKey(p2s[0], p2s[1]));
    if (p1s.length && p2s.length) pastOpponents.add(teamPairKey(p1s, p2s));
    [...p1s, ...p2s].forEach((p) => { gamesPlayed[p] = (gamesPlayed[p] || 0) + 1; });
  }

  return { gamesPlayed, pastPartners, pastOpponents };
}

// Aggregates match results by individual PLAYER rather than by team —
// needed for open-play mode, where the same person gets a brand new
// "team" row every round (paired with someone different each time).
// Standings for open-play mode, aggregated by individual player rather
// than by team (since the same person gets a new team every round).
// Ties on wins are broken the same way as the team-based standings:
//  - exactly 2 players tied -> head-to-head using only the matches
//    where they happened to be on OPPOSING teams (matches where they
//    were partners together produce no result between them, so those
//    don't count)
//  - 3+ players tied -> point differential scoped to matches where at
//    least one other tied player was on the opposing side
// Each row's `tiebreakNote` explains what broke the tie, for display.
export function computePlayerStandings(players, teams, matches) {
  const teamsById = Object.fromEntries(teams.map((t) => [t.id, t]));

  function resolvePlayers(teamId) {
    const t = teamsById[teamId];
    if (!t) return [];
    return [t.player1_id, t.player2_id].filter(Boolean);
  }

  const completed = matches.filter((m) => m.status === "completed" && m.team1_id && m.team2_id);

  const stats = Object.fromEntries(
    players.map((p) => [p.id, { player: p, played: 0, wins: 0, losses: 0, ties: 0, pointsFor: 0, pointsAgainst: 0 }])
  );

  function creditTeam(teamId, won, lost, tied, pf, pa) {
    const team = teamsById[teamId];
    if (!team) return;
    for (const pid of [team.player1_id, team.player2_id]) {
      const s = stats[pid];
      if (!s) continue;
      s.played += 1;
      if (won) s.wins += 1;
      if (lost) s.losses += 1;
      if (tied) s.ties += 1;
      if (pf != null && pa != null) { s.pointsFor += pf; s.pointsAgainst += pa; }
    }
  }

  for (const m of completed) {
    const t1Won = m.winner_team_id === m.team1_id;
    const t2Won = m.winner_team_id === m.team2_id;
    creditTeam(m.team1_id, t1Won, t2Won, m.is_tie, m.team1_score, m.team2_score);
    creditTeam(m.team2_id, t2Won, t1Won, m.is_tie, m.team2_score, m.team1_score);
  }

  const rows = Object.values(stats).map((s) => ({
    ...s,
    winPct: s.played > 0 ? (s.wins + 0.5 * s.ties) / s.played : 0,
    pointDiff: s.pointsFor - s.pointsAgainst,
    tiebreakNote: "",
  }));

  function opposingMatches(idA, idB) {
    return completed.filter((m) => {
      const p1s = resolvePlayers(m.team1_id);
      const p2s = resolvePlayers(m.team2_id);
      return (p1s.includes(idA) && p2s.includes(idB)) || (p1s.includes(idB) && p2s.includes(idA));
    });
  }

  const byWins = {};
  for (const r of rows) (byWins[r.wins] ||= []).push(r);

  const orderedGroups = [];
  for (const winsKey of Object.keys(byWins).map(Number).sort((a, b) => b - a)) {
    const group = byWins[winsKey];

    if (group.length === 1) {
      orderedGroups.push(group);
      continue;
    }

    if (group.length === 2) {
      const [a, b] = group;
      const opp = opposingMatches(a.player.id, b.player.id);
      let aWins = 0, bWins = 0;
      for (const m of opp) {
        if (m.is_tie) continue;
        const p1s = resolvePlayers(m.team1_id);
        const aOnTeam1 = p1s.includes(a.player.id);
        const team1Won = m.winner_team_id === m.team1_id;
        if (aOnTeam1 === team1Won) aWins += 1;
        else bWins += 1;
      }
      if (aWins !== bWins) {
        const winner = aWins > bWins ? a : b;
        const loser = winner === a ? b : a;
        const winCount = Math.max(aWins, bWins);
        const loseCount = Math.min(aWins, bWins);
        winner.tiebreakNote = `${winCount}-${loseCount} vs ${loser.player.name}`;
        loser.tiebreakNote = `${loseCount}-${winCount} vs ${winner.player.name}`;
        orderedGroups.push([winner, loser]);
      } else {
        if (opp.length > 0) {
          a.tiebreakNote = "Tied H2H";
          b.tiebreakNote = "Tied H2H";
        }
        orderedGroups.push([...group].sort((x, y) => y.pointDiff - x.pointDiff));
      }
      continue;
    }

    // 3+ tied: point differential scoped to matches against another tied player.
    const groupIds = new Set(group.map((g) => g.player.id));
    const miniDiff = Object.fromEntries(group.map((g) => [g.player.id, 0]));
    let hadGroupMatchup = false;
    for (const m of completed) {
      if (m.team1_score == null || m.team2_score == null) continue;
      const p1s = resolvePlayers(m.team1_id);
      const p2s = resolvePlayers(m.team2_id);
      const team1HasTied = p1s.some((pid) => groupIds.has(pid));
      const team2HasTied = p2s.some((pid) => groupIds.has(pid));
      if (!team1HasTied || !team2HasTied) continue; // not a matchup between two tied-group members
      hadGroupMatchup = true;
      const diff = m.team1_score - m.team2_score;
      p1s.forEach((pid) => { if (groupIds.has(pid)) miniDiff[pid] += diff; });
      p2s.forEach((pid) => { if (groupIds.has(pid)) miniDiff[pid] -= diff; });
    }
    for (const g of group) {
      const d = miniDiff[g.player.id];
      g.tiebreakNote = hadGroupMatchup ? `Group ${d > 0 ? "+" : ""}${d}` : `Overall ${g.pointDiff > 0 ? "+" : ""}${g.pointDiff}`;
    }
    orderedGroups.push(
      [...group].sort((x, y) => miniDiff[y.player.id] - miniDiff[x.player.id] || y.pointDiff - x.pointDiff)
    );
  }

  return orderedGroups.flat();
}

// Standings for round robin: wins/losses/ties, win %, and point
// differential. Ties on wins are broken properly, not by overall
// point differential alone:
//  - exactly 2 teams tied -> head-to-head result between just those two
//  - 3+ teams tied -> a "mini-league" using only the matches those tied
//    teams played against EACH OTHER (wins, then point differential
//    scoped to that subgroup) — a team's results against everyone
//    else in the tournament never factor into this tiebreak.
// Each row's `tiebreakNote` explains what broke the tie, for display.
export function computeStandings(teams, matches) {
  const stats = Object.fromEntries(
    teams.map((t) => [t.id, { team: t, played: 0, wins: 0, losses: 0, ties: 0, pointsFor: 0, pointsAgainst: 0 }])
  );

  const completed = matches.filter((m) => m.status === "completed" && m.team1_id && m.team2_id);

  for (const m of completed) {
    const s1 = stats[m.team1_id];
    const s2 = stats[m.team2_id];
    if (!s1 || !s2) continue;

    s1.played += 1;
    s2.played += 1;

    if (m.is_tie) {
      s1.ties += 1;
      s2.ties += 1;
    } else if (m.winner_team_id === m.team1_id) {
      s1.wins += 1;
      s2.losses += 1;
    } else if (m.winner_team_id === m.team2_id) {
      s2.wins += 1;
      s1.losses += 1;
    }

    if (m.team1_score != null && m.team2_score != null) {
      s1.pointsFor += m.team1_score;
      s1.pointsAgainst += m.team2_score;
      s2.pointsFor += m.team2_score;
      s2.pointsAgainst += m.team1_score;
    }
  }

  const rows = Object.values(stats).map((s) => ({
    ...s,
    winPct: s.played > 0 ? (s.wins + 0.5 * s.ties) / s.played : 0,
    pointDiff: s.pointsFor - s.pointsAgainst,
    tiebreakNote: "",
  }));

  function matchBetween(idA, idB) {
    return completed.find(
      (m) => (m.team1_id === idA && m.team2_id === idB) || (m.team1_id === idB && m.team2_id === idA)
    );
  }

  const byWins = {};
  for (const r of rows) {
    (byWins[r.wins] ||= []).push(r);
  }

  const orderedGroups = [];
  for (const winsKey of Object.keys(byWins).map(Number).sort((a, b) => b - a)) {
    const group = byWins[winsKey];

    if (group.length === 1) {
      orderedGroups.push(group);
      continue;
    }

    if (group.length === 2) {
      const [a, b] = group;
      const h2h = matchBetween(a.team.id, b.team.id);
      if (h2h && !h2h.is_tie && h2h.winner_team_id) {
        const winner = h2h.winner_team_id === a.team.id ? a : b;
        const loser = winner === a ? b : a;
        winner.tiebreakNote = `Beat ${loser.team.name}`;
        loser.tiebreakNote = `Lost to ${winner.team.name}`;
        orderedGroups.push([winner, loser]);
      } else {
        if (h2h && h2h.is_tie) {
          a.tiebreakNote = "Tied H2H";
          b.tiebreakNote = "Tied H2H";
        }
        orderedGroups.push([...group].sort((x, y) => y.pointDiff - x.pointDiff));
      }
      continue;
    }

    // 3+ tied on wins: mini-league using only matches among this group.
    const groupIds = new Set(group.map((g) => g.team.id));
    const mini = Object.fromEntries(group.map((g) => [g.team.id, { wins: 0, pointDiff: 0 }]));
    for (const m of completed) {
      if (!groupIds.has(m.team1_id) || !groupIds.has(m.team2_id)) continue;
      if (m.winner_team_id && mini[m.winner_team_id]) mini[m.winner_team_id].wins += 1;
      if (m.team1_score != null && m.team2_score != null) {
        mini[m.team1_id].pointDiff += m.team1_score - m.team2_score;
        mini[m.team2_id].pointDiff += m.team2_score - m.team1_score;
      }
    }
    for (const g of group) {
      const d = mini[g.team.id].pointDiff;
      g.tiebreakNote = `Group ${d > 0 ? "+" : ""}${d}`;
    }
    orderedGroups.push(
      [...group].sort((x, y) => {
        const mx = mini[x.team.id];
        const my = mini[y.team.id];
        return my.wins - mx.wins || my.pointDiff - mx.pointDiff || y.pointDiff - x.pointDiff;
      })
    );
  }

  return orderedGroups.flat();
}

// ============================================================
// Court planning
// ============================================================

// Orders one time-slot's matches so pools take turns: every pool's first
// match, then every pool's second match, and so on. Without this, handing
// out courts in plain list order gives them all to pool 1 and leaves the
// later pools with none.
export function interleaveByPool(matches, getPool, getIndex) {
  const byPool = new Map();
  for (const m of matches) {
    const p = getPool(m);
    if (!byPool.has(p)) byPool.set(p, []);
    byPool.get(p).push(m);
  }
  const pools = [...byPool.keys()].sort((a, b) => a - b);
  pools.forEach((p) => byPool.get(p).sort((a, b) => getIndex(a) - getIndex(b)));
  const longest = Math.max(0, ...pools.map((p) => byPool.get(p).length));
  const out = [];
  for (let i = 0; i < longest; i++) {
    for (const p of pools) {
      const m = byPool.get(p)[i];
      if (m) out.push(m);
    }
  }
  return out;
}

// Plans a court for EVERY match in one time-slot (a round). If there are
// more matches than courts, courts are reused — those matches simply play
// one after another on that court. Each match gets the least-used court
// that its gender / level / singles-doubles restrictions allow, so load
// stays even. `alreadyAssigned` holds courts of matches in this slot that
// already have one (e.g. set by hand), counted as used. Returns a
// Map(matchId -> courtId); matches no court can host are left out.
export function planCourtAssignments({ matches, courts, isCompatible, getPool, getIndex, alreadyAssigned = [] }) {
  const load = new Map(courts.map((c) => [c.id, 0]));
  for (const courtId of alreadyAssigned) {
    if (load.has(courtId)) load.set(courtId, load.get(courtId) + 1);
  }
  const plan = new Map();
  for (const m of interleaveByPool(matches, getPool, getIndex)) {
    const options = courts.filter((c) => isCompatible(c, m));
    if (options.length === 0) continue;
    let best = options[0];
    for (const c of options) if (load.get(c.id) < load.get(best.id)) best = c;
    load.set(best.id, load.get(best.id) + 1);
    plan.set(m.id, best.id);
  }
  return plan;
}
