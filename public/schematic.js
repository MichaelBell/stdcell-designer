import { inverter } from './inverter.js';

export const ports = [
  { id: 'port:a', label: 'A', node: 'a', direction: 'right', x: 40, y: 200 },
  { id: 'port:y', label: 'Y', node: 'y', direction: 'left', x: 520, y: 200 },
  { id: 'port:vdd', label: 'VDD', node: 'vdd', direction: 'down', x: 280, y: 40 },
  { id: 'port:gnd', label: 'GND', node: '0', direction: 'up', x: 280, y: 360 },
];

export const deviceTypes = {
  p: { label: 'pMOS', prefix: 'MP', bulk: 'vdd', bulkLabel: 'VDD', model: 'pch', width: '2u', sourceSign: -1 },
  n: { label: 'nMOS', prefix: 'MN', bulk: '0', bulkLabel: 'GND', model: 'nch', width: '1u', sourceSign: 1 },
};

export function deviceTerminals(device) {
  const { id, type, x, y } = device;
  const { sourceSign } = deviceTypes[type];
  return [
    { id: `${id}.gate`, label: `${id} gate`, direction: 'left', x: x - 40, y },
    { id: `${id}.drain`, label: `${id} drain`, direction: sourceSign < 0 ? 'down' : 'up', x: x + 20, y: y - 40 * sourceSign },
    { id: `${id}.source`, label: `${id} source`, direction: sourceSign < 0 ? 'up' : 'down', x: x + 20, y: y + 40 * sourceSign },
  ];
}

export function schematicEndpoints({ devices, junctions = [], portPositions = {} }) {
  return [
    ...ports.map((port) => ({ ...port, ...portPositions[port.id] })),
    ...devices.flatMap(deviceTerminals),
    ...junctions,
  ];
}

export function connectedNets(endpoints, wires) {
  const neighbors = new Map(endpoints.map(({ id }) => [id, []]));
  for (const { from, to } of wires) {
    neighbors.get(from).push(to);
    neighbors.get(to).push(from);
  }

  const visited = new Set();
  const nets = [];
  for (const { id } of endpoints) {
    if (visited.has(id)) continue;
    const connected = [id];
    visited.add(id);
    for (const endpoint of connected) {
      for (const neighbor of neighbors.get(endpoint)) {
        if (visited.has(neighbor)) continue;
        visited.add(neighbor);
        connected.push(neighbor);
      }
    }
    nets.push(connected);
  }
  return { neighbors, nets };
}

export function compileSchematic(schematic) {
  const { devices, wires } = schematic;
  const terminals = [...ports.slice(0, 2), ...devices.flatMap(deviceTerminals)];
  const { nets } = connectedNets(schematicEndpoints(schematic), wires);
  const junctionIds = new Set((schematic.junctions ?? []).map(({ id }) => id));
  const connectedTerminals = new Set(nets.flatMap((net) => {
    const terminalsOnNet = net.filter((id) => !junctionIds.has(id));
    return terminalsOnNet.length > 1 ? terminalsOnNet : [];
  }));
  const issues = [];
  if (devices.length === 0) {
    issues.push({ message: 'Place a transistor to start the circuit.', endpoints: [] });
  }
  for (const { id, label } of terminals) {
    if (!connectedTerminals.has(id)) {
      issues.push({ message: `Connect ${label}.`, endpoints: [id] });
    }
  }

  const nodes = new Map();
  let outputAlias;
  for (const connected of nets) {
    const drivers = ports.filter((port) => port.node !== 'y' && connected.includes(port.id));
    const drivenNode = drivers[0]?.node;
    const hasOutput = connected.includes('port:y');
    if (drivers.length > 1) {
      issues.push({
        message: `Separate ${drivers.map(({ label }) => label).join(', ')}. They are wired together.`,
        endpoints: drivers.map(({ id: portId }) => portId),
      });
    }
    if (hasOutput) outputAlias = drivenNode;
    const node = drivenNode ?? (hasOutput ? 'y' : `net_${connected[0].replace('.', '_').toLowerCase()}`);
    for (const endpoint of connected) nodes.set(endpoint, node);
  }

  if (issues.length) return { issues, circuit: null };
  return {
    issues,
    wireNodes: new Map(wires.map(({ id, from }) => [id, nodes.get(from)])),
    circuit: {
      title: inverter.title,
      inputs: inverter.inputs,
      truthTable: inverter.truthTable,
      outputAlias,
      devices: devices.map(({ id, type }) => {
        const { bulk, model, width } = deviceTypes[type];
        return {
          id, model, width, bulk,
          drain: nodes.get(`${id}.drain`),
          gate: nodes.get(`${id}.gate`),
          source: nodes.get(`${id}.source`),
        };
      }),
    },
  };
}
