import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fitCanvas, starterPortPositions } from '../public/canvas-view.js';
import { gatePresets, newCustomTable, targetForSchematic, validInputNames } from '../public/gates.js';
import { inverter } from '../public/inverter.js';
import { createNgspice } from '../public/ngspice.js';
import { compileSchematic, schematicEndpoints, withCustomInputNames } from '../public/schematic.js';
import { deleteSelection, fitMoveToCanvas, itemsInBox, moveSelection, selectionBox } from '../public/selection.js';
import { highThreshold, lowThreshold, verifyCircuit } from '../public/verification.js';
import { findWireRoute, overlapsWireRoutes } from '../public/wire-routing.js';
import { moveWireSegment, segmentAt, snapWirePoint, splitWire, wireGrid, wirePoints, wireSegmentTrack } from '../public/wires.js';
import { readWorkspace, writeWorkspace } from '../public/workspace.js';

const wasm = await readFile(new URL('../public/vendor/ngspice/spice.wasm', import.meta.url));
const spice = await createNgspice(wasm);

const nand = {
  ...gatePresets.nand,
  devices: [
    { id: 'MP1', drain: 'y', gate: 'a', source: 'vdd', bulk: 'vdd', model: 'pch', width: '2u' },
    { id: 'MP2', drain: 'y', gate: 'b', source: 'vdd', bulk: 'vdd', model: 'pch', width: '2u' },
    { id: 'MN1', drain: 'y', gate: 'a', source: 'stack', bulk: '0', model: 'nch', width: '1u' },
    { id: 'MN2', drain: 'stack', gate: 'b', source: '0', bulk: '0', model: 'nch', width: '1u' },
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

test('the NAND target compiles the drawn A and B nets and verifies all four rows', () => {
  const schematic = {
    gateId: 'nand',
    devices: nand.devices.map(({ id, model }) => ({ id, type: model === 'pch' ? 'p' : 'n', x: 0, y: 0 })),
    wires: [
      ['port:a', 'MP1.gate'], ['port:a', 'MN1.gate'], ['port:b', 'MP2.gate'], ['port:b', 'MN2.gate'],
      ['port:vdd', 'MP1.source'], ['port:vdd', 'MP2.source'],
      ['port:y', 'MP1.drain'], ['port:y', 'MP2.drain'], ['port:y', 'MN1.drain'],
      ['MN1.source', 'MN2.drain'], ['port:gnd', 'MN2.source'],
    ].map(([from, to], index) => ({ id: `wire-${index + 1}`, from, to })),
  };
  const { circuit, issues, wireNodes } = compileSchematic(schematic);
  assert.deepEqual(issues, []);
  assert.deepEqual(circuit.inputs, ['a', 'b']);
  assert.equal(wireNodes.get('wire-3'), 'b');
  const rows = verifyCircuit(spice, circuit);
  assert.deepEqual(rows.map(({ outcome }) => outcome), ['pass', 'pass', 'pass', 'pass']);
  assert.deepEqual(rows.map(({ nodeLevels }) => nodeLevels.b.logic), [0, 1, 0, 1]);

  const disconnected = compileSchematic({ ...schematic, wires: schematic.wires.filter(({ from }) => from !== 'port:b') });
  assert.equal(disconnected.circuit, null);
  assert.ok(disconnected.issues.some(({ message }) => message === 'Connect B.'));
});

test('a drawn CMOS NOR passes the NOR preset in the WebAssembly simulator', () => {
  const schematic = {
    gateId: 'nor',
    devices: nand.devices.map(({ id, model }) => ({ id, type: model === 'pch' ? 'p' : 'n', x: 0, y: 0 })),
    wires: [
      ['port:a', 'MP1.gate'], ['port:a', 'MN1.gate'], ['port:b', 'MP2.gate'], ['port:b', 'MN2.gate'],
      ['port:vdd', 'MP1.source'], ['MP1.drain', 'MP2.source'], ['MP2.drain', 'port:y'],
      ['MN1.drain', 'port:y'], ['MN2.drain', 'port:y'], ['MN1.source', 'port:gnd'], ['MN2.source', 'port:gnd'],
    ].map(([from, to]) => ({ from, to })),
  };
  const { circuit, issues } = compileSchematic(schematic);
  assert.deepEqual(issues, []);
  assert.deepEqual(verifyCircuit(spice, circuit).map(({ logic, outcome }) => [logic, outcome]),
    [[1, 'pass'], [0, 'pass'], [0, 'pass'], [0, 'pass']]);
});

function customInverter() {
  return {
    ...wiredInverter, gateId: 'custom', custom: { names: ['Enable'], expected: [1, 0] },
    junctions: [], pinCopies: [], portPositions: {},
    wires: wiredInverter.wires.map((wire, index) => ({ ...wire, id: `wire-${index + 1}` })),
  };
}

test('a named custom input compiles to SPICE, keeps its wiring on rename, and uses edited outputs', () => {
  const schematic = customInverter();
  const renamed = withCustomInputNames(schematic, ['Drive']);
  assert.equal(renamed.wires, schematic.wires);
  assert.equal(schematicEndpoints(renamed).find(({ id }) => id === 'port:a').label, 'Drive');
  const { circuit, issues } = compileSchematic(renamed);
  assert.deepEqual(issues, []);
  assert.deepEqual(circuit.inputs, ['in_drive']);
  assert.equal(circuit.devices[0].gate, 'in_drive');
  assert.deepEqual(verifyCircuit(spice, circuit).map(({ outcome }) => outcome), ['pass', 'pass']);
  const changed = compileSchematic({ ...renamed, custom: { ...renamed.custom, expected: [0, 0] } });
  assert.deepEqual(verifyCircuit(spice, changed.circuit).map(({ outcome }) => outcome), ['fail', 'pass']);
});

test('changing the number of custom inputs creates a full table and cleans up removed ports', () => {
  const schematic = customInverter();
  const expanded = withCustomInputNames(schematic, ['Data', 'Select', 'Reset', 'Valid']);
  const table = targetForSchematic(expanded).truthTable;
  assert.equal(table.length, 16);
  assert.deepEqual(table[6], { inputs: { a: 0, b: 1, c: 1, d: 0 }, expected: null });
  assert.ok(!validInputNames(['Signal', 'signal']) && !validInputNames(['GND']) && !validInputNames(['two words']));
  const withCopy = {
    ...expanded, pinCopies: [{ id: 'port:copy-1', node: 'd' }],
    portPositions: { 'port:d': { x: 0, y: 0 }, 'port:copy-1': { x: 60, y: 80 } },
    wires: [...expanded.wires, { id: 'wire-7', from: 'port:copy-1', to: 'port:d' }],
  };
  const reduced = withCustomInputNames(withCopy, ['Data']);
  assert.deepEqual(reduced.custom, newCustomTable(['Data']));
  assert.deepEqual(reduced.pinCopies, []);
  assert.deepEqual(reduced.portPositions, {});
  assert.deepEqual(reduced.wires, schematic.wires);
});

test('browser storage restores the selected design and ignores an invalid diagram', () => {
  const custom = customInverter();
  const { custom: _, ...preset } = custom;
  let stored = null;
  const storage = { getItem: () => stored, setItem: (key, value) => { stored = value; } };
  const designs = new Map([
    ['custom', { schematic: { ...custom, starterPortPositions: { 'port:a': { x: -40, y: 0 } } }, history: [custom] }],
    ['inverter', { schematic: { ...preset, gateId: 'inverter' } }],
  ]);
  assert.equal(writeWorkspace('custom', designs, storage), true);
  assert.equal(readWorkspace(storage).activeGate, 'custom');
  assert.deepEqual(readWorkspace(storage).designs.custom, custom);
  const corrupted = JSON.parse(stored);
  corrupted.designs.inverter.wires[0].from = 'missing endpoint';
  stored = JSON.stringify(corrupted);
  assert.deepEqual(readWorkspace(storage).designs, { custom });
  assert.match(readWorkspace(storage).warning, /could not be restored/);
  assert.equal(writeWorkspace('custom', designs, { setItem() { throw new Error('Unavailable'); } }), false);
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
  const withPin = itemsInBox(schematic, routes, selectionBox({ x: 20, y: 60 }, { x: 300, y: 230 }));
  assert.deepEqual(withPin, ['MP1', 'wire-1', 'port:a']);
  const moved = moveSelection(schematic, new Set(withPin), { x: 40, y: 0 });
  assert.deepEqual(moved.portPositions['port:a'], { x: 80, y: 200 });
  assert.equal(moved.devices[0].x, 300);
  assert.deepEqual(deleteSelection(schematic, new Set(['port:a'])).wires, schematic.wires);
});

test('canvas shrinks at actual size until fixed drawing coordinates no longer fit', () => {
  const compact = { devices: wiredInverter.devices, junctions: [], portPositions: {} };
  const routes = new Map([['wire-1', [{ x: 280, y: 160 }, { x: 280, y: 240 }]]]);
  const large = fitCanvas(compact, routes, { width: 1200, height: 640 });
  const small = fitCanvas(compact, routes, { width: 620, height: 420 });
  assert.equal(large.width, 1200);
  assert.equal(small.width, 620);
  assert.equal(small.height, 420);
  const fixedPins = { ...compact, portPositions: { 'port:a': { x: -160, y: 200 }, 'port:y': { x: 720, y: 200 } } };
  const fitted = fitCanvas(fixedPins, routes, { width: 620, height: 420 });
  assert.ok(fitted.width > 620 && fitted.height > 420);
  assert.ok(fitted.x < -160 && fitted.x + fitted.width > 720);
});

test('unused starter pins are placed near their respective edges while positioned pins stay fixed', () => {
  const schematic = { gateId: 'nand', devices: [], portPositions: { 'port:y': { x: 480, y: 180 } } };
  const board = { x: -320, y: -100, width: 1200, height: 600 };
  const starterPositions = starterPortPositions(schematic, new Map(), board, 20);
  assert.deepEqual(starterPositions, {
    'port:a': { x: -280, y: 140 }, 'port:b': { x: -280, y: 260 },
    'port:vdd': { x: 280, y: -60 }, 'port:gnd': { x: 280, y: 460 },
  });
  const endpoints = schematicEndpoints({ ...schematic, starterPortPositions: starterPositions });
  assert.deepEqual(endpoints.find(({ id }) => id === 'port:y'), {
    id: 'port:y', label: 'Y', node: 'y', direction: 'left', x: 480, y: 180,
  });
});

test('pin copies share the original nets without drawn links, even when the starter pins are unused', () => {
  const copyNodes = ['a', 'a', 'y', 'y', 'vdd', '0'];
  const pinCopies = copyNodes.map((node, index) => ({ id: `port:copy-${index + 1}`, node }));
  const terminals = ['MP1.gate', 'MN1.gate', 'MP1.drain', 'MN1.drain', 'MP1.source', 'MN1.source'];
  const wires = terminals.map((to, index) => ({ id: `wire-${index + 1}`, from: pinCopies[index].id, to }));
  const schematic = { ...wiredInverter, junctions: [], pinCopies, wires };
  const { circuit, issues, wireNodes } = compileSchematic(schematic);
  assert.deepEqual(issues, []);
  assert.deepEqual([...wireNodes.values()], copyNodes);
  assert.deepEqual(verifyCircuit(spice, circuit).map(({ outcome }) => outcome), ['pass', 'pass']);

  const unplugged = compileSchematic({ ...schematic, wires: wires.slice(2) });
  assert.deepEqual(unplugged.issues[0], { message: 'Connect A.', endpoints: ['port:a', 'port:copy-1', 'port:copy-2'] });
  const shorted = compileSchematic({ ...schematic, wires: [...wires, { from: 'port:copy-1', to: 'port:copy-6' }] });
  assert.equal(shorted.circuit, null);
  assert.ok(shorted.issues.some(({ message }) => message === 'Separate A, GND. They are wired together.'));

  const removed = deleteSelection(schematic, new Set(['port:a', 'port:copy-1']));
  assert.equal(removed.pinCopies.length, 5);
  assert.deepEqual(removed.wires, wires.slice(1));
  assert.ok(schematicEndpoints(removed).some(({ id }) => id === 'port:a'));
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
  const wideCanvas = { x: -400, y: -80, width: 1360, height: 560 };
  assert.deepEqual(fitMoveToCanvas(schematic, selected, { x: 480, y: 80 }, 20, wideCanvas), { x: 480, y: 80 });
});

test('dragging a wire segment stops at the terminal rather than reversing the adjoining leg', () => {
  const points = [{ x: 40, y: 80 }, { x: 160, y: 80 }, { x: 160, y: 200 }, { x: 280, y: 200 }];
  const segment = segmentAt(points, { x: 160, y: 140 });
  const board = { x: 0, y: 0, width: 560, height: 400 };
  assert.deepEqual(moveWireSegment(segment, wireSegmentTrack(segment, 200, board)), [points[0], { x: 280, y: 80 }, points[3]]);
  assert.deepEqual(moveWireSegment(segment, wireSegmentTrack(segment, -200, board)), [points[0], { x: 40, y: 200 }, points[3]]);
});

test('dragging a straight wire creates bends between stationary endpoint leads', () => {
  const points = [{ x: 100, y: 80 }, { x: 100, y: 200 }];
  const segment = segmentAt(points, { x: 100, y: 140 });
  assert.deepEqual(moveWireSegment(segment, 140), [
    points[0], { x: 100, y: 90 }, { x: 140, y: 90 }, { x: 140, y: 190 }, { x: 100, y: 190 }, points[1],
  ]);
});

test('wire drags snap to common tracks from different offsets and at off-grid constraints', () => {
  const board = { x: 42, y: 0, width: 307, height: 400 };
  const first = segmentAt([{ x: 103, y: 80 }, { x: 103, y: 200 }], { x: 103, y: 140 });
  const second = segmentAt([{ x: 147, y: 80 }, { x: 147, y: 200 }], { x: 147, y: 140 });
  assert.equal(wireSegmentTrack(first, 36, board), 140);
  assert.equal(wireSegmentTrack(second, -6, board), 140);
  assert.equal(wireSegmentTrack(first, -100, board), 50);
  assert.equal(wireSegmentTrack(second, 400, board), 340);
  assert.equal(wireSegmentTrack(first, 0, board), 103);

  const bent = segmentAt([
    { x: 47, y: 80 }, { x: 103, y: 80 }, { x: 103, y: 200 }, { x: 157, y: 200 },
  ], { x: 103, y: 140 });
  assert.equal(wireSegmentTrack(bent, 100, board), 150);
  assert.equal(wireSegmentTrack(bent, -100, board), 50);
});

test('new wire leads, bends and free junction positions use the routing grid', () => {
  const from = { x: 50, y: 100, direction: 'left' };
  const to = { x: 100, y: 200, direction: 'left' };
  const route = wirePoints(from, to);
  assert.ok(route.every(({ x, y }) => x % wireGrid === 0 && y % wireGrid === 0));
  assert.deepEqual(route[2], { x: 70, y: 100 });
  const board = { x: 42, y: 13, width: 307, height: 407 };
  assert.deepEqual(snapWirePoint({ x: 174, y: 177 }, board), { x: 170, y: 180 });
  assert.deepEqual(snapWirePoint({ x: 42, y: 13 }, board), { x: 50, y: 20 });
});

test('splitting a wire snaps along its existing track and keeps its endpoints distinct', () => {
  const wire = { id: 'wire-1', from: 'a', to: 'b' };
  const points = [{ x: 210, y: 120 }, { x: 210, y: 200 }];
  const ids = { junctionId: 'junction-1', secondWireId: 'wire-2' };
  const split = (position) => splitWire({ wire, points, position, ...ids });
  assert.deepEqual(split({ x: 214, y: 157 }).junction, { id: ids.junctionId, label: 'Junction 1', x: 210, y: 160 });
  assert.equal(split({ x: 210, y: 121 }).junction.y, 130);
  assert.equal(splitWire({ wire, points: [{ x: 210, y: 120 }, { x: 210, y: 130 }], position: { x: 210, y: 125 }, ...ids }), null);
});

test('new routes avoid sharing a segment with other nets but can cross them', () => {
  const board = { x: 0, y: 0, width: 560, height: 400 };
  const from = { x: 100, y: 140, direction: 'right' };
  const to = { x: 400, y: 140, direction: 'left' };
  const obstacle = [{ x: 120, y: 140 }, { x: 380, y: 140 }];
  const crossing = [{ x: 200, y: 40 }, { x: 200, y: 360 }];
  assert.equal(findWireRoute(from, to, [crossing], board).bends, undefined);

  const route = findWireRoute(from, to, [obstacle, crossing], board);
  assert.ok(route.bends);
  assert.equal(overlapsWireRoutes(route.points, [obstacle, crossing]), false);
  assert.deepEqual(wirePoints(from, to, route.bends).filter((point, index, points) => !index
    || point.x !== points[index - 1].x || point.y !== points[index - 1].y), route.points);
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
