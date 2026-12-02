import { connectedNets, deviceTerminals, deviceTypes, schematicEndpoints } from './schematic.js';
import { deleteSelection, fitMoveToCanvas, itemsInBox, moveSelection, selectionBox } from './selection.js';
import { directionVectors, splitWire, svgPath, wirePoints } from './wires.js';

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

function snap({ x, y }) {
  const clamp = (value, min, max) => Math.max(min, Math.min(max, Math.round(value / grid) * grid));
  return { x: clamp(x, 100, 420), y: clamp(y, 100, 300) };
}

function emptySchematic() {
  return { devices: [], wires: [], junctions: [], portPositions: {} };
}

function canPlaceDevice(schematic, device) {
  const overlaps = schematic.devices.some(({ id, x, y }) => id !== device.id
    && Math.abs(x - device.x) < 160 && Math.abs(y - device.y) < 100);
  const otherEndpoints = schematicEndpoints(schematic).filter(({ id }) => !id.startsWith(`${device.id}.`));
  return !overlaps && deviceTerminals(device).every((pin) =>
    !otherEndpoints.some(({ x, y }) => Math.hypot(pin.x - x, pin.y - y) < 16));
}

function canMoveSelection(schematic, ids) {
  const devices = schematic.devices.filter(({ id }) => ids.has(id));
  if (devices.some((device) => !canPlaceDevice(schematic, device))) return false;

  const points = schematicEndpoints(schematic);
  const endpointsFit = points.every((point) => !ids.has(point.id) || !points.some((other) => other.id !== point.id
    && Math.hypot(other.x - point.x, other.y - point.y) < 16));
  return endpointsFit && schematic.wires.every(({ bends }) => !bends?.some(({ x, y }) =>
    x < 0 || x > 560 || y < 0 || y > 400));
}

