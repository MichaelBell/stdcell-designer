import { createEditor } from './editor.js';
import { inverter } from './inverter.js';
import { compileSchematic } from './schematic.js';
import { biasResistanceMegohms, highThreshold, lowThreshold, testbench } from './verification.js';

const results = document.querySelector('#results');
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

  for (const expectedRow of inverter.truthTable) {
    const row = results.insertRow();
    const measurement = measurements.find(({ inputs }) => inputs.a === expectedRow.inputs.a);
    const input = row.insertCell();
    input.textContent = expectedRow.inputs.a;
    row.insertCell().textContent = expectedRow.expected;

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
    button.textContent = expectedRow.inputs.a;
    button.setAttribute('aria-label', `Show wire voltages for input A = ${expectedRow.inputs.a}`);
    button.setAttribute('aria-pressed', 'false');
    input.replaceChildren(button);
    row.className = 'result-row';
    row.addEventListener('click', () => selectMeasurement(measurement, row));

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
  const input = Number(netlistInput.value);
  const measurement = measurements.find(({ inputs }) => inputs.a === input);
  netlist.textContent = compiled.circuit
    ? testbench(compiled.circuit, { a: input })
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
    status.textContent = `${passed} of ${inverter.truthTable.length} rows passed`;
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
renderResults();
renderDetails();
