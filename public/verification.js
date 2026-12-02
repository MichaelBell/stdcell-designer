import { connectedNets } from './schematic.js';

const supplyVoltage = 1.8;
const contentionCurrentAmps = 1e-6;
export const lowThreshold = 0.3 * supplyVoltage;
export const highThreshold = 0.7 * supplyVoltage;
export const biasResistanceMegohms = 100;

export function testbench(circuit, inputs, biasRail, probeNode = 'y') {
  const sources = circuit.inputs.map((name) => `VIN_${name} ${name} 0 DC ${inputs[name] * supplyVoltage}`);
  // MOSFET terminals are emitted in drain, gate, source, bulk order.
  const mosfets = circuit.devices.map(({ id, drain, gate, source, bulk, model, width }) =>
    `${id} ${drain} ${gate} ${source} ${bulk} ${model} W=${width} L=1u`,
  );

  return [
    circuit.title,
    `VSUPPLY vdd 0 DC ${supplyVoltage}`,
    ...sources,
    // Preserve the Y measurement node when the schematic connects it to a driven port.
    ...(circuit.outputAlias ? [`VOUT y ${circuit.outputAlias} DC 0`] : []),
    ...mosfets,
    ...(biasRail ? [`RPROBE ${probeNode} ${biasRail} ${biasResistanceMegohms}meg`] : []),
    '.model nch NMOS (LEVEL=1 VTO=0.45 KP=120u)',
    '.model pch PMOS (LEVEL=1 VTO=-0.45 KP=60u)',
    '.end',
    '',
  ].join('\n');
}

function classifyVoltage(voltage) {
  if (voltage <= lowThreshold) return 0;
  if (voltage >= highThreshold) return 1;
  return null;
}

function findContendedNodes(circuit, nodes, drivenNodes, { voltages, drainCurrents }) {
  // The unloaded circuit has only MOSFETs and ideal drivers. Ignore leakage and use
  // the remaining drain-to-source currents to find paths between opposing drivers.
  const branches = circuit.devices
    .filter(({ id, drain, source }) => drain !== source && Math.abs(drainCurrents[id]) >= contentionCurrentAmps)
    .map(({ drain, source }) => ({ from: drain, to: source }));
  if (circuit.outputAlias) branches.push({ from: 'y', to: circuit.outputAlias });

  const { nets } = connectedNets(nodes.map((id) => ({ id })), branches);
  return new Set(nets.flatMap((net) => {
    const driverLevels = net.filter((node) => drivenNodes.has(node)).map((node) => classifyVoltage(voltages[node]));
    return driverLevels.includes(0) && driverLevels.includes(1) ? net : [];
  }));
}

export function verifyCircuit(spice, circuit) {
  const drivenNodes = new Set(['0', 'vdd', ...circuit.inputs]);
  const deviceNodes = circuit.devices.flatMap(({ drain, gate, source, bulk }) => [drain, gate, source, bulk]);
  const nodes = [...new Set(['y', ...drivenNodes, ...deviceNodes, circuit.outputAlias ?? 'y'])];
  const devices = circuit.devices.map(({ id }) => id);
  return circuit.truthTable.map((row) => {
    const unloaded = spice.operatingPoint(testbench(circuit, row.inputs), nodes, devices);
    const contendedNodes = findContendedNodes(circuit, nodes, drivenNodes, unloaded);
    const conflict = contendedNodes.has('y');
    const probe = (node, rail) => spice.operatingPoint(testbench(circuit, row.inputs, rail, node), [node]);
    const pulledLow = probe('y', '0');
    const pulledHigh = probe('y', 'vdd');

    const voltage = unloaded.voltages.y;
    const biasVoltages = { low: pulledLow.voltages.y, high: pulledHigh.voltages.y };
    const unloadedLogic = classifyVoltage(voltage);
    const biasSensitive = classifyVoltage(biasVoltages.low) !== unloadedLogic
      || classifyVoltage(biasVoltages.high) !== unloadedLogic;
    const logic = conflict || biasSensitive ? null : unloadedLogic;
    const outcome = logic === null ? 'indeterminate' : logic === row.expected ? 'pass' : 'fail';
    const nodeLevels = Object.fromEntries(nodes.map((node) => {
      if (node === 'y') return [node, { voltage, logic, conflict }];
      const nodeVoltage = unloaded.voltages[node];
      const contended = contendedNodes.has(node);
      let nodeLogic = contended ? null : classifyVoltage(nodeVoltage);
      // Probe one node at a time so the weak bias cannot shift other floating nets directly.
      if (nodeLogic !== null && !drivenNodes.has(node)) {
        const low = probe(node, '0').voltages[node];
        const high = probe(node, 'vdd').voltages[node];
        if (classifyVoltage(low) !== nodeLogic || classifyVoltage(high) !== nodeLogic) nodeLogic = null;
      }
      return [node, { voltage: nodeVoltage, logic: nodeLogic, conflict: contended }];
    }));

    return {
      ...row,
      voltage,
      biasVoltages,
      logic,
      outcome,
      conflict,
      biasSensitive,
      nodeLevels,
      log: `Unloaded\n${unloaded.log}\n\nWeak pull to GND\n${pulledLow.log}\n\nWeak pull to VDD\n${pulledHigh.log}`,
    };
  });
}
