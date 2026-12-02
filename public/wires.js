export const directionVectors = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] };

function elbow(from, to) {
  return from.x === to.x || from.y === to.y ? [from, to] : [from, { x: to.x, y: from.y }, to];
}

function isVertical({ direction }) {
  return direction === 'up' || direction === 'down';
}

function stub({ x, y, direction }) {
  const [dx, dy] = directionVectors[direction] ?? [0, 0];
  return { x: x + dx * 12, y: y + dy * 12 };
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
    const y = (start.y + end.y) / 2;
    return [from, start, { x: start.x, y }, { x: end.x, y }, end, to];
  }
  const x = (start.x + end.x) / 2;
  return [from, start, { x, y: start.y }, { x, y: end.y }, end, to];
}

export function svgPath(points) {
  return `M${points.map(({ x, y }) => `${x} ${y}`).join(' L')}`;
}

export function splitWire({ wire, points, position, junctionId, secondWireId }) {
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
  if (!hit) return null;
  const { x, y, index } = hit;
  const matchesHit = (point) => Math.abs(point.x - x) < 0.01 && Math.abs(point.y - y) < 0.01;
  if (matchesHit(points[0]) || matchesHit(points.at(-1))) return null;

  const bends = (vertices) => vertices.filter((point) => !matchesHit(point)).map(({ x, y }) => ({ x, y }));
  return {
    junction: { id: junctionId, label: `Junction ${junctionId.slice('junction-'.length)}`, x, y },
    wires: [
      { ...wire, to: junctionId, bends: bends(points.slice(1, index + 1)) },
      { id: secondWireId, from: junctionId, to: wire.to, bends: bends(points.slice(index + 1, -1)) },
    ],
  };
}
