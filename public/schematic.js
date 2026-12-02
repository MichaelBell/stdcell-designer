import { newCustomTable, targetForSchematic } from './gates.js';

const fixedPorts = [
  { id: 'port:y', label: 'Y', node: 'y', direction: 'left', x: 520, y: 200 },
  { id: 'port:vdd', label: 'VDD', node: 'vdd', direction: 'down', x: 280, y: 40 },
  { id: 'port:gnd', label: 'GND', node: '0', direction: 'up', x: 280, y: 360 },
];

export function isStarterPin(id) {
  return id.startsWith('port:') && !id.startsWith('port:copy-');
}

function schematicPorts(schematic) {
  const { starterPortPositions = {}, portPositions = {}, pinCopies = [] } = schematic;
  const { inputs, inputLabels } = targetForSchematic(schematic);
  const inputPorts = inputs.map((node, index) => ({
    id: `port:${node}`, label: inputLabels?.[node] ?? node.toUpperCase(), node, direction: 'right', x: 40,
    y: 200 + (inputs.length > 2 ? 60 : 120) * (index - (inputs.length - 1) / 2),
  }));
  const starters = [...inputPorts, ...fixedPorts];
  const copies = pinCopies.map(({ id, node }) => ({ ...starters.find((port) => port.node === node), id }));
  return [...starters, ...copies].map((port) => ({ ...port, ...starterPortPositions[port.id], ...portPositions[port.id] }));
}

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

export function schematicEndpoints(schematic) {
  const { devices, junctions = [] } = schematic;
  return [...schematicPorts(schematic), ...devices.flatMap(deviceTerminals), ...junctions];
}

export function withCustomInputNames(schematic, names) {
  const { custom } = schematic;
  if (custom.names.length === names.length) return { ...schematic, custom: { ...custom, names } };

  const next = { ...schematic, custom: newCustomTable(names) };
  const inputs = targetForSchematic(next).inputs;
  const removedNodes = targetForSchematic(schematic).inputs.filter((node) => !inputs.includes(node));
  const removed = new Set(schematicPorts(schematic).filter(({ node }) => removedNodes.includes(node)).map(({ id }) => id));
  return {
    ...next,
    pinCopies: schematic.pinCopies.filter(({ id }) => !removed.has(id)),
    portPositions: Object.fromEntries(Object.entries(schematic.portPositions).filter(([id]) => !removed.has(id))),
    wires: schematic.wires.filter(({ from, to }) => !removed.has(from) && !removed.has(to)),
  };
}

export function connectedNets(endpoints, wires) {
  const neighbors = new Map(endpoints.map(({ id }) => [id, []]));
  for (const { from, to } of wires) {
    neighbors.get(from).push(to);
    neighbors.get(to).push(from);
  }

  // Aliases join the electrical nets without adding drawable wire edges.
  const nodeByPort = new Map();
  const portsByNode = new Map();
  for (const { id, node } of endpoints) {
    if (node === undefined) continue;
    nodeByPort.set(id, node);
    if (!portsByNode.has(node)) portsByNode.set(node, []);
    portsByNode.get(node).push(id);
  }

  const visited = new Set();
  const nets = [];
  for (const { id } of endpoints) {
    if (visited.has(id)) continue;
    const connected = [id];
    visited.add(id);
    for (const endpoint of connected) {
      const node = nodeByPort.get(endpoint);
      const aliases = portsByNode.get(node) ?? [];
      portsByNode.delete(node);
      for (const neighbor of [...neighbors.get(endpoint), ...aliases]) {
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
  const target = targetForSchematic(schematic);
  const spiceInput = (node) => target.inputLabels?.[node] ? `in_${target.inputLabels[node].toLowerCase()}` : node;
  const ports = schematicPorts(schematic);
  const starters = ports.filter(({ id }) => isStarterPin(id));
  const requiredPorts = starters.filter(({ node }) => node === 'y' || target.inputs.includes(node));
  const terminals = [...requiredPorts, ...devices.flatMap(deviceTerminals)];
  const { nets } = connectedNets(schematicEndpoints(schematic), wires);
  const junctionIds = new Set((schematic.junctions ?? []).map(({ id }) => id));
  const nodeByPort = new Map(ports.map(({ id, node }) => [id, node]));
  const connectedTerminals = new Set(nets.flatMap((net) => {
    const terminalsOnNet = net.filter((id) => !junctionIds.has(id));
    const distinctTerminals = new Set(terminalsOnNet.map((id) => nodeByPort.get(id) ?? id));
    return distinctTerminals.size > 1 ? terminalsOnNet : [];
  }));
  const issues = [];
  if (devices.length === 0) {
    issues.push({ message: 'Place a transistor to start the circuit.', endpoints: [] });
  }
  for (const { id, label, node } of terminals) {
    if (!connectedTerminals.has(id)) {
      const endpoints = node === undefined ? [id] : ports.filter((port) => port.node === node).map((port) => port.id);
      issues.push({ message: `Connect ${label}.`, endpoints });
    }
  }

  const nodes = new Map();
  let outputAlias;
  for (const connected of nets) {
    const drivers = starters.filter((port) => port.node !== 'y' && connected.includes(port.id));
    const drivenNode = drivers[0]?.node;
    const hasOutput = connected.includes('port:y');
    if (drivers.length > 1) {
      issues.push({
        message: `Separate ${drivers.map(({ label }) => label).join(', ')}. They are wired together.`,
        endpoints: ports.filter(({ node }) => drivers.some((driver) => driver.node === node)).map(({ id }) => id),
      });
    }
    if (hasOutput && drivenNode !== undefined) outputAlias = spiceInput(drivenNode);
    const node = drivenNode !== undefined ? spiceInput(drivenNode) : hasOutput ? 'y' : `net_${connected[0].replace('.', '_').toLowerCase()}`;
    for (const endpoint of connected) nodes.set(endpoint, node);
  }

  if (issues.length) return { issues, circuit: null };
  return {
    issues,
    wireNodes: new Map(wires.map(({ id, from }) => [id, nodes.get(from)])),
    circuit: {
      title: target.title,
      inputs: target.inputs.map(spiceInput),
      truthTable: target.truthTable.map(({ inputs, expected }) => ({
        inputs: Object.fromEntries(Object.entries(inputs).map(([id, value]) => [spiceInput(id), value])), expected,
      })),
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
