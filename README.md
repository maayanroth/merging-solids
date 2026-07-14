# Merging Solids

A 3D tool for potters designing **altered forms** — throw a set of identical pots, then cut and merge them into a single piece. Design a pot by its side profile, freeze copies of it, arrange them so they overlap, choose which parts of the overlap to cut away, and export a paper template to trace in the studio.

## Credit

This project is a fork of **[Cup Playground](https://github.com/mimming/cup-playground)** by [mimming](https://github.com/mimming). The profile editor, the revolve-to-solid geometry (`profile.js`, `cup.js`), and the overall two-screen design flow are its work — this fork keeps those first two screens and builds a pot-merging workflow on top of them.

Try the original, live: **<https://jen.run/tools/cup-playground/>**

## Run it

No build step. Serve this folder with any static web server:

```bash
python3 -m http.server 8011
```

Then open <http://localhost:8011/>. A server is required (a plain `file://` open will not work) because the page uses ES modules and fetches.

## Tests

The pure geometry (`profile.js`, `cup.js`) is unit-tested with **no dependencies and no build step** — just Node's built-in test runner (Node 18+):

```bash
npm test        # runs node --test on tests/unit/
```

The key invariant under test: `buildCupSolid` always produces a **watertight closed mesh**, which the upcoming boolean-cut stage depends on. New geometry (arrange, merge, template) should land with tests alongside it.

## Status

- **Phase 1 (baseline):** design a pot profile, preview it revolved in 3D, freeze copies.
- **Phase 2 (arrange):** place the frozen pots together on a shared 3D "table." Grab a pot and drag it directly — in **Move** it slides freely across the table (Shift-drag to raise/lower); in **Rotate**, dragging spins and tilts it. Drag empty space to orbit the camera. **Create new** designs another pot from scratch; **Duplicate** copies the selected one in place; **Edit** re-opens a pot in the editor to tweak it — either just that pot or every copy in its group; **Delete** removes it. A zoom slider on the preview and arrange screens.

Cut computation (boolean subtraction of the overlaps) and template export are next.
