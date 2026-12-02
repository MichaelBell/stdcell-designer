# Standard Cell Designer implementation plan

## First release

Build a web app for small, single-output combinational CMOS gates. Users can select a target such as an inverter, NAND, or NOR, or define a complete truth table with a small number of named inputs. They can place pMOS and nMOS symbols, connect their terminals to each other and to named inputs, the output, VDD, and GND, then run **Verify**. Presets supply the target truth table. A separate worked inverter can show a finished circuit without giving away the other presets.

Show expected output, measured voltage, interpreted logic value, and pass or fail for each input combination. Distinguish intermediate voltage, wiring errors, and simulation errors in the results. Provide model assumptions, supply and threshold values, and the generated SPICE netlist in an optional details view. Start with a bundled generic MOSFET model pair and default dimensions. Defer physical layout, sequential circuits, and timing, power, and process-corner characterization until the core workflow is usable.

SiliWiz provides a reference for editing a circuit and inspecting simulation feedback in the browser. Here, the truth table is the test specification and the schematic supplies the device connectivity. [SiliWiz repository](https://github.com/TinyTapeout/siliwiz) · [CMOS inverter lesson](https://www.tinytapeout.com/siliwiz/cmosinverter/)

## Proposed architecture

- **Design document.** Use a versioned TypeScript data model for the truth table, device instances, ports, terminal connections, and schematic geometry. Keep electrical connectivity independent of symbol coordinates. Compile connections into a normalized netlist with stable IDs so edits, diagnostics, and a future layout tool can refer to the same devices and nets. Represent all four MOS terminals in the electrical model. Give pMOS and nMOS visible default bulk ties to VDD and GND respectively.
- **Schematic editor.** The grid-based SVG editor supports cursor previews, dragging devices and wires, explicit junctions, wire deletion, and undo. Electrical connections are defined by shared endpoints. Highlight a selected net in a later iteration so users can inspect what is connected.
- **Validation and netlisting.** Check for missing ports, incomplete transistor connections, unconnected output, or conflicting driven nets before invoking SPICE. Use generated node names and device IDs in SPICE and map diagnostics back to the names and symbols the user sees.
- **Simulation runner.** The prototype uses SiliWiz's prebuilt minimal ngspice WebAssembly module in a Web Worker. The runner accepts the transistor circuit compiled from the schematic and the target truth table. [SiliWiz ngspice build](https://github.com/TinyTapeout/siliwiz/tree/e3863bb6af6ba54da912b5328d3ec9f39847f061/src/sim/spice) · [ngspice documentation](https://ngspice.sourceforge.io/docs.html)

## Verification method

Run an independent DC operating-point analysis for each input row. Drive inputs at 0 V or VDD and compare the output against documented low and high thresholds tied to VDD. A voltage between the thresholds is indeterminate. Start with a small input limit, such as four inputs, to keep both the table and the number of simulations manageable. [ngspice operating-point analysis](https://ngspice.sourceforge.io/docs/ngspice-manual.pdf#page=327)

A converged operating point can produce an apparently valid voltage at a floating output. The prototype repeats each run with a 100 MΩ pull to GND and to VDD. It marks a row indeterminate if either pull changes the unloaded logic classification. The resistor value was checked against the shipped generic 1.8 V models and the milestone circuits. Treat convergence failures as simulation errors. Keep the result tied to the design revision that produced it so edits cannot leave old results appearing current.

## Milestones

1. **Prove the simulation path — complete.** The inverter passed both rows, the NAND passed all four, a deliberately wrong NAND expectation failed only the altered row, and an off nMOS with a floating drain was classified as indeterminate. All four cases ran through the browser worker in Firefox and are repeatable with `npm test` against the same WebAssembly binary and verifier.
2. **Build the inverter workflow — complete.** Users can place pMOS and nMOS devices on a blank schematic, wire their terminals, and verify both inverter truth-table rows. Open terminals and shorted driven ports are highlighted and linked from diagnostics. Firefox verified building, breaking, repairing, moving, and undoing edits on the inverter.
3. **Support custom gates — complete.** The editor offers inverter, NAND, NOR, and editable custom truth tables with one to four named inputs. It supports explicit junctions and keeps crossing wires on separate nets. It saves each target's schematic, custom truth table, and active target in browser storage. Firefox verified a drawn NOR and named custom gate, edits and undo, and restoration after reload.
4. **Polish the first release.** Add the worked inverter and expandable simulation details. Walk through the first-run flow with a learner and have an engineer inspect a failing circuit using the voltage readings and generated SPICE.

## Decisions to revisit

- Choose the frontend framework when scaffolding the app. The schematic editor prototype should drive the choice if a candidate makes terminal snapping, net highlighting, or undo difficult.
- Decide whether to expose W/L sizing in the first release. Start with fixed defaults and show the values used in simulation. Confirm whether engineers need to change them to get value from the first release.
- Revisit foundry models and physical layout only when there is a target process. A future layout tool can use the normalized netlist as the schematic reference for connectivity comparison and feed an extracted netlist back into verification.
