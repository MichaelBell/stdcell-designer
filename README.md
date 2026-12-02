# Standard cell designer

This is a webapp that helps you to design logic gates from MOSFETs.

The idea is to:
- Create or select a truth table
- Wire up some MOSFETs to implement the required truth table
- Verify using spice whether the circuit behaves as expected

The project was implemented by Codex.  The spice model is using the wasm build from [siliwiz](https://github.com/TinyTapeout/siliwiz/), which is also definitely worth a look.

## Run the schematic editor

From the repository root, run `npm run dev` with Node.js and Python 3 installed. Open [the local app](http://127.0.0.1:8000/) and choose an inverter, NAND, NOR, or **Custom gate** under **Target gate**. Each target has its own drawing. The app saves drawings and the custom truth table in this browser and restores the last active target on reload. Undo history and simulation results are kept for the current page session. The canvas grows and shrinks at the same drawing scale whenever the circuit fits. It scales down to show the full design when the window becomes too small.

1. Choose **Add pMOS** or **Add nMOS** and click the canvas to place the symbol that follows the cursor. Place the pMOS above the center and the nMOS below it. With a keyboard, use the arrow keys to position the symbol and Enter to place it.
2. Drag from one terminal to another, or click the two terminals in sequence. Connect both gates (G) to A and both drains (D) to Y. Connect the pMOS source (S) to VDD and the nMOS source to GND. The bulk ties are built into the symbols.
3. Choose **Verify inverter**. A working inverter should measure about 1.8 V for input 0 and about 0 V for input 1. If a wire is missing, the diagnostics highlight the affected terminals.

For NAND, connect two pMOS in parallel from VDD to Y and two nMOS in series from Y to GND. Each input drives one pMOS gate and one nMOS gate. **Verify NAND** checks all four combinations of A and B.

For NOR, connect two pMOS in series from VDD to Y and two nMOS in parallel from Y to GND. **Verify NOR** expects Y high only when both inputs are low.

For a custom gate, enter one to four comma-separated input names and click **Apply**. Set **Expected Y** to 0 or 1 for every row before verifying. Renaming an input keeps its wiring and pin copies. Changing the input count clears the expected outputs and removes wiring to any input positions dropped from the end of the list. **Undo** restores the previous table and wiring.

Double-click an existing wire to add a junction along it. To end a new wire at a junction, double-click empty canvas while its preview is active. If you started by dragging, release over empty canvas to keep the preview active for the double-click.

Ctrl-click (Cmd-click on macOS) to toggle devices, junctions, wires, and pins in the selection, or drag a box from an empty area to select enclosed items. Drag any selected item to move the group with its wires attached. **Remove** and Delete remove selected devices, junctions, wires, and pin copies. Drag a pin label to move the pin separately.

Starter pins sit near the canvas edges when there is room. Unused starter pins follow the edges as the canvas resizes. A pin keeps its schematic position once it is wired or moved.

Use **Add pin…** to place another instance of any starter pin for the current gate. Same-name pins share a net, so you can wire nearby terminals to a copy without drawing a wire to the original. Copies can be moved or removed independently.

Drag a section of a single wire sideways to reshape it with both ends fixed. New wire routes, junctions, and dragged segments snap to the same 10-unit routing grid, half the spacing of the visible placement grid. New wires take a detour around shared segments on other nets. They can cross other nets at right angles or share segments with their own net.

**Clear** resets the active schematic to its starter ports. Press Ctrl+Z or choose **Undo** to restore the circuit after clearing it or to reverse another edit.

After verification, select a truth-table row to color the wires for that input. Red means logic high and black means logic low. Yellow marks a drive conflict, intermediate voltage, or a net sensitive to a weak pull. Editing the schematic returns the wires to dark blue.

The simulator measures unloaded voltages and MOSFET drain currents. It flags paths between opposing drivers whose MOSFETs each carry at least 1 µA in the unloaded circuit. It also applies separate 100 MΩ pulls to check whether passive nets hold their logic levels. Expand **Simulation details** to inspect the unloaded testbench and the ngspice runs for the output checks.

The app serves static files from `public/` and runs ngspice in a browser Web Worker. The bundled engine comes from the [SiliWiz ngspice build at `e3863bb`](https://github.com/TinyTapeout/siliwiz/tree/e3863bb6af6ba54da912b5328d3ec9f39847f061/src/sim/spice), based on the [minimal-ngspice branch](https://sourceforge.net/p/ngspice/ngspice/ci/minimal-ngspice/tree/). The WebAssembly binary is unchanged. The JavaScript loader resolves the binary with a relative URL for use without a bundler. [Loader license](public/vendor/ngspice/LICENSE.txt) · [ngspice licensing](public/vendor/ngspice/COPYING)

Run `npm test` to exercise the same WebAssembly engine and verifier in Node.js. The tests cover inverter, NAND, NOR, and custom circuits, browser workspace storage, junction branches and crossings, open terminals, shorted ports, and per-row wire voltages.
