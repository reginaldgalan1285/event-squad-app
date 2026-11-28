// ============================================================
// Club vs club competition — pure algorithms (no database, no UI).
// This file is shared verbatim with the offline app, so it works on
// NORMALIZED shapes; each app converts its own records into them:
//
//   club   { id, name, mode: 'fixed' | 'rotating',
//            pairs:   [{ teamId, players: [pid, pid?] }]   // fixed clubs
//            players: [pid, ...] }                          // rotating clubs (active only)
//   team   { id, clubId, players: [pid, pid?] }
//   match  { team1Id, team2Id, status, winnerTeamId, isTie,
//            score1, score2, meetingKey }
//
// Every match is one club's side against a DIFFERENT club's side.
// ============================================================

export const clubPairKey = (a, b) => (String(a) < String(b) ? `${a}|${b}` : `${b}|${a}`);

const inc = (map, key, by = 1) => map.set(key, (map.get(key) || 0) + by);
const get = (map, key) => map.get(key) || 0;

// Counts everything that already happened so new matches keep rotating
// fairly: games per player, repeat partners, how often a player/pair has
// faced each club, and how many matches each pair of clubs has played.
export function buildClubHistory(matches, teamsById) {
  const hist = {
    games: {},
    partners: new Map(),
    playerVsClub: new Map(),
    pairVsClub: new Map(),
    clubPair: new Map(),
    clubMatches: new Map(),
  };
  for (const m of matches) {
    if (!m.team1Id || !m.team2Id) continue;
    const t1 = teamsById[m.team1Id];
    const t2 = teamsById[m.team2Id];
    if (!t1 || !t2 || !t1.clubId || !t2.clubId) continue;
    recordClubMatch(hist, t1, t2);
  }
  return hist;
}

// Folds one match (two teams {id, clubId, players}) into the history.
export function recordClubMatch(hist, t1, t2) {
  for (const [a, b] of [[t1, t2], [t2, t1]]) {
    if (a.players.length === 2) inc(hist.partners, clubPairKey(a.players[0], a.players[1]));
    for (const p of a.players) {
      hist.games[p] = (hist.games[p] || 0) + 1;
      inc(hist.playerVsClub, `${p}|${b.clubId}`);
    }
    if (a.id) inc(hist.pairVsClub, `${a.id}|${b.clubId}`);
    inc(hist.clubMatches, a.clubId);
  }
  inc(hist.clubPair, clubPairKey(t1.clubId, t2.clubId));
}

// How many players a side needs.
const sideSize = (matchType) => (matchType === "doubles" ? 2 : 1);

// Can this club field a side at all?
export function clubCanField(club, matchType) {
  const k = sideSize(matchType);
  if (club.mode === "fixed") return club.pairs.some((p) => p.players.length >= k);
  return club.players.length >= k;
}

