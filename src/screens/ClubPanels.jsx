import { useState } from "react";
import { Plus, X, Trophy } from "lucide-react";
import { supabase } from "../supabaseClient";
import { computePlayerStandings } from "../lib/tournament";
import {
  buildClubHistory, generateClubSchedule, generateClubOnDemand, nextMeetingNo, computeClubStandings,
} from "../lib/clubs";

// ---- adapters: database rows -> the normalized shapes lib/clubs.js uses ----
export function buildClubModels(clubs, teams, players) {
  const activeById = Object.fromEntries(players.filter((p) => p.active).map((p) => [p.id, p]));
  return clubs.map((c) => {
    const mode = c.partner_mode === "fixed" ? "fixed" : "rotating";
    const pairs = mode === "fixed"
      ? teams
          .filter((t) => t.club_id === c.id && t.player1_id && activeById[t.player1_id] && (!t.player2_id || activeById[t.player2_id]))
          .map((t) => ({ teamId: t.id, players: [t.player1_id, t.player2_id].filter(Boolean) }))
      : [];
    const roster = mode === "rotating" ? players.filter((p) => p.active && p.club_id === c.id).map((p) => p.id) : [];
    return { id: c.id, name: c.name, mode, pairs, players: roster };
  });
}

export function normTeams(teams) {
  return Object.fromEntries(teams.map((t) => [t.id, { id: t.id, clubId: t.club_id, players: [t.player1_id, t.player2_id].filter(Boolean) }]));
}

export function normMatches(matches) {
  return matches.map((m) => ({
    team1Id: m.team1_id, team2Id: m.team2_id, status: m.status, winnerTeamId: m.winner_team_id,
    isTie: m.is_tie, score1: m.team1_score, score2: m.team2_score, meetingKey: m.meeting_key,
  }));
}

