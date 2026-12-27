package main

import (
	"testing"

	"webstrike/internal/game"
)

func lobbySnap(tick uint32, mi *MapInfo) game.Snapshot {
	snap := game.Snapshot{Tick: tick, Phase: game.PhaseLobby, Round: 0, FirstTo: 5}
	id := game.PlayerID(1)
	for _, team := range []string{"raiders", "wardens"} {
		for _, sp := range mi.Spawns[team] {
			t := game.TeamRaiders
			if team == "wardens" {
				t = game.TeamWardens
			}
			snap.Players = append(snap.Players, game.PlayerState{ID: id, Team: t, Pos: sp, Flags: game.PlayerFlagAlive, Health: 100})
			id++
		}
	}
	return snap
}

func openVoteStateMsg(last string, votes map[string]int) VoteStateMsg {
	m := VoteStateMsg{Type: "voteState", Open: true, LastMap: last}
	for _, id := range []string{"siesta", "medina", "zoco"} {
		m.Maps = append(m.Maps, struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		}{ID: id, Name: id})
	}
	pid := game.PlayerID(1)
	for mp, n := range votes {
		for i := 0; i < n; i++ {
			m.Votes = append(m.Votes, struct {
				PlayerID game.PlayerID `json:"playerId"`
				Map      string        `json:"map"`
			}{PlayerID: pid, Map: mp})
			pid++
		}
	}
	return m
}

func TestMonitorRotationSpawnCheck(t *testing.T) {
	maps := loadTestMaps(t)
	mon := NewMonitor(maps)
	// First snapshot of a tick can arrive before the vote-close is mirrored;
	// the rotation lobby check must still run when the closed state arrives.
	mon.ObserveSnapshot("medina", lobbySnap(100, maps["medina"]))
	open := openVoteStateMsg("siesta", map[string]int{"medina": 6, "zoco": 4})
	mon.OnVoteState(open)
	closed := VoteStateMsg{Type: "voteState", Open: false, LastMap: "siesta", Winner: "medina"}
	closed.Maps = open.Maps
	closed.Votes = open.Votes
	mon.OnVoteState(closed)
	mon.OnLobby(LobbyMsg{Type: "lobby", MapID: "medina"})
	mon.ObserveSnapshot("medina", lobbySnap(101, maps["medina"]))
	if len(mon.rotations) != 1 {
		t.Fatalf("rotations = %d, want 1", len(mon.rotations))
	}
	rot := mon.rotations[0]
	if !rot.LobbyMapMatched || !rot.LobbySpawnOK {
		t.Errorf("rotation not matched: %+v", *rot)
	}
	if mon.pendingRot != nil {
		t.Error("pendingRot not cleared")
	}
	if len(mon.votes) != 1 || mon.votes[0].Winner != "medina" || mon.votes[0].Votes["medina"] != 6 || mon.votes[0].ZeroVotes {
		t.Errorf("vote report = %+v", mon.votes)
	}
}

func TestMonitorZeroVoteFallbackCheck(t *testing.T) {
	maps := loadTestMaps(t)
	mon := NewMonitor(maps)
	open := openVoteStateMsg("siesta", nil)
	mon.OnVoteState(open)
	closed := VoteStateMsg{Type: "voteState", Open: false, LastMap: "siesta", Winner: "zoco"}
	closed.Maps = open.Maps
	mon.OnVoteState(closed)
	if len(mon.votes) != 1 || !mon.votes[0].ZeroVotes || !mon.votes[0].WinnerExcludedLastMap || len(mon.votes[0].Checks) != 0 {
		t.Errorf("zero vote report = %+v", mon.votes)
	}
	// Replaying the last map with zero votes must be flagged.
	mon2 := NewMonitor(maps)
	mon2.OnVoteState(openVoteStateMsg("siesta", nil))
	c2 := VoteStateMsg{Type: "voteState", Open: false, LastMap: "siesta", Winner: "siesta"}
	c2.Maps = open.Maps
	mon2.OnVoteState(c2)
	if len(mon2.votes) != 1 || len(mon2.votes[0].Checks) == 0 || mon2.counts.Vote == 0 {
		t.Errorf("replayed last map not flagged: %+v counts %+v", mon2.votes, mon2.counts)
	}
}
