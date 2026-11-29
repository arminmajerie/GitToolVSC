export const GRAPH_COLORS = ['#4fa3e0', '#e5a03a', '#7ac46b', '#c678dd', '#e06c75', '#56b6c2', '#d19a66', '#98c379', '#61afef', '#be5046'];
export const LANE_W = 14;
export const ROW_H = 22;

export interface GraphCommit { h: string; p: string[]; repo?: string }
export interface GraphSeg { kind: 'top' | 'bottom' | 'pass'; from: number; to: number; color: number }
export interface GraphRow { col: number; color: number; segs: GraphSeg[]; width: number; gapBefore?: boolean; gapAfter?: boolean }
export interface GraphMetrics { lanes: number; spacing: number; pixels: number }

interface Lane { hash: string; color: number }

/** Lays out lanes for commits in display order (children before parents). */
export function computeGraph(commits: GraphCommit[]): GraphRow[] {
  const lanes: (Lane | null)[] = [];
  let nextColor = 0;
  const rows: GraphRow[] = [];
  for (const c of commits) {
    let col = lanes.findIndex(l => l && l.hash === c.h);
    let fresh = false;
    if (col < 0) {
      col = lanes.findIndex(l => !l);
      if (col < 0) { col = lanes.length; lanes.push(null); }
      lanes[col] = { hash: c.h, color: nextColor++ };
      fresh = true;
    }
    const color = lanes[col]!.color;
    const before = lanes.slice();
    const segs: GraphSeg[] = [];
    before.forEach((l, j) => {
      if (l && l.hash === c.h && !(j === col && fresh)) segs.push({ kind: 'top', from: j, to: col, color: l.color });
    });
    lanes.forEach((l, j) => { if (l && l.hash === c.h && j !== col) lanes[j] = null; });
    if (!c.p.length) lanes[col] = null;
    else {
      lanes[col] = { hash: c.p[0], color };
      segs.push({ kind: 'bottom', from: col, to: col, color });
      for (let k = 1; k < c.p.length; k++) {
        let idx = lanes.findIndex(l => l && l.hash === c.p[k]);
        if (idx < 0) {
          idx = lanes.findIndex(l => !l);
          if (idx < 0) { idx = lanes.length; lanes.push(null); }
          lanes[idx] = { hash: c.p[k], color: nextColor++ };
        }
        segs.push({ kind: 'bottom', from: col, to: idx, color: lanes[idx]!.color });
      }
    }
    before.forEach((l, j) => {
      const now = lanes[j];
      if (l && l.hash !== c.h && now && now.hash === l.hash) segs.push({ kind: 'pass', from: j, to: j, color: l.color });
    });
    while (lanes.length && !lanes[lanes.length - 1]) lanes.pop();
    rows.push({ col, color, segs, width: Math.max(before.length, lanes.length, col + 1) });
  }
  return rows;
}

export function laneX(i: number, spacing = LANE_W): number {
  return 8 + i * spacing;
}

// Separate repositories have no Git edges between them. Reuse their horizontal
// space and mark interruptions rather than drawing every unrelated passing lane.
export function computeRepositoryGraph(commits: GraphCommit[]): GraphRow[] {
  const groups = new Map<string, { commit: GraphCommit; index: number }[]>();
  commits.forEach((commit, index) => {
    const key = commit.repo || '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push({ commit, index });
  });
  const rows: GraphRow[] = new Array(commits.length);
  let colorOffset = 0;
  for (const entries of groups.values()) {
    const graph = computeGraph(entries.map(e => e.commit));
    graph.forEach((row, i) => {
      rows[entries[i].index] = {
        ...row, color: row.color + colorOffset,
        segs: row.segs.map(s => ({ ...s, color: s.color + colorOffset })),
        gapBefore: i > 0 && entries[i - 1].index !== entries[i].index - 1,
        gapAfter: i + 1 < entries.length && entries[i + 1].index !== entries[i].index + 1
      };
    });
    colorOffset += 1 + Math.max(0, ...graph.map(row => row.color));
  }
  return rows;
}

export function graphWidth(rows: GraphRow[]): number {
  return rows.reduce((width, row) => Math.max(width, row.width), 1);
}

// Lanes keep a fixed spacing so branches stay visually separate; the Graph column clips and can be resized.
export function graphMetrics(rows: GraphRow[]): GraphMetrics {
  const lanes = graphWidth(rows);
  return { lanes, spacing: LANE_W, pixels: 8 + lanes * LANE_W };
}

export function graphColor(index: number): string {
  return GRAPH_COLORS[index % GRAPH_COLORS.length];
}