// Chooses who represents `club` against `oppClubId`.
//  - fixed pairs: the pair with the fewest games so far (ties: the one that
//    has faced that club least).
//  - rotating: the players with the fewest games play (nobody gets a 2nd
//    game while someone sits on fewer), and among those the partnering
//    avoids repeats, then prefers opponents they've faced least.
// Returns { teamId: id | null, players: [pid, ...] }.
export function pickClubSide({ club, matchType, hist, oppClubId, rng = Math.random, busy = null }) {
  const k = sideSize(matchType);
  if (club.mode === "fixed") {
    let best = null;
    let bestCost = Infinity;
    for (const pair of club.pairs) {
      if (pair.players.length < k) continue;
      if (busy && pair.players.some((p) => busy.has(p))) continue;
      const games = hist.games[pair.players[0]] || 0;
      const cost = games * 1000 + get(hist.pairVsClub, `${pair.teamId}|${oppClubId}`) * 10 + rng();
      if (cost < bestCost) { bestCost = cost; best = pair; }
    }
    return best ? { teamId: best.teamId, players: best.players.slice(0, k) } : null;
  }

  const games = (p) => hist.games[p] || 0;
  const vs = (p) => get(hist.playerVsClub, `${p}|${oppClubId}`);
  const sorted = club.players.filter((p) => !busy || !busy.has(p)).sort((a, b) => games(a) - games(b));
  if (sorted.length < k) return null;

  if (k === 1) {
    let best = null;
    let bestCost = Infinity;
    const minG = games(sorted[0]);
    for (const p of sorted) {
      if (games(p) !== minG) break;
      const cost = vs(p) * 10 + rng();
      if (cost < bestCost) { bestCost = cost; best = p; }
    }
    return { teamId: null, players: [best] };
  }

  const minG = games(sorted[0]);
  const atMin = sorted.filter((p) => games(p) === minG);
  let candidatePairs = [];
  if (atMin.length >= 2) {
    for (let i = 0; i < atMin.length; i++) for (let j = i + 1; j < atMin.length; j++) candidatePairs.push([atMin[i], atMin[j]]);
  } else {
    const must = atMin[0];
    const nextG = games(sorted[1]);
    const pool = sorted.slice(1).filter((p) => games(p) === nextG);
    candidatePairs = pool.map((p) => [must, p]);
  }
  // Look ahead: after this pair plays, the others still at the same game count
  // must be pairable without repeats too — otherwise the LAST pair of a round
  // is forced into a repeat. Exact search for groups up to 14 players.
  const group = atMin.length >= 2 ? atMin : [];
  const lookahead = group.length >= 3 && group.length <= 14 ? makeRestCost(group, hist) : null;
  let best = candidatePairs[0];
  let bestCost = Infinity;
  for (const [a, b] of candidatePairs) {
    const cost =
      get(hist.partners, clubPairKey(a, b)) * 1000 +
      (lookahead ? lookahead(a, b) * 1000 : 0) +
      (vs(a) + vs(b)) * 5 + rng();
    if (cost < bestCost) { bestCost = cost; best = [a, b]; }
  }
  return { teamId: null, players: best };
}

// Returns rest(a, b): the fewest repeat-partner pairings needed to pair up
// everyone else in `group` (one person may be left over if the rest is odd).
function makeRestCost(group, hist) {
  const n = group.length;
  const pc = group.map((x) => group.map((y) => (x === y ? 0 : get(hist.partners, clubPairKey(x, y)))));
  const memo = new Map();
  const popcount = (m) => { let c = 0; while (m) { c += m & 1; m >>= 1; } return c; };
  function f(mask) {
    if (mask === 0) return 0;
    if (memo.has(mask)) return memo.get(mask);
    let i = 0;
    while (!((mask >> i) & 1)) i++;
    const without = mask & ~(1 << i);
    let best = popcount(mask) % 2 === 1 ? f(without) : Infinity; // leave i out (odd only)
    for (let j = i + 1; j < n; j++) {
      if ((without >> j) & 1) best = Math.min(best, pc[i][j] + f(without & ~(1 << j)));
    }
    memo.set(mask, best);
    return best;
  }
  const full = (1 << n) - 1;
  return (a, b) => f(full & ~(1 << group.indexOf(a)) & ~(1 << group.indexOf(b)));
}

// Round-robin of the clubs themselves (circle method). Returns an array of
// club-rounds, each an array of [clubIdA, clubIdB]; with an odd number of
// clubs one club sits out each round.
export function planClubRounds(clubIds) {
  const ids = [...clubIds];
  if (ids.length < 2) return [];
  if (ids.length % 2 === 1) ids.push(null);
  const n = ids.length;
  const rounds = [];
  let arr = [...ids];
  for (let r = 0; r < n - 1; r++) {
    const round = [];
    for (let i = 0; i < n / 2; i++) {
      const a = arr[i];
      const b = arr[n - 1 - i];
      if (a != null && b != null) round.push([a, b]);
    }
    rounds.push(round);
    arr = [arr[0], arr[n - 1], ...arr.slice(1, n - 1)];
  }
  return rounds;
}