// ============================================================
// Clubs tab: create clubs, add pairs (fixed) or players (rotating)
// ============================================================
export function ClubsPanel({ tournament, clubs, teams, players, matches, isHost, loadAll }) {
  const [clubName, setClubName] = useState("");
  const [clubMode, setClubMode] = useState("rotating");
  const [drafts, setDrafts] = useState({}); // per-club { a, b }
  const [error, setError] = useState("");
  const doubles = tournament.match_type === "doubles";

  const setDraft = (id, patch) => setDrafts((d) => ({ ...d, [id]: { ...d[id], ...patch } }));
  const matchTeamIds = new Set(matches.flatMap((m) => [m.team1_id, m.team2_id].filter(Boolean)));

  async function addClub(e) {
    e.preventDefault();
    if (!clubName.trim()) return;
    setError("");
    const { error: err } = await supabase.from("tournament_clubs").insert({
      tournament_id: tournament.id, name: clubName.trim(), partner_mode: clubMode,
    });
    if (err) { setError(err.message); return; }
    setClubName("");
    await loadAll();
  }

  async function removeClub(club) {
    const hasMatches = teams.some((t) => t.club_id === club.id && matchTeamIds.has(t.id));
    const msg = hasMatches
      ? `Delete ${club.name}? Its players AND every match it played will be permanently removed.`
      : `Delete ${club.name} and its roster?`;
    if (!window.confirm(msg)) return;
    await supabase.from("tournament_clubs").delete().eq("id", club.id);
    await loadAll();
  }

  async function addRotatingPlayer(club) {
    const name = (drafts[club.id]?.a || "").trim();
    if (!name) return;
    // A late joiner starts on 0 games, so the rotation naturally gives them the
    // club's next matches until they've caught up with their clubmates.
    await supabase.from("tournament_players").insert({
      tournament_id: tournament.id, name, club_id: club.id, pool_number: 1,
    });
    setDraft(club.id, { a: "" });
    await loadAll();
  }

  async function addPair(club) {
    const a = (drafts[club.id]?.a || "").trim();
    const b = (drafts[club.id]?.b || "").trim();
    if (!a || (doubles && !b)) return;
    const rows = [{ tournament_id: tournament.id, name: a, club_id: club.id, pool_number: 1 }];
    if (doubles) rows.push({ tournament_id: tournament.id, name: b, club_id: club.id, pool_number: 1 });
    const { data: ps, error: err } = await supabase.from("tournament_players").insert(rows).select();
    if (err || !ps) { setError(err?.message || "Could not add pair"); return; }
    const { error: terr } = await supabase.from("tournament_teams").insert({
      tournament_id: tournament.id,
      name: doubles ? `${a} / ${b}` : a,
      player1_name: a,
      player2_name: doubles ? b : null,
      player1_id: ps[0].id,
      player2_id: doubles ? ps[1].id : null,
      club_id: club.id,
      pool_number: 1,
    });
    if (terr) setError(terr.message);
    setDraft(club.id, { a: "", b: "" });
    await loadAll();
  }

  async function removeRotatingPlayer(id) {
    await supabase.from("tournament_players").update({ active: false }).eq("id", id);
    await loadAll();
  }

  async function removePair(team) {
    const played = matchTeamIds.has(team.id);
    if (played) {
      // Keep the match history: just retire the pair so it's no longer scheduled.
      await supabase.from("tournament_players").update({ active: false }).in("id", [team.player1_id, team.player2_id].filter(Boolean));
    } else {
      await supabase.from("tournament_teams").delete().eq("id", team.id);
      await supabase.from("tournament_players").delete().in("id", [team.player1_id, team.player2_id].filter(Boolean));
    }
    await loadAll();
  }

  const models = buildClubModels(clubs, teams, players);

  return (
    <div className="body-scroll">
      {isHost && (
        <form onSubmit={addClub} style={{ marginBottom: 18 }}>
          <div className="field-label">Club name</div>
          <input className="solid-input" value={clubName} onChange={(e) => setClubName(e.target.value)} placeholder="e.g. Dinking Master Club" />
          <div className="field-label" style={{ marginTop: 10 }}>How does this club play?</div>
          <select className="solid-input" value={clubMode} onChange={(e) => setClubMode(e.target.value)}>
            <option value="rotating">Rotating partners — new pair every match</option>
            <option value="fixed">Fixed partners — registered pairs</option>
          </select>
          <button className="btn btn-primary btn-block" style={{ marginTop: 10 }} type="submit">
            <Plus size={14} style={{ verticalAlign: -2 }} /> Add club
          </button>
          {error && <div className="error-text">{error}</div>}
        </form>
      )}

      {clubs.length === 0 && (
        <div className="helper-text">Add at least two clubs. Every match is one club against a different club.</div>
      )}

      {clubs.map((club) => {
        const model = models.find((m) => m.id === club.id);
        const fixed = club.partner_mode === "fixed";
        const d = drafts[club.id] || {};
        const clubPlayers = players.filter((p) => p.active && p.club_id === club.id);
        const clubPairs = fixed ? teams.filter((t) => model.pairs.some((p) => p.teamId === t.id)) : [];
        return (
          <div key={club.id} className="card" style={{ marginBottom: 14 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
              <div>
                <div style={{ fontFamily: "var(--font-display)", fontSize: 15 }}>{club.name}</div>
                <div className="sub" style={{ fontSize: 12, color: "var(--fade)" }}>
                  {fixed ? `Fixed pairs · ${clubPairs.length}` : `Rotating partners · ${clubPlayers.length} player${clubPlayers.length !== 1 ? "s" : ""}`}
                </div>
              </div>
              {isHost && (
                <button className="icon-btn" style={{ color: "var(--coral)" }} onClick={() => removeClub(club)} title="Delete club"><X size={15} /></button>
              )}
            </div>

            {isHost && (
              <div style={{ display: "flex", gap: 6, marginTop: 10, flexWrap: "wrap" }}>
                <input
                  className="solid-input" style={{ flex: "1 1 120px", minWidth: 0 }} placeholder={fixed ? "Player 1" : "Player name"}
                  value={d.a || ""} onChange={(e) => setDraft(club.id, { a: e.target.value })}
                  onKeyDown={(e) => { if (e.key === "Enter" && !fixed) { e.preventDefault(); addRotatingPlayer(club); } }}
                />
                {fixed && doubles && (
                  <input
                    className="solid-input" style={{ flex: "1 1 120px", minWidth: 0 }} placeholder="Player 2"
                    value={d.b || ""} onChange={(e) => setDraft(club.id, { b: e.target.value })}
                  />
                )}
                <button
                  type="button" className="btn btn-primary btn-small" style={{ flexShrink: 0 }}
                  onClick={() => (fixed ? addPair(club) : addRotatingPlayer(club))}
                >
                  <Plus size={13} style={{ verticalAlign: -2 }} /> {fixed ? "Add pair" : "Add"}
                </button>
              </div>
            )}

            <div style={{ marginTop: 8 }}>
              {fixed
                ? clubPairs.map((t) => (
                    <div key={t.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 13, padding: "5px 0", borderBottom: "1px solid var(--line)" }}>
                      <span>{t.name}</span>
                      {isHost && <button className="icon-btn" style={{ color: "var(--coral)" }} onClick={() => removePair(t)}><X size={13} /></button>}
                    </div>
                  ))
                : clubPlayers.map((p) => (
                    <div key={p.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 13, padding: "5px 0", borderBottom: "1px solid var(--line)" }}>
                      <span>{p.name}</span>
                      {isHost && <button className="icon-btn" style={{ color: "var(--coral)" }} onClick={() => removeRotatingPlayer(p.id)}><X size={13} /></button>}
                    </div>
                  ))}
              {((fixed && clubPairs.length === 0) || (!fixed && clubPlayers.length === 0)) && (
                <div className="helper-text" style={{ margin: 0 }}>{fixed ? "No pairs yet." : "No players yet."}</div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ============================================================
// Matches tab header: generate matches (on demand or full club schedule)
// ============================================================
export function ClubMatchControls({ tournament, clubs, teams, players, matches, courts, isHost, loadAll, assignCourts, lastBatch, setLastBatch }) {
  const [count, setCount] = useState(1);
  const [perMeeting, setPerMeeting] = useState(3);
  const [cycles, setCycles] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showSchedule, setShowSchedule] = useState(false);

  if (!isHost) return null;

  async function insertGenerated(gen) {
    // Rotating clubs get a fresh (ephemeral) team row per side; fixed clubs
    // reuse their registered pair.
    const playersById = Object.fromEntries(players.map((p) => [p.id, p]));
    const newTeamRows = [];
    const sideRefs = [];
    gen.matches.forEach((gm, mi) => {
      for (const [side, clubId, key] of [[gm.sideA, gm.clubAId, "A"], [gm.sideB, gm.clubBId, "B"]]) {
        if (side.teamId) { sideRefs.push({ mi, key, teamId: side.teamId }); continue; }
        const p1 = playersById[side.players[0]];
        const p2 = side.players[1] ? playersById[side.players[1]] : null;
        newTeamRows.push({
          tournament_id: tournament.id,
          name: side.players.map((pid) => playersById[pid]?.name || "?").join(" / "),
          player1_name: p1?.name || "?",
          player2_name: p2 ? p2.name : null,
          player1_id: side.players[0],
          player2_id: side.players[1] || null,
          club_id: clubId,
          pool_number: 1,
        });
        sideRefs.push({ mi, key, newIdx: newTeamRows.length - 1 });
      }
    });
    let inserted = [];
    if (newTeamRows.length > 0) {
      const { data, error: err } = await supabase.from("tournament_teams").insert(newTeamRows).select();
      if (err || !data) throw new Error(err?.message || "Could not create teams");
      inserted = data;
    }
    const teamFor = (ref) => (ref.teamId ? ref.teamId : inserted[ref.newIdx].id);
    const matchRows = gen.matches.map((gm, mi) => ({
      tournament_id: tournament.id,
      round_number: gm.slot,
      match_index: gm.index,
      pool_number: 1,
      stage: "group",
      team1_id: teamFor(sideRefs.find((r) => r.mi === mi && r.key === "A")),
      team2_id: teamFor(sideRefs.find((r) => r.mi === mi && r.key === "B")),
      status: "scheduled",
      match_minutes: tournament.default_match_minutes,
      meeting_key: gm.meetingKey,
    }));
    const { data: insertedMatches, error: merr } = await supabase.from("tournament_matches").insert(matchRows).select();
    if (merr || !insertedMatches) throw new Error(merr?.message || "Could not create matches");

    if (tournament.status === "setup") {
      await supabase.from("tournaments").update({ status: "in_progress" }).eq("id", tournament.id);
    }
    const { data: freshTeams } = await supabase.from("tournament_teams").select("*").eq("tournament_id", tournament.id);
    await assignCourts(insertedMatches, courts, freshTeams || []);
    setLastBatch({ matchIds: insertedMatches.map((m) => m.id), teamIds: inserted.map((t) => t.id) });
  }

  async function run(kind) {
    setError("");
    const models = buildClubModels(clubs, teams, players);
    const teamsById = normTeams(teams);
    const hist = buildClubHistory(normMatches(matches), teamsById);
    const firstSlot = matches.length > 0 ? Math.max(...matches.map((m) => m.round_number)) + 1 : 1;
    let gen;
    if (kind === "schedule") {
      if (matches.some((m) => (m.meeting_key || "").startsWith("S")) &&
          !window.confirm("A club schedule has already been generated. Generate another full set of meetings?")) return;
      gen = generateClubSchedule({
        clubs: models, matchType: tournament.match_type, matchesPerMeeting: Number(perMeeting) || 1,
        cycles: Number(cycles) || 1, maxConcurrent: courts.length > 0 ? courts.length : Infinity, hist, firstSlot,
        firstMeetingNo: nextMeetingNo(matches.map((m) => m.meeting_key)),
      });
    } else {
      gen = generateClubOnDemand({
        clubs: models, matchType: tournament.match_type, count: Number(count) || 1,
        maxConcurrent: courts.length > 0 ? courts.length : Infinity, hist, firstSlot,
      });
    }
    if (gen.error) { setError(gen.error); return; }
    if (gen.matches.length === 0) { setError("Nothing to generate."); return; }
    setBusy(true);
    try {
      await insertGenerated(gen);
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
    await loadAll();
  }

  async function undo() {
    if (!lastBatch) return;
    const batch = matches.filter((m) => lastBatch.matchIds.includes(m.id));
    if (batch.some((m) => m.status !== "scheduled")) {
      alert("Some of those matches have already started or been completed — undo is only available before any of them are played.");
      return;
    }
    if (!window.confirm(`Remove the ${batch.length} match${batch.length !== 1 ? "es" : ""} just generated?`)) return;
    await supabase.from("tournament_matches").delete().in("id", lastBatch.matchIds);
    if (lastBatch.teamIds.length > 0) await supabase.from("tournament_teams").delete().in("id", lastBatch.teamIds);
    setLastBatch(null);
    await loadAll();
  }

  const ready = clubs.length >= 2;
  const undoable = lastBatch && matches.some((m) => lastBatch.matchIds.includes(m.id));

  return (
    <div style={{ padding: "14px 20px 0" }}>
      {!ready && <div className="helper-text">Add at least two clubs (Clubs tab) before generating matches.</div>}
      {ready && (
        <>
          <div className="field-label">Generate matches</div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input className="solid-input" type="number" min="1" style={{ width: 80, flexShrink: 0 }} value={count} onChange={(e) => setCount(e.target.value)} />
            <button className="btn btn-accent" style={{ flex: 1 }} disabled={busy} onClick={() => run("demand")}>
              {busy ? "Generating..." : `Generate ${Number(count) === 1 ? "1 match" : `${Number(count) || 1} matches`}`}
            </button>
          </div>
          <div className="helper-text">
            Balanced on the spot: the clubs that have met least play next, and rotating clubs rest nobody until everyone has played.
          </div>

          <button
            type="button" onClick={() => setShowSchedule((s) => !s)}
            style={{ background: "none", border: "none", color: "var(--green)", fontSize: 12.5, fontWeight: 700, padding: "6px 0", cursor: "pointer" }}
          >
            {showSchedule ? "Hide club schedule" : "Or generate a full club schedule →"}
          </button>
          {showSchedule && (
            <div className="card" style={{ marginBottom: 8 }}>
              <div className="field-label">Matches per meeting</div>
              <input className="solid-input" type="number" min="1" value={perMeeting} onChange={(e) => setPerMeeting(e.target.value)} />
              <div className="field-label" style={{ marginTop: 10 }}>Times each club faces every other club</div>
              <input className="solid-input" type="number" min="1" value={cycles} onChange={(e) => setCycles(e.target.value)} />
              <div className="helper-text">
                {clubs.length} clubs × {Number(perMeeting) || 1} match{(Number(perMeeting) || 1) !== 1 ? "es" : ""} →{" "}
                {((clubs.length * (clubs.length - 1)) / 2) * (Number(perMeeting) || 1) * (Number(cycles) || 1)} matches in all.
              </div>
              <button className="btn btn-primary btn-block" disabled={busy} onClick={() => run("schedule")}>
                {busy ? "Generating..." : "Generate club schedule"}
              </button>
            </div>
          )}
        </>
      )}
      {undoable && (
        <button
          onClick={undo}
          style={{ background: "none", border: "1px solid var(--line)", borderRadius: 10, padding: "8px 12px", fontSize: 12, fontWeight: 700, color: "var(--coral)", cursor: "pointer", marginTop: 4 }}
        >
          Undo last generate
        </button>
      )}
      {error && <div className="error-text">{error}</div>}
    </div>
  );
}

// ============================================================
// Standings tab
// ============================================================
export function ClubStandings({ tournament, clubs, teams, players, matches, isHost, loadAll }) {
  const [rankBy, setRankBy] = useState(tournament.club_rank_by === "meetings" ? "meetings" : "matches");
  const models = buildClubModels(clubs, teams, players);
  const { rows, meetings } = computeClubStandings(models, normTeams(teams), normMatches(matches), rankBy);
  const clubName = Object.fromEntries(clubs.map((c) => [c.id, c.name]));
  const playedAny = rows.some((r) => r.played > 0);
  const showScores = tournament.scoring_mode === "score";

  async function chooseRank(mode) {
    setRankBy(mode);
    if (isHost) {
      await supabase.from("tournaments").update({ club_rank_by: mode }).eq("id", tournament.id);
      await loadAll();
    }
  }

  const allDone = matches.length > 0 && matches.every((m) => m.status === "completed");
  const leader = playedAny ? rows[0] : null;
  const pd = (n) => (n > 0 ? `+${n}` : n);
  const tab = (mode, label) => (
    <button
      key={mode} onClick={() => chooseRank(mode)}
      className={`event-tab ${rankBy === mode ? "selected" : ""}`} style={{ flex: 1, textAlign: "center" }}
    >
      {label}
    </button>
  );

  const playerRows = computePlayerStandings(players, teams, matches).filter((s) => s.player.club_id);

  return (
    <div>
      {leader && (
        <div className="card" style={{ margin: "0 20px 16px", background: "var(--ink)", border: "none", textAlign: "center" }}>
          <Trophy size={20} color="var(--citrus)" />
          <div style={{ color: "#fff", fontFamily: "var(--font-display)", fontSize: 12, marginTop: 6 }}>
            {allDone ? "WINNING CLUB" : "LEADING CLUB"}
          </div>
          <div style={{ color: "var(--citrus)", fontFamily: "var(--font-display)", fontSize: 16, marginTop: 2 }}>{leader.club.name}</div>
        </div>
      )}

      <div style={{ padding: "0 20px" }}>
        <div className="field-label" style={{ marginTop: 0 }}>Rank clubs by</div>
        <div style={{ display: "flex", gap: 6, marginBottom: 6 }}>
          {tab("matches", "Match wins")}
          {tab("meetings", "Meetings won")}
        </div>
        <div className="helper-text" style={{ marginTop: 0 }}>
          {rankBy === "matches"
            ? "The club with the most match wins leads (point differential breaks ties)."
            : "A meeting goes to the club that wins more of its matches. The club with the most meetings won leads."}
        </div>
      </div>

      <table className="standings-table">
        <thead>
          <tr>
            <th>Club</th>
            <th>MP</th>
            <th>W</th>
            <th>L</th>
            <th>T</th>
            {showScores && <th>+/-</th>}
            <th>Mtg W-L-D</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.club.id}>
              <td>{r.club.name}</td>
              <td>{r.played}</td>
              <td>{r.wins}</td>
              <td>{r.losses}</td>
              <td>{r.ties}</td>
              {showScores && <td>{pd(r.pointDiff)}</td>}
              <td>
                {r.meetingsWon}-{r.meetingsLost}-{r.meetingsDrawn}
                {r.meetingsPending > 0 && <span style={{ fontSize: 10, color: "var(--fade)" }}> ({r.meetingsPending} open)</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {meetings.length > 0 && (
        <div style={{ padding: "0 20px", marginTop: 18 }}>
          <div className="round-header" style={{ padding: "0 0 6px", fontSize: 13, color: "var(--ink)" }}>MEETINGS</div>
          {meetings.map((mt) => {
            const [a, b] = mt.clubIds;
            const scheduled = mt.key.startsWith("S");
            return (
              <div key={mt.key} style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5, padding: "6px 0", borderBottom: "1px solid var(--line)" }}>
                <div>
                  <span style={{ fontWeight: mt.winnerClubId === a ? 700 : 400, color: mt.winnerClubId === a ? "var(--green)" : "var(--ink)" }}>{clubName[a]}</span>
                  {" vs "}
                  <span style={{ fontWeight: mt.winnerClubId === b ? 700 : 400, color: mt.winnerClubId === b ? "var(--green)" : "var(--ink)" }}>{clubName[b]}</span>
                  {!scheduled && <span style={{ fontSize: 10, color: "var(--fade)" }}> &middot; series</span>}
                </div>
                <div style={{ color: "var(--fade)", flexShrink: 0, marginLeft: 8 }}>
                  {mt.winsByClub[a]}&ndash;{mt.winsByClub[b]}
                  {mt.decided ? (mt.drawn ? " · draw" : "") : ` · ${mt.completed}/${mt.total} played`}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {playerRows.length > 0 && (
        <div style={{ marginTop: 18 }}>
          <div className="round-header" style={{ fontSize: 13, color: "var(--ink)" }}>PLAYER STANDINGS</div>
          <table className="standings-table">
            <thead>
              <tr>
                <th>Player</th>
                <th>Club</th>
                <th>GP</th>
                <th>W</th>
                <th>L</th>
                {showScores && <th>+/-</th>}
              </tr>
            </thead>
            <tbody>
              {playerRows.map((s) => (
                <tr key={s.player.id} style={{ opacity: s.player.active ? 1 : 0.5 }}>
                  <td>{s.player.name}{!s.player.active && " (removed)"}</td>
                  <td style={{ fontSize: 11, color: "var(--fade)" }}>{clubName[s.player.club_id] || "—"}</td>
                  <td>{s.played}</td>
                  <td>{s.wins}</td>
                  <td>{s.losses}</td>
                  {showScores && <td>{pd(s.pointDiff)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {tournament.scoring_mode === "winloss" && (
        <div className="helper-text" style={{ padding: "0 20px" }}>Point differential isn't tracked in winner-only mode.</div>
      )}
    </div>
  );
}
