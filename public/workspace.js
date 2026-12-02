import { customGateId, defaultGateId, isGateId, targetForSchematic, validInputNames } from './gates.js';
import { schematicEndpoints } from './schematic.js';

const storageKey = 'stdcell-designer.workspace';
const version = 1;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasPosition(point) {
  return isRecord(point) && [point.x, point.y].every((value) => Number.isFinite(value) && Math.abs(value) <= 1e6);
}

function withoutView(schematic) {
  const { starterPortPositions, ...document } = schematic;
  return document;
}

function validDesign(gateId, schematic) {
  if (!isGateId(gateId) || !isRecord(schematic) || schematic.gateId !== gateId) return false;
  if (gateId === customGateId) {
    const { names, expected } = schematic.custom ?? {};
    if (!validInputNames(names) || !Array.isArray(expected) || expected.length !== 2 ** names.length
      || !expected.every((value) => value === null || value === 0 || value === 1)) return false;
  }

  const { devices, junctions, pinCopies, portPositions, wires } = schematic;
  if (![devices, junctions, pinCopies, wires].every(Array.isArray) || !isRecord(portPositions)) return false;
  if (!devices.every((device) => hasPosition(device) && (device.type === 'p' || device.type === 'n')
    && typeof device.id === 'string' && /^M[PN][0-9]{1,12}$/.test(device.id) && device.id[1] === device.type.toUpperCase())) return false;
  if (!junctions.every((point) => hasPosition(point) && typeof point.id === 'string' && /^junction-[0-9]{1,12}$/.test(point.id)
    && typeof point.label === 'string')) return false;
  const nodes = new Set([...targetForSchematic(schematic).inputs, 'y', 'vdd', '0']);
  if (!pinCopies.every((pin) => isRecord(pin) && typeof pin.id === 'string' && /^port:copy-[0-9]{1,12}$/.test(pin.id)
    && nodes.has(pin.node) && hasPosition(portPositions[pin.id]))) return false;

  const endpoints = schematicEndpoints({ ...schematic, starterPortPositions: undefined });
  const ids = new Set(endpoints.map(({ id }) => id));
  const ports = new Set(endpoints.filter(({ node }) => node !== undefined).map(({ id }) => id));
  if (ids.size !== endpoints.length || !Object.entries(portPositions).every(([id, point]) => ports.has(id) && hasPosition(point))) return false;
  if (!wires.every((wire) => isRecord(wire) && typeof wire.id === 'string' && /^wire-[0-9]{1,12}$/.test(wire.id)
    && ids.has(wire.from) && ids.has(wire.to) && wire.from !== wire.to
    && (wire.bends === undefined || (Array.isArray(wire.bends) && wire.bends.every(hasPosition))))) return false;
  return new Set(wires.map(({ id }) => id)).size === wires.length;
}

export function readWorkspace(storage) {
  const empty = { activeGate: defaultGateId, designs: {} };
  let data;
  try {
    const saved = (storage ?? globalThis.localStorage).getItem(storageKey);
    if (saved === null) return empty;
    data = JSON.parse(saved);
  } catch {
    return { ...empty, warning: 'The saved workspace could not be read.' };
  }
  if (!isRecord(data) || data.version !== version || !isRecord(data.designs)) {
    return { ...empty, readOnly: true, warning: 'The saved workspace format could not be opened.' };
  }

  const entries = Object.entries(data.designs);
  const valid = entries.filter(([id, schematic]) => validDesign(id, schematic));
  return {
    activeGate: isGateId(data.activeGate) ? data.activeGate : defaultGateId,
    designs: Object.fromEntries(valid.map(([id, schematic]) => [id, withoutView(schematic)])),
    warning: valid.length < entries.length ? 'Some saved designs could not be restored.' : undefined,
  };
}

export function writeWorkspace(activeGate, designs, storage) {
  const saved = Object.fromEntries([...designs].map(([id, { schematic }]) => [id, withoutView(schematic)]));
  try {
    (storage ?? globalThis.localStorage).setItem(storageKey, JSON.stringify({ version, activeGate, designs: saved }));
    return true;
  } catch {
    return false;
  }
}