export function createEditor(panel, onChange) {
  const canvas = panel.querySelector('svg');
  const surface = panel.querySelector('#editor-surface');
  const devicePreview = panel.querySelector('#device-preview');
  const wirePreview = panel.querySelector('#wire-preview');
  const wireLayer = panel.querySelector('#wire-layer');
  const deviceLayer = panel.querySelector('#device-layer');
  const terminalLayer = panel.querySelector('#terminal-layer');
  const hint = panel.querySelector('#editor-hint');
  const boxPreview = panel.querySelector('#selection-box');
  const deleteButton = panel.querySelector('#delete-selection');
  const clearButton = panel.querySelector('#clear-schematic');
  const undoButton = panel.querySelector('#undo');
  const addButtons = panel.querySelectorAll('[data-device-type]');

  const history = [];
  const deviceNumbers = { p: 0, n: 0 };
  let wireNumber = 0;
  let junctionNumber = 0;
  let schematic = emptySchematic();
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
  const routesById = new Map();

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
    const visible = source && wireCursor && wireCursor.id !== source.id;
    wirePreview.setAttribute('d', visible ? svgPath(wirePoints(source, wireCursor)) : '');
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
      button.setAttribute('aria-pressed', String(placement === button.dataset.deviceType));
    }
    deleteButton.disabled = !selection.size || placement !== null;
    clearButton.disabled = !schematic.devices.length && !schematic.wires.length && !schematic.junctions.length
      && !Object.keys(schematic.portPositions).length;
    undoButton.disabled = history.length === 0;
    canvas.classList.toggle('dragging-element', Boolean(drag?.active && drag.kind === 'move'));

    let guidance = 'Ctrl-click or drag a box to select. Drag from a terminal to wire it. Double-click a wire to add a junction.';
    if (placement) {
      guidance = `Click to place the ${deviceTypes[placement].label}. Escape cancels.`;
    } else if (wireStart) {
      guidance = `Wiring from ${pointsById.get(wireStart).label}. Choose another terminal or junction.`;
    } else if (selection.size) {
      guidance = `${selection.size} selected. Drag the selection to move it, or press Delete to remove it.`;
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
    const netByEndpoint = new Map();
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
      const terminal = schematicButton(id, label, 'editor-terminal');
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
        terminal.append(svgElement('text', { y: direction === 'up' ? 28 : -19, class: 'port-label', 'data-move-port': '' }, label));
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
    return !pointsById.has(id) || id.startsWith('junction-');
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
    history.push(schematic);
    schematic = next;
    clearInteraction();
    selection = nextSelection;
    render();
    onChange(schematic);
  }

  function startPlacement(type) {
    clearInteraction();
    placement = type;
    cursor = { x: 260, y: type === 'p' ? 120 : 280 };
    devicePreview.replaceChildren(...deviceSymbol({ type }));
    renderInteraction();
    surface.focus({ preventScroll: true });
  }

  function placeDevice(position) {
    const type = placement;
    const device = { id: `${deviceTypes[type].prefix}${deviceNumbers[type] + 1}`, type, ...position };
    if (!canPlaceDevice(schematic, device)) {
      hint.textContent = 'Choose an open position with space around the terminals.';
      return;
    }
    deviceNumbers[type] += 1;
    commit({ ...schematic, devices: [...schematic.devices, device] });
  }

  function connect(from, to) {
    const existing = schematic.wires.find((wire) => (wire.from === from && wire.to === to)
      || (wire.from === to && wire.to === from));
    if (existing) {
      selection = new Set([existing.id]);
      wireStart = null;
      wireCursor = null;
      renderInteraction();
      return;
    }
    commit({ ...schematic, wires: [...schematic.wires, { id: `wire-${++wireNumber}`, from, to }] });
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

  function interactionTarget(event, additive) {
    const target = event.target.closest('[data-editor-target]');
    if (!event.target.matches('.terminal-hit') || wireStart) return target;

    // A terminal's transparent hit area can cover a short wire entirely.
    for (const element of document.elementsFromPoint(event.clientX, event.clientY)) {
      if (!element.matches('.wire-hit') || !canvas.contains(element)) continue;
      const wire = element.closest('[data-editor-target]');
      if (additive || selection.has(wire.dataset.editorTarget)) return wire;
    }
    return target;
  }

  function beginDrag(event) {
    suppressClick = false;
    if (placement || drag || event.button !== 0) return;
    const additive = event.ctrlKey || event.metaKey;
    const target = interactionTarget(event, additive);
    const id = target?.dataset.editorTarget;
    if (id && additive && !selection.has(id)) return;
    const movingPort = Boolean(event.target.closest('[data-move-port]'));
    const kind = !id ? 'box' : movingPort || isSelectable(id) ? 'move' : 'wire';
    drag = {
      id, kind, pointerId: event.pointerId, active: false,
      clientX: event.clientX, clientY: event.clientY,
      start: canvasPosition(event),
      ids: selection.has(id) ? new Set(selection) : new Set([id]),
      baseSelection: additive ? new Set(selection) : new Set(),
      movingPort,
    };
  }

  function movePointer(event) {
    const position = canvasPosition(event);
    if (placement) {
      cursor = snap(position);
      renderPreview();
      return;
    }
    if (drag?.pointerId === event.pointerId) {
      if (!drag.active && Math.hypot(event.clientX - drag.clientX, event.clientY - drag.clientY) >= 4) {
        drag.active = true;
        canvas.setPointerCapture(event.pointerId);
        wireCursor = null;
        wireStart = drag.kind === 'wire' ? drag.id : null;
        selection = drag.kind === 'move' && !drag.movingPort ? drag.ids : new Set();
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
          const { x, y } = fitMoveToCanvas(schematic, drag.ids, {
            x: Math.round((position.x - drag.start.x) / grid) * grid,
            y: Math.round((position.y - drag.start.y) / grid) * grid,
          }, grid);
          if (x === drag.offset?.x && y === drag.offset?.y) return;
          drag.offset = { x, y };
          const proposed = x || y ? moveSelection(schematic, drag.ids, drag.offset) : schematic;
          if (proposed === schematic || canMoveSelection(proposed, drag.ids)) {
            drag.layout = proposed;
            render();
          } else {
            hint.textContent = 'Keep the selection on the canvas with space around the terminals.';
          }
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
      else {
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
      junctionId: `junction-${junctionNumber + 1}`, secondWireId: `wire-${wireNumber + 1}`,
    });
    if (!split) return;
    wireNumber += 1;
    junctionNumber += 1;
    commit({
      ...schematic,
      junctions: [...schematic.junctions, split.junction],
      wires: schematic.wires.flatMap((current) => current.id === wireId ? split.wires : [current]),
    });
  }

  function undo() {
    if (!history.length) return;
    schematic = history.pop();
    clearInteraction();
    render();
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
      placeDevice(snap(canvasPosition(event)));
      return;
    }
    const additive = event.ctrlKey || event.metaKey;
    const target = interactionTarget(event, additive);
    if (target) selectTarget(target.dataset.editorTarget, additive);
    else if (!additive) {
      selection = new Set();
      wireStart = null;
      wireCursor = null;
      renderInteraction();
    }
  });

  canvas.addEventListener('dblclick', (event) => {
    const wire = event.target.closest('.editor-wire');
    if (wire && !event.ctrlKey && !event.metaKey && !placement && !drag) {
      addJunction(wire.dataset.editorTarget, canvasPosition(event));
    }
  });

  for (const button of addButtons) {
    button.addEventListener('click', () => startPlacement(button.dataset.deviceType));
  }
  deleteButton.addEventListener('click', removeSelection);
  clearButton.addEventListener('click', () => commit(emptySchematic()));
  undoButton.addEventListener('click', undo);

  panel.addEventListener('keydown', (event) => {
    const { key, target } = event;
    const targetId = target.dataset.editorTarget;
    const activate = key === 'Enter' || key === ' ';
    if (key === 'Escape' && (selection.size || wireStart || placement || drag)) {
      clearInteraction();
      render();
    } else if (placement && target === surface && activate) {
      placeDevice(cursor);
    } else if (placement && target === surface && key.startsWith('Arrow')) {
      const [dx, dy] = directionVectors[key.slice(5).toLowerCase()];
      cursor = snap({ x: cursor.x + dx * grid, y: cursor.y + dy * grid });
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
  return {
    get schematic() { return schematic; },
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
