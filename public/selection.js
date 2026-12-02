import { defaultCanvasBounds } from './canvas-view.js';
import { isStarterPin, schematicEndpoints } from './schematic.js';
import { wirePoints } from './wires.js';

export function selectionBox(start, end) {
  return {
    x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
    width: Math.abs(start.x - end.x), height: Math.abs(start.y - end.y),
  };
}

export function itemsInBox(schematic, routes, box) {
  const contains = ({ x, y }) => x >= box.x && x <= box.x + box.width
    && y >= box.y && y <= box.y + box.height;
  const devices = schematic.devices.filter(({ x, y }) =>
    contains({ x: x - 40, y: y - 40 }) && contains({ x: x + 28, y: y + 40 }));
  const junctions = schematic.junctions.filter(contains);
  const wires = schematic.wires.filter(({ id }) => routes.get(id).every(contains));
  const ports = schematicEndpoints(schematic).filter((point) => point.id.startsWith('port:') && contains(point));
  return [...devices, ...junctions, ...wires, ...ports].map(({ id }) => id);
}

export function fitMoveToCanvas(schematic, ids, offset, grid, canvas = defaultCanvasBounds) {
  const right = canvas.x + canvas.width;
  const bottom = canvas.y + canvas.height;
  const moving = [
    ...schematic.devices.filter(({ id }) => ids.has(id)).map(({ x, y }) => ({
      x, y, minX: canvas.x + 60, maxX: right - 140, minY: canvas.y + 60, maxY: bottom - 60,
    })),
    ...schematicEndpoints(schematic).filter(({ id }) => ids.has(id)).map(({ x, y }) => ({
      x, y, minX: canvas.x + 20, maxX: right - 20, minY: canvas.y + 20, maxY: bottom - 20,
    })),
  ];
  const roundInward = (value, round) => round(value / grid) * grid;
  const fit = (axis, minKey, maxKey) => {
    const min = Math.max(-Infinity, ...moving.map((point) => roundInward(point[minKey] - point[axis], Math.ceil)));
    const max = Math.min(Infinity, ...moving.map((point) => roundInward(point[maxKey] - point[axis], Math.floor)));
    return Math.max(min, Math.min(max, offset[axis]));
  };
  return { x: fit('x', 'minX', 'maxX'), y: fit('y', 'minY', 'maxY') };
}

export function moveSelection(schematic, ids, offset) {
  const shift = ({ x, y }) => ({ x: x + offset.x, y: y + offset.y });
  const movePoint = (item) => ids.has(item.id) ? { ...item, ...shift(item) } : item;
  const points = new Map(schematicEndpoints(schematic).map((point) => [point.id, point]));
  const portPositions = { ...schematic.portPositions };
  for (const id of ids) {
    if (id.startsWith('port:')) portPositions[id] = shift(points.get(id));
  }

  const wires = schematic.wires.map((wire) => {
    const fromMoved = ids.has(wire.from.split('.')[0]);
    const toMoved = ids.has(wire.to.split('.')[0]);
    if (fromMoved && toMoved) {
      return wire.bends ? { ...wire, bends: wire.bends.map(shift) } : wire;
    }
    if (!ids.has(wire.id)) return wire;

    // Move the route while keeping any unselected endpoints attached.
    const bends = wire.bends?.length
      ? wire.bends
      : wirePoints(points.get(wire.from), points.get(wire.to), wire.bends)
        .slice(fromMoved ? 1 : 0, toMoved ? -1 : undefined);
    return { ...wire, bends: bends.map(shift) };
  });

  return { ...schematic, portPositions, wires, devices: schematic.devices.map(movePoint), junctions: schematic.junctions.map(movePoint) };
}

export function deleteSelection(schematic, ids) {
  const removed = new Set([...ids].filter((id) => !isStarterPin(id)));
  return {
    ...schematic,
    pinCopies: (schematic.pinCopies ?? []).filter(({ id }) => !removed.has(id)),
    portPositions: Object.fromEntries(Object.entries(schematic.portPositions ?? {}).filter(([id]) => !removed.has(id))),
    devices: schematic.devices.filter(({ id }) => !ids.has(id)),
    junctions: schematic.junctions.filter(({ id }) => !ids.has(id)),
    wires: schematic.wires.filter(({ id, from, to }) =>
      !removed.has(id) && !removed.has(from.split('.')[0]) && !removed.has(to.split('.')[0])),
  };
}
