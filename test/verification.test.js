import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { inverter } from '../public/inverter.js';
import { createNgspice } from '../public/ngspice.js';
import { compileSchematic, schematicEndpoints } from '../public/schematic.js';
import { deleteSelection, fitMoveToCanvas, itemsInBox, moveSelection, selectionBox } from '../public/selection.js';
import { highThreshold, lowThreshold, verifyCircuit } from '../public/verification.js';
import { splitWire, wirePoints } from '../public/wires.js';

const wasm = await readFile(new URL('../public/vendor/ngspice/spice.wasm', import.meta.url));
const spice = await createNgspice(wasm);

const nand = {
  title: 'CMOS NAND',
  inputs: ['a', 'b'],
  devices: [
    { id: 'MP1', drain: 'y', gate: 'a', source: 'vdd', bulk: 'vdd', model: 'pch', width: '2u' },
    { id: 'MP2', drain: 'y', gate: 'b', source: 'vdd', bulk: 'vdd', model: 'pch', width: '2u' },
    { id: 'MN1', drain: 'y', gate: 'a', source: 'stack', bulk: '0', model: 'nch', width: '1u' },
    { id: 'MN2', drain: 'stack', gate: 'b', source: '0', bulk: '0', model: 'nch', width: '1u' },
  ],
  truthTable: [
    { inputs: { a: 0, b: 0 }, expected: 1 },
    { inputs: { a: 0, b: 1 }, expected: 1 },
    { inputs: { a: 1, b: 0 }, expected: 1 },
    { inputs: { a: 1, b: 1 }, expected: 0 },
  ],
};

const wiredInverter = {
  devices: [
    { id: 'MP1', type: 'p', x: 260, y: 120 },
    { id: 'MN1', type: 'n', x: 260, y: 280 },
  ],
  wires: [
    ['port:a', 'MP1.gate'], ['MP1.gate', 'MN1.gate'],
    ['port:y', 'MP1.drain'], ['MP1.drain', 'MN1.drain'],
    ['port:vdd', 'MP1.source'], ['port:gnd', 'MN1.source'],
  ].map(([from, to]) => ({ from, to })),
};

test('CMOS inverter passes both rows with and without bias', () => {
  const rows = verifyCircuit(spice, inverter);
  assert.deepEqual(rows.map(({ outcome }) => outcome), ['pass', 'pass']);
  assert.deepEqual(rows.map(({ logic }) => logic), [1, 0]);
});

test('CMOS NAND passes all four rows with and without bias', () => {
  const rows = verifyCircuit(spice, nand);
  assert.deepEqual(rows.map(({ outcome }) => outcome), ['pass', 'pass', 'pass', 'pass']);
  assert.deepEqual(rows.map(({ logic }) => logic), [1, 1, 1, 0]);
});

test('an incorrect expected NAND row is a definite mismatch', () => {
  const truthTable = nand.truthTable.map((row, index) => index === 3 ? { ...row, expected: 1 } : row);
  const rows = verifyCircuit(spice, { ...nand, truthTable });
  assert.deepEqual(rows.map(({ outcome }) => outcome), ['pass', 'pass', 'pass', 'fail']);
  assert.equal(rows[3].logic, 0);
});

test('a floating output is indeterminate even when its unloaded voltage looks correct', () => {
  const [row] = verifyCircuit(spice, {
    ...inverter,
    title: 'Off nMOS with floating drain',
    devices: inverter.devices.filter(({ id }) => id === 'MN'),
    truthTable: [{ inputs: { a: 0 }, expected: 0 }],
  });

  assert.ok(row.voltage <= lowThreshold, `Unloaded voltage: ${row.voltage} V`);
  assert.ok(row.biasVoltages.low <= lowThreshold, `Pulled-low voltage: ${row.biasVoltages.low} V`);
  assert.ok(row.biasVoltages.high >= highThreshold, `Pulled-high voltage: ${row.biasVoltages.high} V`);
  assert.equal(row.logic, null);
  assert.equal(row.outcome, 'indeterminate');
  assert.equal(row.biasSensitive, true);
  console.log(`Floating output: ${row.voltage} V unloaded, ${row.biasVoltages.low} V pulled low, ${row.biasVoltages.high} V pulled high.`);
});

test('six drawn wires compile to an inverter that passes both truth-table rows', () => {
  const { circuit, issues } = compileSchematic(wiredInverter);
  assert.deepEqual(issues, []);
  assert.deepEqual(circuit.devices.map(({ drain, gate, source, bulk }) => [drain, gate, source, bulk]), [
    ['y', 'a', 'vdd', 'vdd'], ['y', 'a', '0', '0'],
  ]);
  assert.deepEqual(verifyCircuit(spice, circuit).map(({ outcome }) => outcome), ['pass', 'pass']);
});

