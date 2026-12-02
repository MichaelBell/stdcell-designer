import { isStarterPin, schematicEndpoints } from './schematic.js';

export const defaultCanvasBounds = { x: 0, y: 0, width: 560, height: 400 };

function drawingBounds(schematic, routes) {
  const devices = schematic.devices.map(({ x, y }) => ({ left: x - 40, top: y - 40, right: x + 140, bottom: y + 40 }));
  const ports = schematicEndpoints(schematic).filter(({ id }) => schematic.portPositions?.[id]).map(({ x, y, label }) => ({
    left: x - 20, top: y - 35, right: x + (label.length > 3 ? label.length * 9 : 20), bottom: y + 32,
  }));
  const junctions = (schematic.junctions ?? []).map(({ x, y }) => ({ left: x - 11, top: y - 11, right: x + 11, bottom: y + 11 }));
  const wireSegments = Array.from(routes.values()).flatMap((points) => points.slice(1).map(({ x, y }, index) => ({
    left: Math.min(x, points[index].x), top: Math.min(y, points[index].y),
    right: Math.max(x, points[index].x), bottom: Math.max(y, points[index].y),
  })));
  return [...devices, ...ports, ...junctions, ...wireSegments];
}

export function fitCanvas(schematic, routes, viewport) {
  const bounds = drawingBounds(schematic, routes);
  const padding = 12;
  const left = Math.min(Infinity, ...bounds.map((item) => item.left - padding));
  const top = Math.min(Infinity, ...bounds.map((item) => item.top - padding));
  const right = Math.max(-Infinity, ...bounds.map((item) => item.right + padding));
  const bottom = Math.max(-Infinity, ...bounds.map((item) => item.bottom + padding));

  // Keep one drawing unit per CSS pixel until the circuit exceeds the available space.
  const scale = Math.max(1, (right - left) / viewport.width, (bottom - top) / viewport.height);
  const width = viewport.width * scale;
  const height = viewport.height * scale;
  const x = Math.max(right - width, Math.min(left, (defaultCanvasBounds.width - width) / 2));
  const y = Math.max(bottom - height, Math.min(top, (defaultCanvasBounds.height - height) / 2));
  return { x, y, width, height };
}

export function starterPortPositions(schematic, routes, board, grid) {
  const ports = schematicEndpoints({ ...schematic, starterPortPositions: {} })
    .filter(({ id }) => isStarterPin(id) && !schematic.portPositions?.[id]);
  const bounds = drawingBounds(schematic, routes);
  const result = {};
  const inset = 36;
  const gridWithin = (value, low, high) => Math.min(Math.floor(high / grid) * grid,
    Math.max(Math.ceil(low / grid) * grid, Math.round(value / grid) * grid));

  for (const port of ports) {
    const { id, direction } = port;
    const onSide = direction === 'right' || direction === 'left';
    const axis = onSide ? 'y' : 'x';
    const low = board[axis] + inset;
    const high = board[axis] + (onSide ? board.height : board.width) - inset;
    const preferred = gridWithin(port[axis], low, high);
    const nearStart = direction === 'right' || direction === 'down';
    const edge = onSide ? board.x : board.y;
    const size = onSide ? board.width : board.height;
    const fixed = nearStart ? Math.ceil((edge + inset) / grid) * grid : Math.floor((edge + size - inset) / grid) * grid;

    const position = (along) => onSide ? { x: fixed, y: along } : { x: along, y: fixed };
    const clear = ({ x, y }) => bounds.every((item) => x + 16 < item.left || x - 16 > item.right
      || y + 16 < item.top || y - 16 > item.bottom);
    let best;
    for (let distance = 0; distance <= high - low; distance += grid) {
      const candidate = [preferred - distance, preferred + distance].find((along) => along >= low && along <= high && clear(position(along)));
      if (candidate !== undefined) {
        best = position(candidate);
        break;
      }
    }
    if (!best) {
      const previous = schematic.starterPortPositions?.[id] ?? port;
      const fits = previous.x >= board.x + inset && previous.x <= board.x + board.width - inset
        && previous.y >= board.y + inset && previous.y <= board.y + board.height - inset;
      best = fits && clear(previous) ? { x: previous.x, y: previous.y } : position(preferred);
    }
    result[id] = best;
    bounds.push({ left: best.x - 16, top: best.y - 16, right: best.x + 16, bottom: best.y + 16 });
  }
  return result;
}
