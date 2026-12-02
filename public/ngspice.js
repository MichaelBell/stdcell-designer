import createModule from './vendor/ngspice/spice.js';

export async function createNgspice(wasmBinary) {
  const output = [];
  const errors = [];
  const spice = await createModule({
    wasmBinary,
    noInitialRun: true,
    print: (line) => output.push(line),
    printErr: (line) => errors.push(line),
  });

  const commands = [];
  let resume;
  // Supply the files expected by the interactive ngspice build in its virtual filesystem.
  spice.FS.writeFile('/proc/meminfo', '');
  const initDirectory = '/usr/local/share/ngspice/scripts';
  spice.FS.mkdirTree(initDirectory);
  spice.FS.writeFile(`${initDirectory}/spinit`, '* Browser ngspice initialization\n');
  spice.setGetInput(() => commands.shift() ?? '');
  spice.setHandleThings(() => {
    spice.Asyncify.handleSleep((wake) => {
      if (commands.length) wake();
      else resume = wake;
    });
  });
  spice.runThings();

  return {
    operatingPoint(netlist, nodes, devices = []) {
      output.length = 0;
      errors.length = 0;
      spice.FS.writeFile('/input.cir', netlist);
      const currentVector = (id) => `@${id.toLowerCase()}[id]`;
      const vectors = [...nodes.filter((node) => node !== '0').map((node) => `v(${node})`), ...devices.map(currentVector)];
      commands.push('source /input.cir', 'op', `print ${vectors.join(' ')}`, 'destroy all', 'remcirc');
      resume();

      const log = [...output, ...errors].join('\n');
      const readings = log.matchAll(/^\s*(?:ngspice \d+ -> )?(v\([^)]+\)|@[^\s]+\[id\])\s*=\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*$/gim);
      const values = new Map(Array.from(readings, ([, vector, value]) => [vector.toLowerCase(), Number(value)]));
      if (vectors.some((vector) => !Number.isFinite(values.get(vector.toLowerCase())))
        || /\b(?:error|fatal)\b/i.test(errors.join('\n'))) {
        throw new Error(`ngspice could not measure the circuit operating point.\n${log}`);
      }

      const voltages = Object.fromEntries(nodes.map((node) => [node, node === '0' ? 0 : values.get(`v(${node.toLowerCase()})`)]));
      const drainCurrents = Object.fromEntries(devices.map((id) => [id, values.get(currentVector(id))]));
      return { voltages, drainCurrents, log };
    },
  };
}
