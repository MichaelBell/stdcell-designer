export const inverter = {
  title: 'CMOS inverter',
  inputs: ['a'],
  devices: [
    { id: 'MP', drain: 'y', gate: 'a', source: 'vdd', bulk: 'vdd', model: 'pch', width: '2u' },
    { id: 'MN', drain: 'y', gate: 'a', source: '0', bulk: '0', model: 'nch', width: '1u' },
  ],
  truthTable: [
    { inputs: { a: 0 }, expected: 1 },
    { inputs: { a: 1 }, expected: 0 },
  ],
};
