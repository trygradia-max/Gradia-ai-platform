export type LaneItem = { id: string; start: number; end: number }
export type Lane = { lane: number; lanes: number }

/**
 * Side-by-side columns for jobs that overlap, so one never covers another. Jobs that share time (directly or
 * through a third) split the width evenly; a job on its own keeps all of it.
 */
export function laneLayout(items: readonly LaneItem[]): Map<string, Lane> {
  const placed = new Map<string, Lane>()
  let group: string[] = []
  let laneEnds: number[] = []
  const close = () => {
    for (const id of group) placed.get(id)!.lanes = laneEnds.length
    group = []
    laneEnds = []
  }
  for (const item of [...items].sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (laneEnds.length > 0 && laneEnds.every((end) => end <= item.start)) close()
    const free = laneEnds.findIndex((end) => end <= item.start)
    const lane = free === -1 ? laneEnds.length : free
    laneEnds[lane] = item.end
    placed.set(item.id, { lane, lanes: 1 })
    group.push(item.id)
  }
  close()
  return placed
}
