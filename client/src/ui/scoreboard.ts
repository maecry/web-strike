// Tab-hold scoreboard overlay: two team tables sorted by kills, local highlighted.
import { PLAYER_FLAG_ALIVE, type Snapshot, type Team } from '../net/protocol';
import { formatMoney } from '../hud/hudModel';

interface Latest {
  snapshot: Snapshot;
  localId: number;
  names: Map<number, string>;
}

export class Scoreboard {
  private readonly root: HTMLDivElement;
  private readonly roundEl: HTMLElement;
  private readonly scoreEl: HTMLElement;
  private readonly bodies: Record<Team, HTMLTableSectionElement>;
  private visible = false;
  private latest: Latest | null = null;

  constructor(root: HTMLElement) {
    this.root = document.createElement('div');
    this.root.id = 'scoreboard';
    this.root.className = 'scoreboard';
    this.root.hidden = true;

    const panel = document.createElement('div');
    panel.className = 'score-panel';
    const head = document.createElement('div');
    head.className = 'score-head';
    const title = document.createElement('span');
    title.className = 'score-title';
    title.textContent = 'Scoreboard';
    this.roundEl = document.createElement('span');
    this.roundEl.id = 'score-round';
    this.roundEl.className = 'score-round';
    this.scoreEl = document.createElement('span');
    this.scoreEl.id = 'score-line';
    this.scoreEl.className = 'score-line';
    head.append(title, this.roundEl, this.scoreEl);

    const teams = document.createElement('div');
    teams.className = 'score-teams';
    this.bodies = {
      raiders: this.buildTable(teams, 'raiders', 'Raiders', 'Attackers'),
      wardens: this.buildTable(teams, 'wardens', 'Wardens', 'Defenders'),
    };
    panel.append(head, teams);
    this.root.appendChild(panel);
    root.appendChild(this.root);
  }

  private buildTable(parent: HTMLElement, team: Team, label: string, role: string): HTMLTableSectionElement {
    const section = document.createElement('section');
    section.className = `score-team team-${team}`;
    section.dataset.team = team;
    const h = document.createElement('h3');
    h.className = 'score-team-name';
    h.textContent = `${label} · ${role}`;
    const table = document.createElement('table');
    table.className = 'score-table';
    const thead = document.createElement('thead');
    const hr = document.createElement('tr');
    for (const col of ['Player', 'Money', 'K', 'D', 'A', 'Status']) {
      const th = document.createElement('th');
      th.textContent = col;
      hr.appendChild(th);
    }
    thead.appendChild(hr);
    const tbody = document.createElement('tbody');
    table.append(thead, tbody);
    section.append(h, table);
    parent.appendChild(section);
    return tbody;
  }

  get isVisible(): boolean {
    return this.visible;
  }

  show(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    this.root.hidden = !visible;
    if (visible) this.renderDom();
  }

  render(snapshot: Snapshot, localId: number, names: Map<number, string> = new Map()): void {
    this.latest = { snapshot, localId, names };
    if (this.visible) this.renderDom();
  }

  dispose(): void {
    this.root.remove();
  }

  private renderDom(): void {
    const latest = this.latest;
    if (!latest) return;
    const { snapshot, localId, names } = latest;
    this.roundEl.textContent = `Round ${snapshot.round}`;
    this.scoreEl.textContent = `${snapshot.scoreRaiders} — ${snapshot.scoreWardens} · first to ${snapshot.firstTo}`;

    for (const team of ['raiders', 'wardens'] as const) {
      const players = snapshot.players
        .filter((p) => p.team === team)
        .sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || a.id - b.id);
      const frag = document.createDocumentFragment();
      for (const p of players) {
        const tr = document.createElement('tr');
        tr.dataset.playerId = String(p.id);
        if (p.id === localId) tr.className = 'is-local';
        const cells: [string, string][] = [
          ['score-name', names.get(p.id) ?? `Player ${p.id}`],
          ['score-money', p.id === localId ? formatMoney(snapshot.you.money) : '—'], // shortcut: other players' money is not in the snapshot yet
          ['score-k', String(p.kills)],
          ['score-d', String(p.deaths)],
          ['score-a', String(p.assists)],
          ['score-status', (p.flags & PLAYER_FLAG_ALIVE) !== 0 ? 'Alive' : 'Dead'],
        ];
        for (const [cls, text] of cells) {
          const td = document.createElement('td');
          td.className = cls;
          td.textContent = text;
          tr.appendChild(td);
        }
        frag.appendChild(tr);
      }
      this.bodies[team].replaceChildren(frag);
    }
  }
}