function makeTeamInfo(side, clubId, tmpId) {
  return { id: side.teamId || tmpId, clubId, players: side.players };
}

// FIXED CLUB SCHEDULE: every club plays every other club, `matchesPerMeeting`
// matches per meeting, repeated `cycles` times. Within a club-round, the j-th
// match of every meeting shares one time-slot (clubs sit in only one meeting
// per club-round, so no one is double-booked).
// Returns { matches: [{ slot, index, clubAId, clubBId, sideA, sideB, meetingKey }], error? }.
export function generateClubSchedule({ clubs, matchType, matchesPerMeeting, cycles = 1, maxConcurrent = Infinity, hist, firstSlot = 1, firstMeetingNo = 1, rng = Math.random }) {
  const byId = Object.fromEntries(clubs.map((c) => [c.id, c]));
  const unready = clubs.find((c) => !clubCanField(c, matchType));
  if (clubs.length < 2) return { matches: [], error: "Add at least two clubs first." };
  if (unready) return { matches: [], error: `${unready.name} doesn't have enough ${unready.mode === "fixed" ? "pairs" : "players"} to field a match.` };

  const baseRounds = planClubRounds(clubs.map((c) => c.id));
  const out = [];
  let slot = firstSlot;
  let meetingNo = firstMeetingNo;
  const K = Math.max(1, Math.floor(matchesPerMeeting) || 1);
  // With no courts configured, keep slots to one match per pair of clubs.
  const cap = Number.isFinite(maxConcurrent) ? Math.max(1, maxConcurrent) : Math.max(1, Math.floor(clubs.length / 2));
  for (let cycle = 0; cycle < Math.max(1, cycles); cycle++) {
    for (const round of baseRounds) {
      const meetings = round.map(([a, b]) => ({ a, b, key: `S${meetingNo++}:${clubPairKey(a, b)}` }));
      // j-major order: every meeting's 1st match, then every 2nd, ... Matches
      // share a time-slot while the players are all different and courts allow.
      const tasks = [];
      for (let j = 0; j < K; j++) meetings.forEach((mt) => tasks.push(mt));
      let used = new Set();
      let inSlot = 0;
      const tryPick = (A, B) => {
        const sideA = pickClubSide({ club: A, matchType, hist, oppClubId: B.id, rng, busy: used });
        const sideB = pickClubSide({ club: B, matchType, hist, oppClubId: A.id, rng, busy: used });
        return sideA && sideB ? { sideA, sideB } : null;
      };
      for (const mt of tasks) {
        const A = byId[mt.a];
        const B = byId[mt.b];
        let sides = inSlot < cap ? tryPick(A, B) : null;
        if (!sides) {
          slot += 1; used = new Set(); inSlot = 0;
          sides = tryPick(A, B);
        }
        recordClubMatch(hist, makeTeamInfo(sides.sideA, A.id, `tmpA${slot}-${inSlot}`), makeTeamInfo(sides.sideB, B.id, `tmpB${slot}-${inSlot}`));
        out.push({ slot, index: inSlot, clubAId: A.id, clubBId: B.id, sideA: sides.sideA, sideB: sides.sideB, meetingKey: mt.key });
        sides.sideA.players.concat(sides.sideB.players).forEach((pl) => used.add(pl));
        inSlot += 1;
      }
      slot += 1; // next club-round starts a fresh time-slot
    }
  }
  return { matches: out };
}

