import { describe, expect, it } from 'vitest';
import type { MapOption, VoteState } from '../net/protocol';
import { countdownSeconds, mapDisplayName, tallyVotes, voteResultText, votersFor } from './voteMenu';

const MAPS: MapOption[] = [
  { id: 'siesta', name: 'Siesta' },
  { id: 'medina', name: 'Medina' },
  { id: 'zoco', name: 'Zoco' },
];

describe('vote helpers', () => {
  it('tallies votes per map, counting changes only once per player and ignoring unknown maps', () => {
    const counts = tallyVotes(MAPS, [
      { playerId: 1, map: 'medina' },
      { playerId: 2, map: 'zoco' },
      { playerId: 3, map: 'medina' },
      { playerId: 4, map: 'atlantis' },
    ]);
    expect([...counts.entries()]).toEqual([
      ['siesta', 0],
      ['medina', 2],
      ['zoco', 1],
    ]);
    expect(counts.get('siesta')).toBe(0);
  });

  it('handles empty votes and empty maps', () => {
    expect([...tallyVotes(MAPS, []).values()]).toEqual([0, 0, 0]);
    expect(tallyVotes([], [{ playerId: 1, map: 'medina' }]).size).toBe(0);
  });

  it('formats the countdown in whole seconds, rounded up and clamped at zero', () => {
    expect(countdownSeconds(15000)).toBe(15);
    expect(countdownSeconds(14999)).toBe(15);
    expect(countdownSeconds(1001)).toBe(2);
    expect(countdownSeconds(1000)).toBe(1);
    expect(countdownSeconds(1)).toBe(1);
    expect(countdownSeconds(0)).toBe(0);
    expect(countdownSeconds(-50)).toBe(0);
    expect(countdownSeconds(Number.NaN)).toBe(0);
  });

  it('resolves display names from the server map list with a capitalized fallback', () => {
    expect(mapDisplayName(MAPS, 'medina')).toBe('Medina');
    expect(mapDisplayName(MAPS, 'zoco')).toBe('Zoco');
    expect(mapDisplayName(MAPS, 'new_map')).toBe('New_map');
    expect(mapDisplayName(MAPS, '')).toBe('');
  });

  it('lists voters by player name in vote order and skips unknown maps', () => {
    const names = new Map<number, string>([
      [1, 'Alice'],
      [2, 'Bob'],
      [3, 'Cara'],
    ]);
    const votes = [
      { playerId: 1, map: 'medina' },
      { playerId: 2, map: 'zoco' },
      { playerId: 3, map: 'medina' },
      { playerId: 9, map: 'medina' },
    ];
    expect(votersFor(MAPS, votes, 'medina', names)).toEqual(['Alice', 'Cara', 'Player 9']);
    expect(votersFor(MAPS, votes, 'siesta', names)).toEqual([]);
    expect(votersFor(MAPS, votes, 'atlantis', names)).toEqual([]);
  });

  it('shows the next map only once the vote is closed with a winner', () => {
    const base: VoteState = {
      type: 'voteState',
      open: true,
      lastMap: 'siesta',
      maps: MAPS,
      votes: [],
      endsInMs: 15000,
    };
    expect(voteResultText(base)).toBe('');
    expect(voteResultText({ ...base, open: false })).toBe('');
    expect(voteResultText({ ...base, open: false, winner: 'medina' })).toBe('Next map: Medina');
    expect(voteResultText({ ...base, open: true, winner: 'medina' })).toBe('');
  });
});
