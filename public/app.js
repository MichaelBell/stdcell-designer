import { createEditor } from './editor.js';
import { customGateId, gatePresets, targetForSchematic, validInputNames } from './gates.js';
import { compileSchematic } from './schematic.js';
import { biasResistanceMegohms, highThreshold, lowThreshold, testbench } from './verification.js';

const results = document.querySelector('#results');
const gateSelect = document.querySelector('#gate-target');
const gateTitle = document.querySelector('#gate-title');
const gateHint = document.querySelector('#gate-hint');
const resultColumns = document.querySelector('#result-columns');
const customInputs = document.querySelector('#custom-inputs');
const inputNames = document.querySelector('#input-names');
const wireLegend = document.querySelector('#wire-legend');
const verify = document.querySelector('#verify');
const status = document.querySelector('#status');
const errorOutput = document.querySelector('#error');
const wiringIssues = document.querySelector('#wiring-issues');
const wiringIssueList = document.querySelector('#wiring-issue-list');
const netlistInput = document.querySelector('#netlist-input');
const netlist = document.querySelector('#netlist');
const log = document.querySelector('#log');
const outcomeLabels = { pass: 'Pass', fail: 'Fail', indeterminate: 'Indeterminate' };
let measurements = [];
let showDiagnostics = false;
let revision = 0;
const editor = createEditor(document.querySelector('#schematic-editor'), onEdit);
let compiled = compileSchematic(editor.schematic);
let shown = editor.schematic;
let target = targetForSchematic(shown);

function inputLabel(name) {
  return target.inputLabels?.[name] ?? name.toUpperCase();
}

function describeInputs(inputs) {
  return target.inputs.map((name) => `${inputLabel(name)} = ${inputs[name]}`).join(', ');
}

function renderTarget() {
  gateTitle.textContent = target.title;
  gateHint.textContent = target.hint;
  verify.textContent = `Verify ${target.name}`;
  customInputs.hidden = shown.gateId !== customGateId;
  if (shown.custom) {
    inputNames.setCustomValidity('');
    inputNames.value = shown.custom.names.join(', ');
  }
  const labels = [...target.inputs.map((name) => `Input ${inputLabel(name)}`), 'Expected Y', 'Measured Y', 'Result'];
  resultColumns.replaceChildren(...labels.map((label) => {
    const column = document.createElement('th');
    column.scope = 'col';
    column.textContent = label;
    return column;
  }));
  netlistInput.replaceChildren(...target.truthTable.map(({ inputs }, index) => new Option(describeInputs(inputs), index)));
}

function selectMeasurement(measurement, selectedRow) {
  for (const row of results.rows) {
    const active = row === selectedRow;
    row.classList.toggle('active-result', active);
    row.querySelector('.row-input').setAttribute('aria-pressed', String(active));
  }
  const wireLevels = new Map();
  for (const [wire, node] of compiled.wireNodes) {
    wireLevels.set(wire, measurement.nodeLevels[node] ?? { logic: null, voltage: null });
  }
  editor.showWireVoltages(wireLevels);
}

function renderResults() {
  results.replaceChildren();
  wireLegend.hidden = measurements.length === 0;

  for (const [index, expectedRow] of target.truthTable.entries()) {
    const row = results.insertRow();
    const measurement = measurements[index];
    for (const name of target.inputs) row.insertCell().textContent = expectedRow.inputs[name];
    const expected = row.insertCell();
    if (shown.gateId === customGateId) {
      const field = document.createElement('select');
      field.className = 'expected-value';
      field.setAttribute('aria-label', `Expected Y for ${describeInputs(expectedRow.inputs)}`);
      field.append(new Option('—', ''), new Option('0', '0'), new Option('1', '1'));
      field.value = expectedRow.expected ?? '';
      field.addEventListener('change', () => {
        editor.setCustomExpected(index, field.value === '' ? null : Number(field.value));
        results.rows[index].querySelector('.expected-value').focus({ preventScroll: true });
      });
      expected.append(field);
    } else {
      expected.textContent = expectedRow.expected;
    }

    const voltage = row.insertCell();
    const result = row.insertCell();
    if (!measurement) {
      voltage.textContent = '—';
      result.textContent = '—';
      continue;
    }

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'row-input';
    button.textContent = expectedRow.inputs[target.inputs[0]];
    button.setAttribute('aria-label', `Show wire voltages for ${describeInputs(expectedRow.inputs)}`);
    button.setAttribute('aria-pressed', 'false');
    row.cells[0].replaceChildren(button);
    row.className = 'result-row';
    row.addEventListener('click', (event) => {
      if (!event.target.closest('select')) selectMeasurement(measurement, row);
    });

    voltage.textContent = `${measurement.voltage.toFixed(3)} V`;
    result.textContent = measurement.conflict ? 'Conflict' : outcomeLabels[measurement.outcome];
    result.className = measurement.outcome;
    if (measurement.biasSensitive && !measurement.conflict) result.textContent += ' (weakly driven)';
    if (measurement.logic !== null) {
      voltage.textContent += ` (${measurement.logic})`;
    }
  }
}