test('an open terminal and a transitive short report the affected endpoints', () => {
  const open = compileSchematic({ ...wiredInverter, wires: wiredInverter.wires.slice(0, -1) });
  assert.equal(open.circuit, null);
  assert.deepEqual(open.issues, [{ message: 'Connect MN1 source.', endpoints: ['MN1.source'] }]);

  const wires = [...wiredInverter.wires, { from: 'MN1.gate', to: 'port:vdd' }];
  const shorted = compileSchematic({ ...wiredInverter, wires });
  assert.equal(shorted.circuit, null);
  assert.deepEqual(shorted.issues[0].endpoints, ['port:a', 'port:vdd']);
});

test('an inverter with a grounded output has a conflict only while pMOS is on', () => {
  const wires = [...wiredInverter.wires, { from: 'port:y', to: 'port:gnd' }];
  const { circuit, issues } = compileSchematic({ ...wiredInverter, wires });
  assert.deepEqual(issues, []);
  assert.deepEqual(verifyCircuit(spice, circuit).map(({ outcome }) => outcome), ['indeterminate', 'pass']);
});

test('a grounded pMOS drain is a conflict at A = 0 even though Y measures zero volts', () => {
  const { circuit, issues, wireNodes } = compileSchematic({
    devices: [wiredInverter.devices[0]],
    wires: [
      ['port:a', 'MP1.gate'], ['port:vdd', 'MP1.source'],
      ['MP1.drain', 'port:y'], ['MP1.drain', 'port:gnd'],
    ].map(([from, to], index) => ({ id: `wire-${index + 1}`, from, to })),
  });
  assert.deepEqual(issues, []);
  const [on, off] = verifyCircuit(spice, circuit);
  assert.equal(on.voltage, 0);
  assert.equal(on.conflict, true);
  assert.equal(on.logic, null);
  assert.equal(on.nodeLevels[wireNodes.get('wire-3')].conflict, true);
  assert.equal(on.nodeLevels[wireNodes.get('wire-4')].logic, null);
  assert.equal(on.nodeLevels[wireNodes.get('wire-1')].logic, 0);
  assert.equal(off.conflict, false);
  assert.equal(off.logic, 0);
  assert.equal(off.nodeLevels[wireNodes.get('wire-3')].logic, 0);
});

test('a junction branches the clicked wire while an overlapping wire stays separate', () => {
  const [input, , ...otherWires] = wiredInverter.wires;
  const terminals = schematicEndpoints(wiredInverter);
  const from = terminals.find(({ id }) => id === input.from);
  const to = terminals.find(({ id }) => id === input.to);
  const { junction, wires } = splitWire({
    wire: { ...input, id: 'wire-1' }, points: wirePoints(from, to), position: { x: 134, y: 160 },
    junctionId: 'junction-1', secondWireId: 'wire-2',
  });
  assert.deepEqual({ x: junction.x, y: junction.y }, { x: 130, y: 160 });
  assert.deepEqual(wires.map(({ from: start, to: end }) => [start, end]), [
    ['port:a', 'junction-1'], ['junction-1', 'MP1.gate'],
  ]);

  // The ground route crosses the new junction's coordinates without sharing its endpoint ID.
  const crossing = [{ x: 280, y: 160 }, { x: 80, y: 160 }, { x: 80, y: 320 }];
  const { circuit, issues } = compileSchematic({
    ...wiredInverter,
    junctions: [junction],
    wires: [
      ...wires, { from: 'junction-1', to: 'MN1.gate' },
      ...otherWires.map((wire) => wire.from === 'port:gnd' ? { ...wire, bends: crossing } : wire),
    ],
  });
  assert.deepEqual(issues, []);
  assert.deepEqual(verifyCircuit(spice, circuit).map(({ outcome }) => outcome), ['pass', 'pass']);
});

test('a device terminal wired only to a dangling junction is still open', () => {
  const { circuit, issues } = compileSchematic({
    ...wiredInverter,
    junctions: [{ id: 'junction-1', label: 'Junction 1', x: 280, y: 340 }],
    wires: [...wiredInverter.wires.slice(0, -1), { from: 'junction-1', to: 'MN1.source' }],
  });
  assert.equal(circuit, null);
  assert.deepEqual(issues, [{ message: 'Connect MN1 source.', endpoints: ['MN1.source'] }]);
});

