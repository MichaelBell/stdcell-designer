import { createNgspice } from './ngspice.js';
import { verifyCircuit } from './verification.js';

self.addEventListener('message', async ({ data: circuit }) => {
  try {
    const response = await fetch(new URL('./vendor/ngspice/spice.wasm', import.meta.url));
    if (!response.ok) throw new Error(`Could not load ngspice WebAssembly (HTTP ${response.status}).`);
    const spice = await createNgspice(await response.arrayBuffer());
    self.postMessage({ results: verifyCircuit(spice, circuit) });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
});
