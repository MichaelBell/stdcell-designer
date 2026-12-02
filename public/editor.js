import { defaultCanvasBounds, fitCanvas, starterPortPositions } from './canvas-view.js';
import { customGateId, newCustomTable } from './gates.js';
import { connectedNets, deviceTerminals, deviceTypes, isStarterPin, schematicEndpoints, withCustomInputNames } from './schematic.js';
import { deleteSelection, fitMoveToCanvas, itemsInBox, moveSelection, selectionBox } from './selection.js';
import { findWireRoute, overlapsWireRoutes } from './wire-routing.js';
import { directionVectors, moveWireSegment, segmentAt, snapWirePoint, splitWire, svgPath, wirePoints, wireSegmentTrack } from './wires.js';
import { readWorkspace, writeWorkspace } from './workspace.js';

const svgNamespace = 'http://www.w3.org/2000/svg';
const grid = 20;

function svgElement(tag, attributes, label) {
  const element = document.createElementNS(svgNamespace, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  if (label) element.textContent = label;
  return element;
}

function schematicButton(key, label, className) {
  const element = svgElement('g', {
    class: className, 'data-editor-target': key, role: 'button', tabindex: 0, 'aria-label': label,
  });
  element.append(svgElement('title', {}, label));
  return element;
}

function deviceSymbol({ id, type }) {
  const { label, bulkLabel } = deviceTypes[type];
  const parts = [
    svgElement('rect', { x: -12, y: -25, width: 110, height: 50, rx: 6, class: 'device-hit' }),
    svgElement('path', { d: 'M20 -40v15H0v50h20v15 M-17 -19v38 M0 0h26', class: 'transistor' }),
    svgElement('path', { d: type === 'p' ? 'M-40 0h10 M26 -4l-9 4 9 4z' : 'M-40 0h23 M17 -4l9 4-9 4z', class: 'transistor' }),
    svgElement('text', { x: 40, y: -4, class: 'device-name' }, id ? `${id} · ${label}` : label),
    svgElement('text', { x: 40, y: 15, class: 'bulk-label' }, `Bulk to ${bulkLabel}`),
  ];
  if (type === 'p') parts.push(svgElement('circle', { cx: -23.5, cy: 0, r: 6.5, class: 'transistor' }));
  return parts;
}

function pinLabel({ label, direction }) {
  const attributes = { y: direction === 'up' ? 28 : -19, class: 'port-label', 'data-move-port': '' };
  if (label.length > 3) Object.assign(attributes, { x: -10, class: 'port-label long-label' });
  return svgElement('text', attributes, label);
}

function snap({ x, y }, board, pin) {
  const clamp = (value, min, max) => Math.max(Math.ceil(min / grid) * grid,
    Math.min(Math.floor(max / grid) * grid, Math.round(value / grid) * grid));
  return {
    x: clamp(x, board.x + (pin ? 20 : 60), board.x + board.width - (pin ? 20 : 140)),
    y: clamp(y, board.y + (pin ? 40 : 60), board.y + board.height - (pin ? 40 : 60)),
  };
}

function emptySchematic(gateId, custom) {
  const schematic = { gateId, devices: [], wires: [], junctions: [], pinCopies: [], portPositions: {} };
  if (gateId === customGateId) schematic.custom = custom ?? newCustomTable();
  return schematic;
}

function newDesign(gateId, schematic = emptySchematic(gateId)) {
  const lastId = (items) => items.reduce((highest, { id }) => Math.max(highest, Number(id.match(/[0-9]+$/)[0])), 0);
  const counters = {
    p: lastId(schematic.devices.filter(({ type }) => type === 'p')),
    n: lastId(schematic.devices.filter(({ type }) => type === 'n')),
    wire: lastId(schematic.wires), junction: lastId(schematic.junctions), pin: lastId(schematic.pinCopies),
  };
  return { schematic, history: [], counters };
}

function canPlaceDevice(schematic, device) {
  const overlaps = schematic.devices.some(({ id, x, y }) => id !== device.id
    && Math.abs(x - device.x) < 160 && Math.abs(y - device.y) < 100);
  const otherEndpoints = schematicEndpoints(schematic).filter(({ id }) => !id.startsWith(`${device.id}.`));
  return !overlaps && deviceTerminals(device).every((pin) =>
    !otherEndpoints.some(({ x, y }) => Math.hypot(pin.x - x, pin.y - y) < 16));
}

function canMoveSelection(schematic, ids, board) {
  const devices = schematic.devices.filter(({ id }) => ids.has(id));
  if (devices.some((device) => !canPlaceDevice(schematic, device))) return false;

  const points = schematicEndpoints(schematic);
  const endpointsFit = points.every((point) => !ids.has(point.id) || !points.some((other) => other.id !== point.id
    && Math.hypot(other.x - point.x, other.y - point.y) < 16));
  return endpointsFit && schematic.wires.every(({ bends }) => !bends?.some(({ x, y }) =>
    x < board.x || x > board.x + board.width || y < board.y || y > board.y + board.height));
}

export function createEditor(panel, onChange) {
  const canvas = panel.querySelector('svg');
  const drawing = panel.querySelector('.drawing');
  const surface = panel.querySelector('#editor-surface');
  const devicePreview = panel.querySelector('#device-preview');
  const wirePreview = panel.querySelector('#wire-preview');
  const wireLayer = panel.querySelector('#wire-layer');
  const deviceLayer = panel.querySelector('#device-layer');
  const terminalLayer = panel.querySelector('#terminal-layer');
  const hint = panel.querySelector('#editor-hint');
  const saveStatus = panel.querySelector('#save-status');
  const boxPreview = panel.querySelector('#selection-box');
  const deleteButton = panel.querySelector('#delete-selection');
  const clearButton = panel.querySelector('#clear-schematic');
  const undoButton = panel.querySelector('#undo');
  const addButtons = panel.querySelectorAll('[data-device-type]');
  const addPin = panel.querySelector('#add-pin');

  const restored = readWorkspace();
  const designs = new Map(Object.entries(restored.designs).map(([id, document]) => [id, newDesign(id, document)]));
  let { schematic, history, counters } = designs.get(restored.activeGate) ?? newDesign(restored.activeGate);
  let board = defaultCanvasBounds;
  let selection = new Set();
  let wireStart = null;
  let placement = null;
  let drag = null;
  let suppressClick = false;
  let cursor = { x: 260, y: 120 };
  let wireCursor = null;
  let diagnosticEndpoints = new Set();
  let wireVoltages = new Map();
  let pointsById = new Map();
  let netByEndpoint = new Map();
  const routesById = new Map();

  function showSaveStatus(message) {
    saveStatus.textContent = message ?? '';
    saveStatus.hidden = !message;
  }

  function saveDesign() {
    designs.set(schematic.gateId, { schematic, history, counters });
    if (restored.readOnly) return;
    const saved = writeWorkspace(schematic.gateId, designs);
    showSaveStatus(saved ? 'Saved in this browser' : 'Unable to save to browser storage.');
  }

  function resizeCanvas() {
    if (drag?.active) return;
    const width = canvas.getBoundingClientRect().width;
    if (width === 0) return;
    const height = Math.max(320, Math.round(window.innerHeight * .62));
    canvas.style.height = `${height}px`;
    const nextBoard = fitCanvas(schematic, routesById, { width, height });
    if (Object.keys(board).some((key) => board[key] !== nextBoard[key])) {
      board = nextBoard;
      canvas.setAttribute('viewBox', `${board.x} ${board.y} ${board.width} ${board.height}`);
      for (const [attribute, value] of Object.entries(board)) surface.setAttribute(attribute, value);
    }

    const nextPorts = starterPortPositions(schematic, routesById, board, grid);
    const currentPorts = schematic.starterPortPositions ?? {};
    if (Object.keys(currentPorts).length !== Object.keys(nextPorts).length || Object.entries(nextPorts).some(([id, { x, y }]) =>
      currentPorts[id]?.x !== x || currentPorts[id]?.y !== y)) {
      schematic = { ...schematic, starterPortPositions: nextPorts };
      render();
    }
    if (placement) cursor = snap(cursor, board, placement.pin);
    if (placement || wireStart) renderPreview();
  }

  function highlightEndpoints() {
    for (const element of terminalLayer.children) {
      element.classList.toggle('problem', diagnosticEndpoints.has(element.dataset.editorTarget));
    }
  }

  function paintWireVoltages() {
    const levels = drag?.layout && drag.layout !== schematic ? null : wireVoltages;
    for (const wire of wireLayer.querySelectorAll('.editor-wire')) {
      const reading = levels?.get(wire.dataset.editorTarget);
      let label = wire.dataset.wireLabel;
      if (reading) {
        const { logic, voltage, conflict } = reading;
        wire.dataset.voltageLevel = logic === 1 ? 'high' : logic === 0 ? 'low' : 'indeterminate';
        const description = conflict ? 'conflict' : logic === 1 ? 'logic high' : logic === 0 ? 'logic low' : 'conflict or floating';
        label += voltage === null ? `, ${description}` : `, ${description}, ${voltage.toFixed(3)} V`;
      } else {
        delete wire.dataset.voltageLevel;
      }
      wire.setAttribute('aria-label', label);
      wire.querySelector('title').textContent = label;
    }
  }

  function renderPreview() {
    devicePreview.setAttribute('transform', `translate(${cursor.x} ${cursor.y})`);
    const source = pointsById.get(wireStart);
    const destination = wireCursor && (pointsById.get(wireCursor.id) ?? snapWirePoint(wireCursor, board));
    const visible = source && destination && destination.id !== source.id
      && (destination.x !== source.x || destination.y !== source.y)
      && (source.node === undefined || source.node !== destination.node);
    const route = visible && routeConnection(source, destination);
    wirePreview.setAttribute('d', route ? svgPath(route.points) : '');
    boxPreview.setAttribute('visibility', drag?.box ? 'visible' : 'hidden');
    if (drag?.box) {
      for (const [name, value] of Object.entries(drag.box)) boxPreview.setAttribute(name, value);
    }
  }

  function renderInteraction() {
    for (const element of canvas.querySelectorAll('[data-editor-target]')) {
      const id = element.dataset.editorTarget;
      element.classList.toggle('selected', selection.has(id) || wireStart === id);
      if (isSelectable(id)) element.setAttribute('aria-pressed', String(selection.has(id)));
    }
    for (const button of addButtons) {
      button.setAttribute('aria-pressed', String(placement?.type === button.dataset.deviceType));
    }
    deleteButton.disabled = ![...selection].some((id) => !isStarterPin(id)) || placement !== null;
    clearButton.disabled = !schematic.devices.length && !schematic.wires.length && !schematic.junctions.length
      && !Object.keys(schematic.portPositions).length;
    undoButton.disabled = history.length === 0;
    canvas.classList.toggle('dragging-element', Boolean(drag?.active && drag.kind === 'move'));

    let guidance = 'Ctrl-click or drag a box to select. Drag from a terminal to wire it. Double-click a wire to add a junction.';
    if (placement) {
      const name = placement.pin ? `${placement.pin.label} pin` : deviceTypes[placement.type].label;
      guidance = `Click to place the ${name}. Escape cancels.`;
    } else if (wireStart) {
      guidance = `Wiring from ${pointsById.get(wireStart).label}. Choose a terminal or double-click empty space for a junction.`;
    } else if (selection.size) {
      const [first] = selection;
      guidance = selection.size === 1 && routesById.has(first)
        ? 'Drag a wire section sideways to reshape it. Press Delete to remove the wire.'
        : `${selection.size} selected. Drag the selection to move it.${deleteButton.disabled ? '' : ' Press Delete to remove selected items.'}`;
    }
    if (hint.textContent !== guidance) hint.textContent = guidance;
    renderPreview();
  }

  function render() {
    const focused = document.activeElement?.dataset.editorTarget;
    const layout = drag?.layout ?? schematic;
    const points = schematicEndpoints(layout);
    pointsById = new Map(points.map((point) => [point.id, point]));
    const { neighbors, nets } = connectedNets(points, layout.wires);
    netByEndpoint = new Map();
    const wireGroups = nets.map((net, index) => {
      for (const id of net) netByEndpoint.set(id, index);
      return { outlines: [], buttons: [] };
    });

    // Keep shared routes on a net continuous while separating crossings of different nets.
    routesById.clear();
    for (const wire of layout.wires) {
      const start = pointsById.get(wire.from);
      const end = pointsById.get(wire.to);
      const route = wirePoints(start, end, wire.bends);
      routesById.set(wire.id, route);
      const path = svgPath(route);
      const group = wireGroups[netByEndpoint.get(wire.from)];
      const label = `Wire from ${start.label} to ${end.label}`;
      const button = schematicButton(wire.id, label, 'editor-wire');
      button.dataset.wireLabel = label;
      button.append(
        svgElement('path', { d: path, class: 'wire-line' }),
        svgElement('path', { d: path, class: 'wire-hit' }),
      );
      group.outlines.push(svgElement('path', { d: path, class: 'wire-outline' }));
      group.buttons.push(button);
    }
    wireLayer.replaceChildren(...wireGroups.flatMap(({ outlines, buttons }) => [...outlines, ...buttons]));
    paintWireVoltages();

    deviceLayer.replaceChildren(...layout.devices.map((device) => {
      const { id, type, x, y } = device;
      const button = schematicButton(id, `${id} ${deviceTypes[type].label}`, 'editor-device');
      button.setAttribute('transform', `translate(${x} ${y})`);
      button.append(...deviceSymbol(device));
      return button;
    }));

    terminalLayer.replaceChildren(...points.map(({ id, label, direction, x, y, node }) => {
      const name = id.startsWith('port:copy-') ? `${label} pin copy` : label;
      const terminal = schematicButton(id, name, 'editor-terminal');
      const connections = neighbors.get(id).length;
      const junction = id.startsWith('junction-');
      const pinName = id.split('.')[1]?.[0].toUpperCase();
      terminal.setAttribute('transform', `translate(${x} ${y})`);
      terminal.classList.toggle('connected', connections > 0);
      terminal.classList.toggle('junction', junction);
      terminal.append(
        svgElement('circle', { r: junction ? 11 : 16, class: 'terminal-hit' }),
        svgElement('circle', { r: junction || connections > 1 ? 6 : 4.5, class: 'terminal-point' }),
      );
      if (node !== undefined) {
        terminal.append(pinLabel({ label, direction }));
      } else if (pinName) {
        terminal.append(svgElement('text', { x: pinName === 'G' ? -2 : 13, y: pinName === 'G' ? 21 : 4, class: 'pin-label' }, pinName));
      }
      return terminal;
    }));

    highlightEndpoints();
    renderInteraction();
    if (focused) (findTarget(focused) ?? surface).focus({ preventScroll: true });
  }

  function findTarget(id) {
    return [...canvas.querySelectorAll('[data-editor-target]')].find((element) => element.dataset.editorTarget === id);
  }

  function isSelectable(id) {
    return !pointsById.has(id) || id.startsWith('junction-') || id.startsWith('port:');
  }

  function clearInteraction() {
    selection = new Set();
    wireStart = null;
    placement = null;
    const pointerId = drag?.pointerId;
    drag = null;
    if (pointerId !== undefined && canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
    wireCursor = null;
    devicePreview.replaceChildren();
  }

  function commit(next, nextSelection = new Set()) {
    const namesChanged = next.custom?.names !== schematic.custom?.names;
    history.push(schematic);
    schematic = next;
    clearInteraction();
    selection = nextSelection;
    render();
    resizeCanvas();
    if (namesChanged) renderPinChoices();
    saveDesign();
    onChange(schematic);
  }

  function startPlacement({ type, pin }) {
    clearInteraction();
    placement = { type, pin };
    cursor = snap({ x: 260, y: pin ? 200 : type === 'p' ? 120 : 280 }, board, pin);
    const symbols = pin ? [svgElement('circle', { r: 4.5, class: 'terminal-point' }), pinLabel(pin)] : deviceSymbol({ type });
    devicePreview.replaceChildren(...symbols);
    renderInteraction();
    surface.focus({ preventScroll: true });
  }

  function placeItem(position) {
    const { type, pin } = placement;
    if (pin) {
      if ([...pointsById.values()].some(({ x, y }) => Math.hypot(x - position.x, y - position.y) < 20)) {
        hint.textContent = 'Choose an open position with space around the terminals.';
        return;
      }
      const id = `port:copy-${++counters.pin}`;
      commit({
        ...schematic,
        pinCopies: [...schematic.pinCopies, { id, node: pin.node }],
        portPositions: { ...schematic.portPositions, [id]: position },
      });
      return;
    }
    const device = { id: `${deviceTypes[type].prefix}${counters[type] + 1}`, type, ...position };
    if (!canPlaceDevice(schematic, device)) {
      hint.textContent = 'Choose an open position with space around the terminals.';
      return;
    }
    counters[type] += 1;
    commit({ ...schematic, devices: [...schematic.devices, device] });
  }

  function connect(from, to) {
    const start = pointsById.get(from);
    const end = pointsById.get(to);
    if (start.node !== undefined && start.node === end.node) {
      wireStart = null;
      wireCursor = null;
      renderInteraction();
      hint.textContent = `${start.label} pins already share a net.`;
      return;
    }
    const existing = schematic.wires.find((wire) => (wire.from === from && wire.to === to)
      || (wire.from === to && wire.to === from));
    if (existing) {
      selection = new Set([existing.id]);
      wireStart = null;
      wireCursor = null;
      renderInteraction();
      return;
    }
    addWire(start, end);
  }

  function addWire(start, end, newJunction = false) {
    const route = routeConnection(start, end);
    if (!route) {
      wirePreview.setAttribute('d', '');
      hint.textContent = 'No clear route. Move a wire or start the connection from a different terminal.';
      return;
    }
    const wire = { id: `wire-${++counters.wire}`, from: start.id, to: end.id };
    if (route.bends) wire.bends = route.bends;
    const portPositions = { ...schematic.portPositions };
    for (const { id, x, y, node } of [start, end]) {
      if (node !== undefined) portPositions[id] = { x, y };
    }
    if (newJunction) counters.junction += 1;
    const junctions = newJunction ? [...schematic.junctions, end] : schematic.junctions;
    commit({ ...schematic, portPositions, junctions, wires: [...schematic.wires, wire] });
  }

  function finishAtJunction(position) {
    const { x, y } = snapWirePoint(position, board);
    if ([...pointsById.values()].some((point) => point.x === x && point.y === y)) {
      hint.textContent = 'Connect to the existing terminal or choose an open grid point.';
      return;
    }
    const number = counters.junction + 1;
    const junction = { id: `junction-${number}`, label: `Junction ${number}`, x, y };
    addWire(pointsById.get(wireStart), junction, true);
  }

  function otherNetRoutes(from, to) {
    const joinedNets = new Set([netByEndpoint.get(from), netByEndpoint.get(to)]);
    return schematic.wires.filter((wire) => !joinedNets.has(netByEndpoint.get(wire.from)))
      .map((wire) => routesById.get(wire.id));
  }

  function routeConnection(from, to) {
    return findWireRoute(from, to, otherNetRoutes(from.id, to.id), board);
  }

  function selectTarget(id, additive) {
    wireCursor = null;
    if (additive) {
      if (isSelectable(id)) {
        if (selection.has(id)) selection.delete(id);
        else selection.add(id);
      }
      wireStart = null;
    } else if (pointsById.has(id)) {
      if (wireStart && wireStart !== id) {
        connect(wireStart, id);
        return;
      }
      selection = wireStart === id && isSelectable(id) ? new Set([id]) : new Set();
      wireStart = wireStart === id ? null : id;
    } else {
      selection = new Set([id]);
      wireStart = null;
    }
    renderInteraction();
  }

  function removeSelection() {
    if (deleteButton.disabled) return;
    commit(deleteSelection(schematic, selection));
  }

  function canvasPosition(event) {
    return new DOMPoint(event.clientX, event.clientY).matrixTransform(canvas.getScreenCTM().inverse());
  }

  function targetAtPointer(event) {
    const element = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-editor-target]');
    return canvas.contains(element) ? element.dataset.editorTarget : undefined;
  }

  function interactionTarget(event) {
    const target = event.target.closest('[data-editor-target]');
    if (!event.target.matches('.terminal-hit') || wireStart) return target;

    // A terminal's transparent hit area can cover a short wire entirely.
    let nearbyWire;
    for (const element of document.elementsFromPoint(event.clientX, event.clientY)) {
      if (!element.matches('.wire-hit') || !canvas.contains(element)) continue;
      const wire = element.closest('[data-editor-target]');
      if (selection.has(wire.dataset.editorTarget)) return wire;
      nearbyWire ??= wire;
    }
    return nearbyWire ?? target;
  }

  function beginDrag(event) {
    suppressClick = false;
    if (placement || drag || event.button !== 0) return;
    const additive = event.ctrlKey || event.metaKey;
    const target = interactionTarget(event);
    const id = target?.dataset.editorTarget;
    if (id && additive && !selection.has(id)) return;
    const movable = id && (!pointsById.has(id) || id.startsWith('junction-')
      || (id.startsWith('port:') && (selection.has(id) || event.target.closest('[data-move-port]'))));
    const kind = !id ? 'box' : movable ? 'move' : 'wire';
    drag = {
      id, kind, pointerId: event.pointerId, active: false,
      clientX: event.clientX, clientY: event.clientY,
      start: canvasPosition(event),
      ids: selection.has(id) ? new Set(selection) : new Set([id]),
      baseSelection: additive ? new Set(selection) : new Set(),
    };
    if (drag.ids.size === 1 && routesById.has(id)) {
      const wire = schematic.wires.find((item) => item.id === id);
      const route = routesById.get(id);
      drag.segment = segmentAt(route, drag.start);
      const obstacles = otherNetRoutes(wire.from, wire.to);
      // Keep a previously separated route clear, while allowing edits to older overlapping routes.
      if (!overlapsWireRoutes(route, obstacles)) drag.obstacles = obstacles;
    }
  }

  function previewMove(position) {
    let proposed;
    if (drag.segment) {
      const { axis, points } = drag.segment;
      const track = wireSegmentTrack(drag.segment, position[axis] - drag.start[axis], board);
      if (track === drag.segmentTrack) return;
      drag.segmentTrack = track;
      const route = moveWireSegment(drag.segment, track);
      if (drag.obstacles && overlapsWireRoutes(route, drag.obstacles)) {
        hint.textContent = 'Keep the wire clear of other nets.';
        return;
      }
      const bends = route.slice(1, -1).map(({ x, y }) => ({ x, y }));
      proposed = route === points ? schematic : {
        ...schematic,
        wires: schematic.wires.map((wire) => wire.id === drag.id ? { ...wire, bends } : wire),
      };
    } else {
      const { x, y } = fitMoveToCanvas(schematic, drag.ids, {
        x: Math.round((position.x - drag.start.x) / grid) * grid,
        y: Math.round((position.y - drag.start.y) / grid) * grid,
      }, grid, board);
      if (x === drag.offset?.x && y === drag.offset?.y) return;
      drag.offset = { x, y };
      proposed = x || y ? moveSelection(schematic, drag.ids, drag.offset) : schematic;
    }
    if (proposed === schematic || canMoveSelection(proposed, drag.ids, board)) {
      drag.layout = proposed;
      render();
    } else {
      hint.textContent = 'Keep the selection on the canvas with space around the terminals.';
    }
  }

  function movePointer(event) {
    const position = canvasPosition(event);
    if (placement) {
      cursor = snap(position, board, placement.pin);
      renderPreview();
      return;
    }
    if (drag?.pointerId === event.pointerId) {
      if (!drag.active && Math.hypot(event.clientX - drag.clientX, event.clientY - drag.clientY) >= 4) {
        drag.active = true;
        canvas.setPointerCapture(event.pointerId);
        wireCursor = null;
        wireStart = drag.kind === 'wire' ? drag.id : null;
        selection = drag.kind === 'move' ? drag.ids : new Set();
        renderInteraction();
      }
      if (drag.active) {
        if (drag.kind === 'box') {
          drag.box = selectionBox(drag.start, position);
          selection = new Set([...drag.baseSelection, ...itemsInBox(schematic, routesById, drag.box)]);
          renderInteraction();
          return;
        }
        if (drag.kind === 'move') {
          previewMove(position);
          return;
        }
      }
    }
    if (wireStart) {
      wireCursor = pointsById.get(targetAtPointer(event)) ?? position;
      renderPreview();
    }
  }

  function finishDrag(event) {
    if (drag?.pointerId !== event.pointerId) return;
    const { active, kind, id, layout } = drag;
    drag = null;
    if (!active) return;
    suppressClick = true;
    wireCursor = null;
    if (kind === 'box') {
      renderInteraction();
      return;
    }
    if (kind === 'wire') {
      const destination = targetAtPointer(event);
      if (destination !== id && pointsById.has(destination)) connect(id, destination);
      else if (document.elementFromPoint(event.clientX, event.clientY) === surface) {
        wireCursor = canvasPosition(event);
        renderInteraction();
      } else {
        wireStart = null;
        renderInteraction();
      }
      return;
    }

    if (layout && layout !== schematic) {
      commit(layout, selection);
    } else {
      render();
    }
  }

  function cancelDrag(event) {
    if (drag?.pointerId !== event.pointerId || (event.type === 'lostpointercapture' && event.target !== canvas)) return;
    clearInteraction();
    render();
  }

  function addJunction(wireId, position) {
    const wire = schematic.wires.find(({ id }) => id === wireId);
    const split = splitWire({
      wire, points: routesById.get(wireId), position,
      junctionId: `junction-${counters.junction + 1}`, secondWireId: `wire-${counters.wire + 1}`,
    });
    if (!split) {
      hint.textContent = 'Choose a grid point on the wire between its ends.';
      return;
    }
    counters.wire += 1;
    counters.junction += 1;
    commit({
      ...schematic,
      junctions: [...schematic.junctions, split.junction],
      wires: schematic.wires.flatMap((current) => current.id === wireId ? split.wires : [current]),
    });
  }

  function undo() {
    if (!history.length) return;
    const names = schematic.custom?.names;
    schematic = history.pop();
    clearInteraction();
    render();
    resizeCanvas();
    if (names !== schematic.custom?.names) renderPinChoices();
    saveDesign();
    onChange(schematic);
  }

  canvas.addEventListener('pointerdown', beginDrag);
  canvas.addEventListener('pointermove', movePointer);
  document.addEventListener('pointerup', finishDrag);
  document.addEventListener('pointercancel', cancelDrag);
  canvas.addEventListener('lostpointercapture', cancelDrag);
  canvas.addEventListener('click', (event) => {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    if (placement) {
      placeItem(snap(canvasPosition(event), board, placement.pin));
      return;
    }
    const additive = event.ctrlKey || event.metaKey;
    const target = interactionTarget(event);
    if (target) selectTarget(target.dataset.editorTarget, additive);
    else if (!additive && wireStart && event.target === surface) {
      wireCursor = canvasPosition(event);
      renderPreview();
    } else if (!additive) {
      selection = new Set();
      wireStart = null;
      wireCursor = null;
      renderInteraction();
    }
  });

  canvas.addEventListener('dblclick', (event) => {
    if (event.ctrlKey || event.metaKey || placement || drag) return;
    if (wireStart && event.target === surface) {
      finishAtJunction(canvasPosition(event));
      return;
    }
    const wire = interactionTarget(event)?.closest('.editor-wire');
    if (wire) addJunction(wire.dataset.editorTarget, canvasPosition(event));
  });

  for (const button of addButtons) {
    button.addEventListener('click', () => startPlacement({ type: button.dataset.deviceType }));
  }
  function renderPinChoices() {
    const ports = [...pointsById.values()].filter(({ id }) => isStarterPin(id));
    addPin.replaceChildren(new Option('Add pin…', ''), ...ports.map(({ label, id }) => new Option(label, id)));
  }
  addPin.addEventListener('change', () => {
    const pin = pointsById.get(addPin.value);
    if (pin) startPlacement({ pin });
    addPin.value = '';
  });
  deleteButton.addEventListener('click', removeSelection);
  clearButton.addEventListener('click', () => commit(emptySchematic(schematic.gateId, schematic.custom)));
  undoButton.addEventListener('click', undo);

  panel.addEventListener('keydown', (event) => {
    const { key, target } = event;
    const targetId = target.dataset.editorTarget;
    const activate = key === 'Enter' || key === ' ';
    if (key === 'Escape' && (selection.size || wireStart || placement || drag)) {
      clearInteraction();
      render();
    } else if (placement && target === surface && activate) {
      placeItem(cursor);
    } else if (placement && target === surface && key.startsWith('Arrow')) {
      const [dx, dy] = directionVectors[key.slice(5).toLowerCase()];
      cursor = snap({ x: cursor.x + dx * grid, y: cursor.y + dy * grid }, board, placement.pin);
      renderPreview();
    } else if (!placement && targetId && activate) {
      selectTarget(targetId, event.ctrlKey || event.metaKey);
    } else {
      return;
    }
    event.preventDefault();
  });

  document.addEventListener('keydown', (event) => {
    const editingText = event.target.isContentEditable || event.target.closest?.('input, textarea');
    if (editingText || event.defaultPrevented) return;
    if (event.key === 'Delete' && !deleteButton.disabled) {
      event.preventDefault();
      removeSelection();
    } else if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey
      && event.key.toLowerCase() === 'z' && history.length) {
      event.preventDefault();
      undo();
    }
  });

  render();
  resizeCanvas();
  renderPinChoices();
  showSaveStatus(restored.warning ?? (designs.size ? 'Restored from this browser' : undefined));
  new ResizeObserver(resizeCanvas).observe(drawing);
  window.addEventListener('resize', resizeCanvas);
  return {
    get schematic() { return schematic; },
    selectGate(gateId) {
      if (gateId === schematic.gateId) return;
      designs.set(schematic.gateId, { schematic, history, counters });
      ({ schematic, history, counters } = designs.get(gateId) ?? newDesign(gateId));
      clearInteraction();
      diagnosticEndpoints = new Set();
      wireVoltages = new Map();
      render();
      resizeCanvas();
      renderPinChoices();
      saveDesign();
      onChange(schematic);
    },
    setCustomInputs(names) {
      if (names.length === schematic.custom.names.length && names.every((name, index) => name === schematic.custom.names[index])) return;
      commit(withCustomInputNames(schematic, names));
    },
    setCustomExpected(index, value) {
      if (schematic.custom.expected[index] === value) return;
      const expected = schematic.custom.expected.map((old, row) => row === index ? value : old);
      commit({ ...schematic, custom: { ...schematic.custom, expected } });
    },
    showWireVoltages(levels = new Map()) {
      wireVoltages = levels;
      paintWireVoltages();
    },
    showDiagnostics(ids) {
      diagnosticEndpoints = new Set(ids);
      highlightEndpoints();
    },
    focusTerminal(id) {
      findTarget(id)?.focus();
    },
  };
}