test('box selection includes enclosed devices and complete wire routes', () => {
  const schematic = {
    ...wiredInverter,
    junctions: [],
    wires: wiredInverter.wires.map((wire, index) => ({ ...wire, id: `wire-${index + 1}` })),
  };
  const points = new Map(schematicEndpoints(schematic).map((point) => [point.id, point]));
  const routes = new Map(schematic.wires.map(({ id, from, to }) => [id, wirePoints(points.get(from), points.get(to))]));
  const box = selectionBox({ x: 360, y: 340 }, { x: 180, y: 60 });
  assert.deepEqual(itemsInBox(schematic, routes, box), ['MP1', 'MN1', 'wire-2', 'wire-4']);
});

test('moving a mixed selection keeps external wire endpoints attached', () => {
  const schematic = {
    ...wiredInverter,
    junctions: [],
    portPositions: {},
    wires: wiredInverter.wires.map((wire, index) => ({ ...wire, id: `wire-${index + 1}` })),
  };
  const moved = moveSelection(schematic, new Set(['MP1', 'MN1', 'wire-1']), { x: 40, y: 20 });
  assert.deepEqual(moved.devices.map(({ x, y }) => ({ x, y })), [{ x: 300, y: 140 }, { x: 300, y: 300 }]);
  assert.deepEqual(moved.wires[0].bends[0], { x: 80, y: 220 });
  assert.deepEqual(schematicEndpoints(moved).find(({ id }) => id === 'port:a'), schematicEndpoints(schematic)[0]);
  assert.equal(schematic.wires[0].bends, undefined);
  const { circuit, issues } = compileSchematic(moved);
  assert.deepEqual(issues, []);
  assert.deepEqual(verifyCircuit(spice, circuit).map(({ outcome }) => outcome), ['pass', 'pass']);

  const deleted = deleteSelection(moved, new Set(['MP1', 'wire-6']));
  assert.deepEqual(deleted.devices.map(({ id }) => id), ['MN1']);
  assert.deepEqual(deleted.wires, []);
  assert.equal(moved.wires.length, 6);
});

test('a tall wired selection keeps moving sideways when its vertical movement reaches the canvas edge', () => {
  const schematic = {
    devices: [{ id: 'MP1', type: 'p', x: 260, y: 100 }, { id: 'MN1', type: 'n', x: 260, y: 300 }],
    junctions: [],
    wires: [{ id: 'wire-1', from: 'MP1.drain', to: 'MN1.drain' }],
  };
  const selected = new Set(['MP1', 'MN1', 'wire-1']);
  const offset = fitMoveToCanvas(schematic, selected, { x: 40, y: 80 }, 20);
  assert.deepEqual(offset, { x: 40, y: 40 });
  const moved = moveSelection(schematic, selected, offset);
  assert.deepEqual(moved.devices.map(({ x, y }) => ({ x, y })), [{ x: 300, y: 140 }, { x: 300, y: 340 }]);
  assert.deepEqual(moved.wires, schematic.wires);
});

test('wire levels use the simulated input, output and rails for each truth-table row', () => {
  const schematic = {
    ...wiredInverter,
    wires: wiredInverter.wires.map((wire, index) => ({ ...wire, id: `wire-${index + 1}` })),
  };
  const { circuit, wireNodes } = compileSchematic(schematic);
  assert.deepEqual([...wireNodes.values()], ['a', 'a', 'y', 'y', 'vdd', '0']);
  const rows = verifyCircuit(spice, circuit);
  const wireLogic = rows.map(({ nodeLevels }) => [...wireNodes.values()].map((node) => nodeLevels[node].logic));
  assert.deepEqual(wireLogic, [[0, 0, 1, 1, 1, 0], [1, 1, 0, 0, 1, 0]]);
});

test('an internal floating net and a contended output have indeterminate wire levels', () => {
  const nandRows = verifyCircuit(spice, nand);
  assert.equal(nandRows[0].nodeLevels.stack.logic, null);
  assert.equal(nandRows[1].nodeLevels.stack.logic, 0);

  const devices = inverter.devices.map((device) => device.id === 'MP' ? { ...device, gate: '0' } : device);
  const [, contended] = verifyCircuit(spice, { ...inverter, devices });
  assert.ok(contended.nodeLevels.y.voltage > lowThreshold && contended.nodeLevels.y.voltage < highThreshold);
  assert.equal(contended.nodeLevels.y.logic, null);
  assert.equal(contended.conflict, true);
});
