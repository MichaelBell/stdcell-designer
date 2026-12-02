export const defaultGateId = 'inverter';
export const customGateId = 'custom';
export const maxCustomInputs = 4;

export const gatePresets = {
  inverter: {
    title: 'CMOS inverter',
    name: 'inverter',
    inputs: ['a'],
    hint: 'Wire both gates (G) to A and both drains (D) to Y. Connect the pMOS source (S) to VDD and the nMOS source to GND.',
    truthTable: [
      { inputs: { a: 0 }, expected: 1 },
      { inputs: { a: 1 }, expected: 0 },
    ],
  },
  nand: {
    title: 'CMOS NAND',
    name: 'NAND',
    inputs: ['a', 'b'],
    hint: 'Use two pMOS in parallel from VDD to Y and two nMOS in series from Y to GND. Connect each input to one pMOS gate and one nMOS gate.',
    truthTable: [
      { inputs: { a: 0, b: 0 }, expected: 1 },
      { inputs: { a: 0, b: 1 }, expected: 1 },
      { inputs: { a: 1, b: 0 }, expected: 1 },
      { inputs: { a: 1, b: 1 }, expected: 0 },
    ],
  },
  nor: {
    title: 'CMOS NOR',
    name: 'NOR',
    inputs: ['a', 'b'],
    hint: 'Use two pMOS in series from VDD to Y and two nMOS in parallel from Y to GND. Connect each input to one pMOS gate and one nMOS gate.',
    truthTable: [
      { inputs: { a: 0, b: 0 }, expected: 1 },
      { inputs: { a: 0, b: 1 }, expected: 0 },
      { inputs: { a: 1, b: 0 }, expected: 0 },
      { inputs: { a: 1, b: 1 }, expected: 0 },
    ],
  },
};

export function isGateId(id) {
  return typeof id === 'string' && (id === customGateId || Object.hasOwn(gatePresets, id));
}

export function validInputNames(names) {
  if (!Array.isArray(names) || names.length < 1 || names.length > maxCustomInputs) return false;
  if (!names.every((name) => typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,15}$/.test(name))) return false;
  const lower = names.map((name) => name.toLowerCase());
  return new Set(lower).size === names.length && !lower.some((name) => ['y', 'vdd', 'gnd'].includes(name));
}

export function newCustomTable(names = ['A', 'B']) {
  return { names, expected: Array(2 ** names.length).fill(null) };
}

export function targetForSchematic({ gateId = defaultGateId, custom }) {
  if (gateId !== customGateId) return gatePresets[gateId];
  const { names, expected } = custom;
  const inputs = ['a', 'b', 'c', 'd'].slice(0, names.length);
  return {
    title: 'Custom gate', name: 'custom gate', inputs,
    inputLabels: Object.fromEntries(inputs.map((input, index) => [input, names[index]])),
    hint: 'Set the expected output for every row, then wire the circuit to match your truth table.',
    truthTable: expected.map((value, row) => ({
      inputs: Object.fromEntries(inputs.map((input, index) => [input, (row >> (inputs.length - index - 1)) & 1])),
      expected: value,
    })),
  };
}
