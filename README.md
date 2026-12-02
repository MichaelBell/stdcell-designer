# Standard cell designer

This is a webapp that helps you to design logic gates from MOSFETs.

The idea is to:
- Create or select a truth table
- Wire up some MOSFETs to implement the required truth table
- Verify using spice whether the circuit behaves as expected

## Run the inverter prototype

From the repository root, run `npm run dev` with Node.js and Python 3 installed. Open [the local app](http://127.0.0.1:8000/) to start with a blank schematic and four ports.

1. Choose **Add pMOS** or **Add nMOS** and click the canvas to place the symbol that follows the cursor. Place the pMOS above the center and the nMOS below it. With a keyboard, use the arrow keys to position the symbol and Enter to place it.
2. Drag from one terminal to another, or click the two terminals in sequence. Connect both gates (G) to A and both drains (D) to Y. Connect the pMOS source (S) to VDD and the nMOS source to GND. The bulk ties are built into the symbols.
3. Choose **Verify inverter**. A working inverter should measure about 1.8 V for input 0 and about 0 V for input 1. If a wire is missing, the diagnostics highlight the affected terminals.

Double-click a wire to add a junction for a branch. Ctrl-click (Cmd-click on macOS) to toggle devices, junctions, and wires in the selection, or drag a box from an empty area to select enclosed items. Drag any selected item to move the group, or use **Remove** or Delete to remove it. Wires stay attached to their terminals during a move. Drag a port label to move the port separately.

**Clear** resets the schematic to the four starter ports. Press Ctrl+Z or choose **Undo** to restore the circuit after clearing it or to reverse another edit.

After verification, select a truth-table row to color the wires for that input. Red means logic high and black means logic low. Yellow marks a drive conflict, intermediate voltage, or a net sensitive to a weak pull. Editing the schematic returns the wires to dark blue.

The simulator measures unloaded voltages and MOSFET drain currents. It flags paths between opposing drivers whose MOSFETs each carry at least 1 µA in the unloaded circuit. It also applies separate 100 MΩ pulls to check whether passive nets hold their logic levels. Expand **Simulation details** to inspect the unloaded testbench and the ngspice runs for the output checks.

The app serves static files from `public/` and runs ngspice in a browser Web Worker. The bundled engine comes from the [SiliWiz ngspice build at `e3863bb`](https://github.com/TinyTapeout/siliwiz/tree/e3863bb6af6ba54da912b5328d3ec9f39847f061/src/sim/spice), based on the [minimal-ngspice branch](https://sourceforge.net/p/ngspice/ngspice/ci/minimal-ngspice/tree/). The WebAssembly binary is unchanged. The JavaScript loader resolves the binary with a relative URL for use without a bundler. [Loader license](public/vendor/ngspice/LICENSE.txt) · [ngspice licensing](public/vendor/ngspice/COPYING)

Run `npm test` to exercise the same WebAssembly engine and verifier in Node.js. The tests cover the simulation proof cases, compilation of a drawn inverter, junction branches and crossings, open terminals, shorted ports, and per-row wire voltages.
