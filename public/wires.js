export const directionVectors = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] };
export const wireGrid = 10;

function snapTrack(value, min = -Infinity, max = Infinity) {
  const first = Math.ceil(min / wireGrid) * wireGrid;
  const last = Math.floor(max / wireGrid) * wireGrid;
  if (first > last) return undefined;
  return Math.min(last, Math.max(first, Math.round(value / wireGrid) * wireGrid));
}

export function snapWirePoint({ x, y }, board) {
  return {
    x: snapTrack(x, board.x, board.x + board.width),
    y: snapTrack(y, board.y, board.y + board.height),
  };
}

function elbow(from, to) {
  return from.x === to.x || from.y === to.y ? [from, to] : [from, { x: to.x, y: from.y }, to];
}

function isVertical({ direction }) {
  return direction === 'up' || direction === 'down';
}

function stub({ x, y, direction }) {
  const [dx, dy] = directionVectors[direction] ?? [0, 0];
  return { x: x + dx * wireGrid, y: y + dy * wireGrid };
}

export function wirePoints(from, to, bends) {
  if (bends?.length === 0) return elbow(from, to);
  if (bends?.length) {
    return [...elbow(from, bends[0]), ...bends.slice(1), ...elbow(bends.at(-1), to).slice(1)];
  }

  const start = stub(from);
  const end = stub(to);
  if (start.x === end.x || start.y === end.y) return [from, start, end, to];
  if (isVertical(from) && (isVertical(to) || !to.direction)) {
    const y = snapTrack((start.y + end.y) / 2);
    return [from, start, { x: start.x, y }, { x: end.x, y }, end, to];
  }
  const x = snapTrack((start.x + end.x) / 2);
  return [from, start, { x, y: start.y }, { x, y: end.y }, end, to];
}

export function svgPath(points) {
  return `M${points.map(({ x, y }) => `${x} ${y}`).join(' L')}`;
}

export function compactRoute(points) {
  const result = [];
  for (const point of points) {
    const previous = result.at(-1);
    if (previous?.x === point.x && previous.y === point.y) continue;
    const before = result.at(-2);
    if (before && ((before.x === previous.x && previous.x === point.x)
      || (before.y === previous.y && previous.y === point.y))) {
      result.pop();
      if (before.x === point.x && before.y === point.y) continue;
    }
    result.push(point);
  }
  return result;
}

function closestSegment(points, position) {
  let hit;
  for (let index = 0; index < points.length - 1; index += 1) {
    const from = points[index];
    const to = points[index + 1];
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const lengthSquared = dx * dx + dy * dy;
    if (!lengthSquared) continue;
    const projection = ((position.x - from.x) * dx + (position.y - from.y) * dy) / lengthSquared;
    const fraction = Math.max(0, Math.min(1, projection));
    const x = from.x + dx * fraction;
    const y = from.y + dy * fraction;
    const distance = Math.hypot(position.x - x, position.y - y);
    if (!hit || distance < hit.distance) hit = { x, y, index, distance };
  }
  return hit;
}

export function segmentAt(route, position) {
  const points = compactRoute(route);
  const hit = closestSegment(points, position);
  if (!hit) return null;
  const { index } = hit;
  return { points, index, axis: points[index].x === points[index + 1].x ? 'x' : 'y' };
}

export function wireSegmentTrack({ points, index, axis }, offset, board) {
  const original = points[index][axis];
  if (Math.abs(offset) < wireGrid / 2) return original;

  let min = board[axis];
  let max = min + (axis === 'x' ? board.width : board.height);
  // Stop an adjoining leg before it can reverse past its far bend or terminal.
  for (const neighbor of [points[index - 1], points[index + 2]]) {
    if (!neighbor) continue;
    if (neighbor[axis] > original) max = Math.min(max, neighbor[axis]);
    else min = Math.max(min, neighbor[axis]);
  }

  return snapTrack(original + offset, min, max) ?? original;
}

export function moveWireSegment({ points, index, axis }, position) {
  const start = points[index];
  const end = points[index + 1];
  const before = points[index - 1];
  const after = points[index + 2];
  const original = start[axis];
  if (position === original) return points;

  const along = axis === 'x' ? 'y' : 'x';
  const distance = end[along] - start[along];
  const sign = Math.sign(distance);
  const inset = sign * Math.min(wireGrid, Math.abs(distance) / 3);
  const roundAlong = sign > 0 ? Math.ceil : Math.floor;
  const roundBack = sign > 0 ? Math.floor : Math.ceil;
  const snappedStart = before ? start[along] : roundAlong((start[along] + inset) / wireGrid) * wireGrid;
  const snappedEnd = after ? end[along] : roundBack((end[along] - inset) / wireGrid) * wireGrid;
  // A very short wire may need shorter jogs to preserve both terminal leads.
  const jogsFit = (snappedEnd - snappedStart) * sign > 0;
  const startAnchor = before ? start : { ...start, [along]: jogsFit ? snappedStart : start[along] + inset };
  const endAnchor = after ? end : { ...end, [along]: jogsFit ? snappedEnd : end[along] - inset };
  return compactRoute([
    ...(before ? points.slice(0, index) : [start, startAnchor]),
    { ...startAnchor, [axis]: position }, { ...endAnchor, [axis]: position },
    ...(after ? points.slice(index + 2) : [endAnchor, end]),
  ]);
}

export function splitWire({ wire, points, position, junctionId, secondWireId }) {
  points = compactRoute(points);
  const hit = closestSegment(points, position);
  if (!hit) return null;
  const { index } = hit;
  const from = points[index];
  const to = points[index + 1];
  const along = from.x === to.x ? 'y' : 'x';
  const fixed = along === 'x' ? 'y' : 'x';
  if (from[fixed] % wireGrid !== 0) return null;

  const [lower, upper] = from[along] < to[along] ? [from, to] : [to, from];
  const samePoint = (a, b) => a.x === b.x && a.y === b.y;
  const isEnd = (point) => samePoint(point, points[0]) || samePoint(point, points.at(-1));
  const min = lower[along] + (isEnd(lower) ? 0.01 : 0);
  const max = upper[along] - (isEnd(upper) ? 0.01 : 0);
  const track = snapTrack(hit[along], min, max);
  if (track === undefined) return null;
  const location = { [fixed]: from[fixed], [along]: track };

  const bends = (vertices) => vertices.filter((point) => !samePoint(point, location)).map(({ x, y }) => ({ x, y }));
  return {
    junction: { id: junctionId, label: `Junction ${junctionId.slice('junction-'.length)}`, ...location },
    wires: [
      { ...wire, to: junctionId, bends: bends(points.slice(1, index + 1)) },
      { id: secondWireId, from: junctionId, to: wire.to, bends: bends(points.slice(index + 1, -1)) },
    ],
  };
}