// ON-DEMAND: creates exactly `count` matches, always choosing the pair of
// clubs that has met least so far (so every club faces every other club about
// equally). A slot holds at
// most `maxConcurrent` (court count). A club may play several matches in one
// slot as long as every player is different. All matches between the same two clubs
// belong to one ongoing "series" (meeting key D:<pair>).
export function generateClubOnDemand({ clubs, matchType, count, maxConcurrent = Infinity, hist, firstSlot = 1, rng = Math.random }) {
  if (clubs.length < 2) return { matches: [], error: "Add at least two clubs first." };
  const unready = clubs.find((c) => !clubCanField(c, matchType));
  if (unready) return { matches: [], error: `${unready.name} doesn't have enough ${unready.mode === "fixed" ? "pairs" : "players"} to field a match.` };

  const out = [];
  let remaining = Math.max(0, Math.floor(count) || 0);
  let slot = firstSlot;
  // With no courts configured, keep slots to one match per pair of clubs.
  const cap = Number.isFinite(maxConcurrent) ? Math.max(1, maxConcurrent) : Math.max(1, Math.floor(clubs.length / 2));
  const allPairs = [];
  for (let i = 0; i < clubs.length; i++) for (let j = i + 1; j < clubs.length; j++) allPairs.push([clubs[i], clubs[j]]);

  while (remaining > 0) {
    const used = new Set(); // players already playing in this time-slot
    let inSlot = 0;
    while (inSlot < cap && remaining > 0) {
      // Least-met pair of clubs first; fall back to the next if a club has no
      // free players left this slot.
      const ranked = allPairs
        .map(([A, B]) => ({
          A, B,
          cost: get(hist.clubPair, clubPairKey(A.id, B.id)) * 1000 + (get(hist.clubMatches, A.id) + get(hist.clubMatches, B.id)) * 10 + rng(),
        }))
        .sort((x, y) => x.cost - y.cost);
      let made = null;
      for (const { A, B } of ranked) {
        const sideA = pickClubSide({ club: A, matchType, hist, oppClubId: B.id, rng, busy: used });
        const sideB = pickClubSide({ club: B, matchType, hist, oppClubId: A.id, rng, busy: used });
        if (sideA && sideB) { made = { A, B, sideA, sideB }; break; }
      }
      if (!made) break;
      const { A, B, sideA, sideB } = made;
      recordClubMatch(hist, makeTeamInfo(sideA, A.id, `tmpA${slot}-${inSlot}`), makeTeamInfo(sideB, B.id, `tmpB${slot}-${inSlot}`));
      out.push({ slot, index: inSlot, clubAId: A.id, clubBId: B.id, sideA, sideB, meetingKey: `D:${clubPairKey(A.id, B.id)}` });
      sideA.players.concat(sideB.players).forEach((pl) => used.add(pl));
      inSlot += 1;
      remaining -= 1;
    }
    if (inSlot === 0) break; // nobody can field a match — never loop forever
    slot += 1;
  }
  return { matches: out };
}

