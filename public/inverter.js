import { gatePresets } from './gates.js';

export const inverter = {
  ...gatePresets.inverter,
  devices: [
    { id: 'MP', drain: 'y', gate: 'a', source: 'vdd', bulk: 'vdd', model: 'pch', width: '2u' },
    { id: 'MN', drain: 'y', gate: 'a', source: '0', bulk: '0', model: 'nch', width: '1u' },
  ],
};