function renderDetails() {
  const index = Number(netlistInput.value);
  const measurement = measurements[index];
  netlist.textContent = compiled.circuit
    ? testbench(compiled.circuit, compiled.circuit.truthTable[index].inputs)
    : 'Complete the schematic to generate a SPICE testbench.';
  log.textContent = measurement?.log ?? 'Run verification to see simulator output.';
}

function renderDiagnostics() {
  const issues = showDiagnostics ? compiled.issues : [];
  wiringIssues.hidden = issues.length === 0;
  wiringIssueList.replaceChildren(...issues.map(({ message, endpoints }) => {
    const item = document.createElement('li');
    if (endpoints.length === 0) {
      item.textContent = message;
    } else {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'issue-link';
      button.textContent = message;
      button.addEventListener('click', () => editor.focusTerminal(endpoints[0]));
      item.append(button);
    }
    return item;
  }));
  editor.showDiagnostics(issues.flatMap(({ endpoints }) => endpoints));
}

function onEdit(schematic) {
  revision += 1;
  const gateChanged = schematic.gateId !== shown.gateId;
  const settingsChanged = schematic.custom !== shown.custom;
  const namesChanged = schematic.custom?.names !== shown.custom?.names;
  shown = schematic;
  if (gateChanged) showDiagnostics = false;
  if (gateChanged || settingsChanged) target = targetForSchematic(schematic);
  if (gateChanged || namesChanged) renderTarget();
  compiled = compileSchematic(schematic);
  resetMeasurements();
  errorOutput.hidden = true;
  status.textContent = compiled.circuit ? 'Ready to verify' : 'Check wiring when ready';
  renderResults();
  renderDetails();
  renderDiagnostics();
}

function resetMeasurements() {
  measurements = [];
  editor.showWireVoltages();
}

function runSimulation(circuit) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./simulation-worker.js', import.meta.url), { type: 'module' });
    const timeout = setTimeout(() => finish(new Error('Simulation timed out. Try running it again.')), 15000);

    function finish(error, rows) {
      clearTimeout(timeout);
      worker.terminate();
      if (error) reject(error);
      else resolve(rows);
    }

    worker.addEventListener('error', (event) => finish(new Error(event.message || 'Could not start the ngspice worker.')));
    worker.addEventListener('message', ({ data }) => {
      if (data.error) finish(new Error(data.error));
      else finish(null, data.results);
    });
    worker.postMessage(circuit);
  });
}

verify.addEventListener('click', async () => {
  showDiagnostics = true;
  renderDiagnostics();
  if (!compiled.circuit) {
    status.textContent = 'Check the schematic wiring';
    return;
  }
  if (target.truthTable.some(({ expected }) => expected === null)) {
    status.textContent = 'Set the expected output for every row';
    return;
  }

  const runRevision = revision;
  verify.disabled = true;
  status.textContent = 'Running ngspice…';
  errorOutput.hidden = true;
  resetMeasurements();
  renderResults();
  renderDetails();

  try {
    const rows = await runSimulation(compiled.circuit);
    if (runRevision !== revision) return;
    measurements = rows;
    const passed = measurements.filter((row) => row.outcome === 'pass').length;
    renderResults();
    renderDetails();
    status.textContent = `${passed} of ${target.truthTable.length} rows passed`;
  } catch (error) {
    if (runRevision !== revision) return;
    status.textContent = 'Simulation failed';
    errorOutput.textContent = error.message;
    errorOutput.hidden = false;
  } finally {
    verify.disabled = false;
  }
});

document.querySelector('#low-threshold').textContent = lowThreshold.toFixed(2);
document.querySelector('#high-threshold').textContent = highThreshold.toFixed(2);
document.querySelector('#bias-resistance').textContent = biasResistanceMegohms;
netlistInput.addEventListener('change', renderDetails);
gateSelect.replaceChildren(...Object.entries(gatePresets).map(([id, preset]) => new Option(preset.title, id)));
gateSelect.add(new Option('Custom gate', customGateId));
gateSelect.value = editor.schematic.gateId;
gateSelect.addEventListener('change', () => editor.selectGate(gateSelect.value));
inputNames.addEventListener('input', () => inputNames.setCustomValidity(''));
customInputs.addEventListener('submit', (event) => {
  event.preventDefault();
  const names = inputNames.value.split(',').map((name) => name.trim());
  if (!validInputNames(names)) {
    inputNames.setCustomValidity('Use one to four distinct names, up to 16 characters each. Start with a letter and use only letters, digits, or underscores. Y, VDD, and GND are reserved.');
    inputNames.reportValidity();
    return;
  }
  editor.setCustomInputs(names);
});
renderTarget();
renderResults();
renderDetails();
