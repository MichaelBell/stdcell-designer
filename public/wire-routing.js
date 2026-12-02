import { compactRoute, wireGrid, wirePoints } from './wires.js';
const coordinate = (value) => Math.round(value * 1000) / 1000;

function segment(from, to) {
  const axis = from.y === to.y ? 'x' : 'y';
  const fixed = axis === 'x' ? 'y' : 'x';
  return { axis, track: coordinate(from[fixed]), min: coordinate(Math.min(from[axis], to[axis])), max: coordinate(Math.max(from[axis], to[axis])) };
}

function occupiedTracks(routes) {
  const tracks = { x: new Map(), y: new Map() };
  for (const route of routes) {
    for (let index = 1; index < route.length; index += 1) {
      const { axis, track, min, max } = segment(route[index - 1], route[index]);
      if (min === max) continue;
      if (!tracks[axis].has(track)) tracks[axis].set(track, []);
      tracks[axis].get(track).push({ min, max });
    }
  }
  return tracks;
}

function segmentIsFree(from, to, tracks) {
  const { axis, track, min, max } = segment(from, to);
  return !tracks[axis].get(track)?.some((other) => Math.max(min, other.min) < Math.min(max, other.max));
}

function routeIsFree(route, tracks) {
  return route.every((point, index) => index === 0 || segmentIsFree(route[index - 1], point, tracks));
}

export function overlapsWireRoutes(route, obstacles) {
  return !routeIsFree(route, occupiedTracks(obstacles));
}

function freeTracks(start, size, occupied) {
  const first = Math.ceil((start + wireGrid) / wireGrid) * wireGrid;
  const values = [];
  for (let value = first; value <= start + size - wireGrid; value += wireGrid) {
    if (!occupied.has(value)) values.push(value);
  }
  return values;
}

function escapes(point, lanes, tracks) {
  const choices = [];
  for (const axis of ['x', 'y']) {
    const upper = lanes[axis].findIndex((lane) => lane >= point[axis]);
    const previous = upper < 0 ? lanes[axis].at(-1) : lanes[axis][upper - 1];
    for (const lane of new Set([previous, lanes[axis][upper]])) {
      if (lane === undefined) continue;
      const end = { ...point, [axis]: lane };
      if (segmentIsFree(point, end, tracks)) choices.push({ axis, point: end });
    }
  }
  return choices;
}

function nearest(lanes, location) {
  return lanes.reduce((best, lane) => best === undefined || Math.abs(lane - location) < Math.abs(best - location) ? lane : best, undefined);
}

function detour(from, to, lanes, tracks) {
  const candidates = [
    [from, { x: from.x, y: to.y }, to],
    [from, { x: to.x, y: from.y }, to],
  ];
  const row = nearest(lanes.y, (from.y + to.y) / 2);
  const column = nearest(lanes.x, (from.x + to.x) / 2);
  const ends = escapes(to, lanes, tracks);

  // Once each end can reach an unused track, the tracks can be joined without overlap.
  for (const start of escapes(from, lanes, tracks)) {
    for (const end of ends) {
      const a = start.point;
      const b = end.point;
      if (start.axis !== end.axis) {
        const corner = start.axis === 'x' ? { x: a.x, y: b.y } : { x: b.x, y: a.y };
        candidates.push([from, a, corner, b, to]);
      } else if (start.axis === 'x' && row !== undefined) {
        candidates.push([from, a, { x: a.x, y: row }, { x: b.x, y: row }, b, to]);
      } else if (start.axis === 'y' && column !== undefined) {
        candidates.push([from, a, { x: column, y: a.y }, { x: column, y: b.y }, b, to]);
      }
    }
  }

  let best;
  let bestCost = Infinity;
  for (const candidate of candidates) {
    const route = compactRoute(candidate);
    if (!routeIsFree(route, tracks)) continue;
    const length = route.slice(1).reduce((total, point, index) =>
      total + Math.abs(point.x - route[index].x) + Math.abs(point.y - route[index].y), 0);
    const cost = length + 12 * route.length;
    if (cost < bestCost) {
      best = route;
      bestCost = cost;
    }
  }
  return best;
}

export function findWireRoute(from, to, obstacles, board) {
  const tracks = occupiedTracks(obstacles);
  const preferred = wirePoints(from, to);
  if (routeIsFree(preferred, tracks)) return { points: preferred };

  const lanes = {
    x: freeTracks(board.x, board.width, tracks.y),
    y: freeTracks(board.y, board.height, tracks.x),
  };
  const fromLead = preferred[1];
  const toLead = preferred.at(-2);
  const keepLeads = segmentIsFree(from, fromLead, tracks) && segmentIsFree(toLead, to, tracks);
  const ledRoute = keepLeads && detour(fromLead, toLead, lanes, tracks);
  const points = ledRoute ? compactRoute([from, ...ledRoute, to]) : detour(from, to, lanes, tracks);
  return points ? { points, bends: points.slice(1, -1).map(({ x, y }) => ({ x, y })) } : null;
}
