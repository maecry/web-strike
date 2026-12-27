// Client-side movement prediction and server reconciliation. Predicts only the
// local player, and only during a live round while alive.
import { PLAYER_FLAG_ALIVE, type InputFrame, type Snapshot } from '../net/protocol';
import { TICK_DT } from '../sim/constants';
import { freshMoveState, stateFromPlayer, stepMovement, type MoveState } from '../sim/movement';
import type { ClientWorld } from '../sim/world';

interface PendingInput {
  input: InputFrame;
  weaponMaxSpeed: number;
}

function adoptPlayer(st: MoveState, p: Parameters<typeof stateFromPlayer>[0]): void {
  const next = stateFromPlayer(p);
  st.pos = next.pos;
  st.vel = next.vel;
  st.onGround = next.onGround;
  st.duckFrac = next.duckFrac;
  st.stamina = next.stamina;
  st.duckHeld = next.duckHeld;
  st.jumpHeld = next.jumpHeld;
  st.lastDuckReleaseTick = next.lastDuckReleaseTick;
  st.lastJumpTick = next.lastJumpTick;
  st.lastLandTick = next.lastLandTick;
  st.fallSpeed = next.fallSpeed;
}

export class Predictor {
  readonly state: MoveState = freshMoveState();
  private pending: PendingInput[] = [];
  private lastTick = -1;
  private predicting = false;

  constructor(
    private readonly world: ClientWorld,
    private readonly selfId: number,
  ) {}

  get pendingCount(): number {
    return this.pending.length;
  }

  predict(input: InputFrame, weaponMaxSpeed: number): void {
    if (!this.predicting) return;
    const copy = { ...input };
    this.pending.push({ input: copy, weaponMaxSpeed });
    stepMovement(this.world, this.state, copy, weaponMaxSpeed, copy.tick, TICK_DT);
  }

  reconcile(snapshot: Snapshot): void {
    if (snapshot.tick <= this.lastTick) return; // stale or duplicate
    this.lastTick = snapshot.tick;
    const local = snapshot.players.find((p) => p.id === this.selfId);
    const live = snapshot.phase === 'live' && local !== undefined && (local.flags & PLAYER_FLAG_ALIVE) !== 0;
    if (!live) {
      this.pending = [];
      this.predicting = false;
      if (local) adoptPlayer(this.state, local);
      return;
    }
    this.predicting = true;
    adoptPlayer(this.state, local);
    this.pending = this.pending.filter((p) => p.input.seq > snapshot.ackSeq);
    for (const p of this.pending) {
      stepMovement(this.world, this.state, p.input, p.weaponMaxSpeed, p.input.tick, TICK_DT);
    }
  }
}