// Next free scheduled-meeting number given existing meeting keys ("S12:a|b").
export function nextMeetingNo(meetingKeys) {
  let max = 0;
  for (const k of meetingKeys) {
    const m = /^S(\d+):/.exec(k || "");
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

// Club standings. Two ways to win, both reported:
//  - match wins (club with the most match wins; point differential next)
//  - meetings won (a meeting is decided by whichever club wins more of its
//    matches; if level, by point differential in that meeting; else drawn).
// A meeting only counts once ALL of its matches are completed.
// rankBy: 'matches' | 'meetings' decides row order.
export function computeClubStandings(clubs, teamsById, matches, rankBy = "matches") {
  const stats = Object.fromEntries(
    clubs.map((c) => [c.id, {
      club: c, played: 0, wins: 0, losses: 0, ties: 0, pointsFor: 0, pointsAgainst: 0,
      meetingsWon: 0, meetingsLost: 0, meetingsDrawn: 0, meetingsPending: 0,
    }])
  );
  const meetingsByKey = new Map();

  for (const m of matches) {
    if (!m.team1Id || !m.team2Id) continue;
    const t1 = teamsById[m.team1Id];
    const t2 = teamsById[m.team2Id];
    if (!t1 || !t2 || !t1.clubId || !t2.clubId || t1.clubId === t2.clubId) continue;
    if (m.status === "bye") continue;
    const key = m.meetingKey || `D:${clubPairKey(t1.clubId, t2.clubId)}`;
    if (!meetingsByKey.has(key)) meetingsByKey.set(key, { key, clubIds: [t1.clubId, t2.clubId], matches: [] });
    const meeting = meetingsByKey.get(key);
    const done = m.status === "completed";
    meeting.matches.push({ m, t1, t2, done });
    if (!done) continue;

    const s1 = stats[t1.clubId];
    const s2 = stats[t2.clubId];
    if (!s1 || !s2) continue;
    s1.played += 1; s2.played += 1;
    if (m.isTie) { s1.ties += 1; s2.ties += 1; }
    else if (m.winnerTeamId === m.team1Id) { s1.wins += 1; s2.losses += 1; }
    else if (m.winnerTeamId === m.team2Id) { s2.wins += 1; s1.losses += 1; }
    if (m.score1 != null && m.score2 != null) {
      s1.pointsFor += m.score1; s1.pointsAgainst += m.score2;
      s2.pointsFor += m.score2; s2.pointsAgainst += m.score1;
    }
  }

  const meetings = [];
  for (const meeting of meetingsByKey.values()) {
    const [ca, cb] = meeting.clubIds;
    const wins = { [ca]: 0, [cb]: 0 };
    const pd = { [ca]: 0, [cb]: 0 };
    let completed = 0;
    for (const { m, t1, t2, done } of meeting.matches) {
      if (!done) continue;
      completed += 1;
      if (!m.isTie && m.winnerTeamId === m.team1Id) wins[t1.clubId] += 1;
      else if (!m.isTie && m.winnerTeamId === m.team2Id) wins[t2.clubId] += 1;
      if (m.score1 != null && m.score2 != null) {
        pd[t1.clubId] += m.score1 - m.score2;
        pd[t2.clubId] += m.score2 - m.score1;
      }
    }
    const total = meeting.matches.length;
    const decided = completed === total && total > 0;
    let winnerClubId = null;
    let drawn = false;
    if (decided) {
      if (wins[ca] !== wins[cb]) winnerClubId = wins[ca] > wins[cb] ? ca : cb;
      else if (pd[ca] !== pd[cb]) winnerClubId = pd[ca] > pd[cb] ? ca : cb;
      else drawn = true;
      if (winnerClubId) {
        const loser = winnerClubId === ca ? cb : ca;
        if (stats[winnerClubId]) stats[winnerClubId].meetingsWon += 1;
        if (stats[loser]) stats[loser].meetingsLost += 1;
      } else if (stats[ca] && stats[cb]) {
        stats[ca].meetingsDrawn += 1; stats[cb].meetingsDrawn += 1;
      }
    } else {
      if (stats[ca]) stats[ca].meetingsPending += 1;
      if (stats[cb]) stats[cb].meetingsPending += 1;
    }
    meetings.push({
      key: meeting.key, clubIds: [ca, cb], winsByClub: wins, pointDiffByClub: pd,
      total, completed, decided, winnerClubId, drawn,
    });
  }

  const rows = Object.values(stats).map((s) => ({ ...s, pointDiff: s.pointsFor - s.pointsAgainst }));
  const nameCmp = (x, y) => String(x.club.name).localeCompare(String(y.club.name));
  rows.sort(
    rankBy === "meetings"
      ? (x, y) => y.meetingsWon - x.meetingsWon || x.meetingsLost - y.meetingsLost || y.wins - x.wins || y.pointDiff - x.pointDiff || nameCmp(x, y)
      : (x, y) => y.wins - x.wins || y.pointDiff - x.pointDiff || y.meetingsWon - x.meetingsWon || nameCmp(x, y)
  );
  return { rows, meetings };
}
