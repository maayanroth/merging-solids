// merging-solids — forked from Cup Playground's first two screens.
//
// Screen 1 (edit): sketch a pot's side profile as a mirrored chain of
// line/curve nodes; profile.js fairs it into a corner-free outline.
// Screen 2 (preview): revolve that profile into a watertight solid via
// cup.js buildCupSolid, orbit it in 3D, then FREEZE it — locking the shape
// and pushing a copy onto the arrange stage (built in a later phase).
//
// Dropped from the original: texture band, texture-playground handoff,
// STL/3MF export, slip-cast mold pipeline. Kept: the proven editor + revolve.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { buildCupSolid, buildFilledSolid, interiorVolume } from './cup.js';
import { R_MAX, H_MAX, MIN_R, GRID, snapToGrid, midpoint, isStraight,
         chainOutline, toProfile, dims, defaultChain } from './profile.js';
import { profileMaxRadius, initialLayout, applyMatrixToPositions } from './arrange.js';
import { boundingBox, chunkPairs, meshVolume, centroid } from './merge.js';
import { Brush, Evaluator, ADDITION, INTERSECTION, SUBTRACTION } from 'three-bvh-csg';

const $ = s => document.querySelector(s);
const SVGNS = 'http://www.w3.org/2000/svg';

// Units: the geometry is all in mm; the studio works in inches, so convert only
// at the display/input edges. `fmtIn` is a length (mm → in, 2 dp); `flOz` is a
// liquid capacity and `cuIn` a solid volume, both from mm³.
const MM_PER_IN = 25.4;
const inch = mm => mm / MM_PER_IN;
const fmtIn = mm => (mm / MM_PER_IN).toFixed(2);
const flOz = mm3 => mm3 / 29573.53;         // mm³ → US fluid ounces
const cuIn = mm3 => mm3 / 16387.064;        // mm³ → cubic inches

// Editor space: 1 unit = 1 mm, with a small margin around the drawable region.
// The viewBox is sized from the r/height limits so a wider R_MAX just widens the
// canvas. Axis down the middle, base near the bottom; r out from the axis, y up.
const EDGE = 10;                     // margin (mm) around the drawable region
const AXIS = R_MAX + EDGE;           // revolve axis, horizontally centred
const BASE = H_MAX + EDGE;           // base line
const VBW = 2 * AXIS, VBH = BASE + EDGE;   // editor viewBox size (mm)
const sx = (r, side) => AXIS + side * r;
const sy = y => BASE - y;

const state = {
    ...defaultChain(),   // nodes, ctrls
    sel: null,           // selected node index (for Delete)
    grid: true,          // snap nodes to the GRID
};
let undoStack = [];
const cup = { wall: 2.5, foot: 3, rim: 5 };   // revolve options (mm)
let profile = null;                            // toProfile() result while previewing
let solid = null;                              // buildCupSolid() result

// Frozen pots the arrange stage copies/merges. Each: { id, profile, opts,
// color, mesh } — mesh is built lazily on the arrange scene and its
// position/quaternion carry the pose. Distinct hues so overlaps read clearly.
// Each pot also carries `chain` (the editable nodes/ctrls, so it can be
// re-opened in the editor) and `group` (a lineage id shared by duplicates, so
// an edit can target one pot or all its copies).
const frozen = [];
let potSeq = 0;
let groupSeq = 0;
const PALETTE = [0xe06c75, 0x98c379, 0x61afef, 0xe5c07b, 0xc678dd, 0x56b6c2];
const nextColor = () => PALETTE[frozen.length % PALETTE.length];

// What the editor is currently doing: designing a brand-new pot, or editing an
// existing one (with a scope of just that pot or every copy in its group).
let editTarget = { mode: 'new' };   // { mode: 'new' } | { mode: 'existing', potId }
let editScope = 'all';              // 'all' | 'this' — used when committing an edit

const cloneChain = c => ({
    nodes: c.nodes.map(n => ({ r: n.r, y: n.y })),
    ctrls: c.ctrls.map(k => (k ? { cr: k.cr, cy: k.cy } : null)),
});

const svg = $('#editor'), gGrid = $('#grid'), gArt = $('#art'), gHandles = $('#handles');
svg.setAttribute('viewBox', `0 0 ${VBW} ${VBH}`);   // sized from the r/height limits

// ── helpers ───────────────────────────────────────────────
function el(tag, attrs) {
    const e = document.createElementNS(SVGNS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    return e;
}

function toLocal(e) {
    const p = svg.createSVGPoint();
    p.x = e.clientX; p.y = e.clientY;
    const l = p.matrixTransform(svg.getScreenCTM().inverse());
    return { x: l.x, y: l.y };
}

// Pointer → cup space. |x − axis| mirrors the two halves onto one chain.
function cupPt(e) {
    const l = toLocal(e);
    return {
        r: Math.min(R_MAX, Math.abs(l.x - AXIS)),
        y: Math.max(0, Math.min(H_MAX, BASE - l.y)),
    };
}

function snapNode(pt) {
    const g = state.grid ? GRID : 0;
    return {
        r: Math.max(MIN_R, Math.min(R_MAX, snapToGrid(pt.r, g))),
        y: Math.max(0, Math.min(H_MAX, snapToGrid(pt.y, g))),
    };
}

const ctrlPos = i => state.ctrls[i] || midpoint(state.nodes[i], state.nodes[i + 1]);

function snapshot() {
    undoStack.push(JSON.stringify({ nodes: state.nodes, ctrls: state.ctrls }));
    if (undoStack.length > 100) undoStack.shift();
}

// ── mutations ─────────────────────────────────────────────
function addNode(pt) {
    const n = state.nodes;
    if (n.length === 0) { n.push(pt); return; }
    const dFirst = Math.hypot(pt.r - n[0].r, pt.y - n[0].y);
    const dLast  = Math.hypot(pt.r - n[n.length - 1].r, pt.y - n[n.length - 1].y);
    if (n.length > 1 && dFirst < dLast) { n.unshift(pt); state.ctrls.unshift(null); }
    else { n.push(pt); state.ctrls.push(null); }
}

function deleteSel() {
    if (state.sel == null) return;
    snapshot();
    const i = state.sel, last = state.nodes.length - 1;
    state.nodes.splice(i, 1);
    if (i === 0) state.ctrls.shift();
    else if (i === last) state.ctrls.pop();
    else { state.ctrls.splice(i, 1); state.ctrls[i - 1] = null; }
    state.sel = null;
    render();
}

function doDelete() {
    if (state.sel != null) return deleteSel();
    if (state.nodes.length) { state.sel = state.nodes.length - 1; deleteSel(); }
}

// ── render ────────────────────────────────────────────────
function chainD(side) {
    const n = state.nodes;
    if (n.length < 2) return '';
    let d = `M${sx(n[0].r, side)} ${sy(n[0].y)}`;
    for (let i = 0; i < n.length - 1; i++) {
        const c = state.ctrls[i];
        d += c && !isStraight(c, n[i], n[i + 1])
            ? `Q${sx(c.cr, side)} ${sy(c.cy)} ${sx(n[i + 1].r, side)} ${sy(n[i + 1].y)}`
            : `L${sx(n[i + 1].r, side)} ${sy(n[i + 1].y)}`;
    }
    return d;
}

const polyD = (pts, side) =>
    pts.map((p, i) => `${i ? 'L' : 'M'}${sx(p.r, side)} ${sy(p.y)}`).join('');

function render() {
    // grid (¼-inch minor, 1-inch major = every 4th line, axis + base emphasized)
    gGrid.innerHTML = '';
    for (let i = 1, k = GRID; k <= R_MAX; i++, k += GRID) {
        const cls = i % 4 ? 'g-minor' : 'g-major';
        gGrid.appendChild(el('line', { x1: AXIS - k, y1: EDGE, x2: AXIS - k, y2: BASE, class: cls }));
        gGrid.appendChild(el('line', { x1: AXIS + k, y1: EDGE, x2: AXIS + k, y2: BASE, class: cls }));
    }
    for (let i = 1, k = GRID; k <= H_MAX; i++, k += GRID) {
        gGrid.appendChild(el('line', { x1: EDGE, y1: sy(k), x2: VBW - EDGE, y2: sy(k), class: i % 4 ? 'g-minor' : 'g-major' }));
    }
    gGrid.appendChild(el('line', { x1: AXIS, y1: 4, x2: AXIS, y2: VBH - 4, class: 'g-axis' }));
    gGrid.appendChild(el('line', { x1: EDGE, y1: BASE, x2: VBW - EDGE, y2: BASE, class: 'g-base' }));

    // art: faired outline on both sides + a soft silhouette fill between them
    gArt.innerHTML = '';
    const outline = chainOutline(state.nodes, state.ctrls);
    if (outline.length > 1) {
        const silhouette = polyD(outline, 1) + polyD(outline.slice().reverse(), -1).replace('M', 'L') + 'Z';
        gArt.appendChild(el('path', { d: silhouette, class: 'silhouette' }));
        gArt.appendChild(el('path', { d: polyD(outline, 1), class: 'outline' }));
        gArt.appendChild(el('path', { d: polyD(outline, -1), class: 'outline' }));
    }
    for (const side of [1, -1]) {
        const d = chainD(side);
        if (d) gArt.appendChild(el('path', { d, class: 'construction' }));
    }

    // handles, mirrored — either side's copy drags the same node/control
    gHandles.innerHTML = '';
    for (const side of [1, -1]) {
        for (let i = 0; i < state.nodes.length - 1; i++) {
            const c = ctrlPos(i);
            const curved = state.ctrls[i] && !isStraight(state.ctrls[i], state.nodes[i], state.nodes[i + 1]);
            const h = el('circle', { cx: sx(c.cr, side), cy: sy(c.cy), r: 4.5, class: 'ctrl-handle' + (curved ? ' curved' : '') });
            h.dataset.kind = 'ctrl'; h.dataset.i = i;
            gHandles.appendChild(h);
        }
        state.nodes.forEach((n, i) => {
            const a = el('circle', { cx: sx(n.r, side), cy: sy(n.y), r: 6, class: 'anchor' + (state.sel === i ? ' sel' : '') });
            a.dataset.kind = 'node'; a.dataset.i = i;
            gHandles.appendChild(a);
        });
    }

    // readout + gating
    const dm = dims(outline);
    $('#dims-out').textContent = dm ? `⌀ ${fmtIn(dm.maxD)} in · h ${fmtIn(dm.height)} in` : '';
    $('#b-preview').disabled = !toProfile(state.nodes, state.ctrls);
    $('#empty-hint').style.display = state.nodes.length ? 'none' : '';
}

// ── pointer interaction ───────────────────────────────────
let drag = null;   // { kind, i, snapped }

svg.addEventListener('pointerdown', e => {
    e.preventDefault();
    const t = e.target;
    if (t.dataset && t.dataset.kind) {
        drag = { kind: t.dataset.kind, i: +t.dataset.i, snapped: false };
        if (drag.kind === 'node') { state.sel = drag.i; render(); }
        svg.setPointerCapture(e.pointerId);
        return;
    }
    snapshot();
    addNode(snapNode(cupPt(e)));
    state.sel = null;
    render();
});

svg.addEventListener('pointermove', e => {
    if (!drag) return;
    if (!drag.snapped) { snapshot(); drag.snapped = true; }
    if (drag.kind === 'node') {
        state.nodes[drag.i] = snapNode(cupPt(e));
    } else {
        // Curve handles move freely (no grid); near the midpoint they snap straight.
        const pt = cupPt(e);
        const m = midpoint(state.nodes[drag.i], state.nodes[drag.i + 1]);
        state.ctrls[drag.i] = Math.hypot(pt.r - m.cr, pt.y - m.cy) < 2.5
            ? null
            : { cr: Math.max(MIN_R, pt.r), cy: pt.y };
    }
    render();
});

function endDrag(e) { if (drag) { try { svg.releasePointerCapture(e.pointerId); } catch {} drag = null; } }
svg.addEventListener('pointerup', endDrag);
svg.addEventListener('pointercancel', endDrag);

// ── toolbar ───────────────────────────────────────────────
$('#b-del').addEventListener('click', doDelete);
$('#b-undo').addEventListener('click', () => {
    if (!undoStack.length) return;
    const s = JSON.parse(undoStack.pop());
    state.nodes = s.nodes; state.ctrls = s.ctrls;
    state.sel = null;
    render();
});
$('#b-clear').addEventListener('click', () => {
    if (!state.nodes.length || confirm('Clear the profile?')) {
        snapshot();
        state.nodes = []; state.ctrls = []; state.sel = null;
        render();
    }
});
$('#grid-on').addEventListener('change', e => { state.grid = e.target.checked; render(); });

document.addEventListener('keydown', e => {
    if (e.target.closest('input, textarea, select')) return;
    if (!$('#edit-panel').classList.contains('active')) return;
    if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); doDelete(); }
    else if (e.key === 'Escape') { state.sel = null; render(); }
});

// ── panels ────────────────────────────────────────────────
function showPanel(id) {
    document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
    $(id).classList.add('active');
}

$('#b-preview').addEventListener('click', showPreview);
$('#b-back').addEventListener('click', () => {
    if (renderer) renderer.setAnimationLoop(null);
    showPanel('#edit-panel');
});

// ── three.js preview ──────────────────────────────────────
const previewCanvas = $('#preview-canvas');
let renderer = null, scene, camera, controls, mesh = null, material;

// Shared scene boilerplate (renderer + scene + camera + orbit + lights) for
// both the preview and the arrange viewers. Key light from above/front, fill
// from below/opposite so a foot recess reads as depth, not shadow.
function createViewer(canvas, bg) {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(bg);
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 4000);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    scene.add(new THREE.AmbientLight(0xffffff, 0.4));
    const key = new THREE.DirectionalLight(0xffffff, 1.0);
    key.position.set(80, 160, 120);
    const fill = new THREE.DirectionalLight(0xffffff, 0.45);
    fill.position.set(-70, -60, -90);
    scene.add(key, fill);
    return { renderer, scene, camera, controls };
}

// Wire a range slider to a viewer's zoom (OrbitControls dolly). The slider maps
// to camera distance around the framed distance; call reframe() after framing
// to recentre the range, and the slider mirrors wheel-zoom via the 'change'
// event. getView returns { camera, controls } or null before the viewer exists.
function makeZoom(sliderSel, getView) {
    const slider = $(sliderSel);
    let lo = 1, hi = 10;                      // near / far distance limits (mm)
    const dist = () => { const v = getView(); return v.camera.position.distanceTo(v.controls.target); };
    const apply = t => {                      // t=1 → closest (zoom in), t=0 → farthest
        const v = getView(); if (!v) return;
        const d = hi - t * (hi - lo);
        const dir = v.camera.position.clone().sub(v.controls.target).normalize();
        v.camera.position.copy(v.controls.target).addScaledVector(dir, d);
        v.controls.update();
    };
    const sync = () => { slider.value = Math.min(1, Math.max(0, (hi - dist()) / (hi - lo))); };
    slider.addEventListener('input', () => apply(parseFloat(slider.value)));
    return {
        reframe() {                           // recentre the zoom range on the framed distance
            const v = getView(); if (!v) return;
            const d = dist();
            lo = d * 0.35; hi = d * 2.6;
            v.controls.minDistance = lo; v.controls.maxDistance = hi;   // wheel respects the same range
            sync();
        },
        sync,
    };
}

const previewZoom = makeZoom('#preview-zoom', () => renderer ? { camera, controls } : null);

function initThree() {
    if (renderer) return;
    ({ renderer, scene, camera, controls } = createViewer(previewCanvas, 0x0f1215));
    material = new THREE.MeshStandardMaterial({ color: 0xc9c4b6, roughness: 0.85, metalness: 0, side: THREE.DoubleSide });
    controls.addEventListener('change', previewZoom.sync);
    new ResizeObserver(resizePreview).observe(previewCanvas);
}

function resizePreview() {
    if (!renderer) return;
    const w = previewCanvas.clientWidth, h = previewCanvas.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
}

function frameCamera(span, centerY) {
    const d = span * 1.4;
    camera.position.set(d * 0.65, centerY + d * 0.5, d * 0.65);
    camera.near = Math.max(0.05, span / 100);
    camera.far = span * 60;
    camera.updateProjectionMatrix();
    controls.target.set(0, centerY, 0);
    controls.update();
}

function rebuildSolid() {
    profile = toProfile(state.nodes, state.ctrls);
    if (!profile) return false;
    initThree();
    solid = buildCupSolid(profile, null, { segments: 180, wall: cup.wall, rim: cup.rim, foot: cup.foot });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(solid.positions, 3));
    geo.setIndex(new THREE.BufferAttribute(solid.indices, 1));
    geo.computeVertexNormals();
    if (mesh) { mesh.geometry.dispose(); mesh.geometry = geo; }
    else { mesh = new THREE.Mesh(geo, material); scene.add(mesh); }

    const H = profile[profile.length - 1].y + cup.rim;
    const maxD = 2 * Math.max(...profile.map(p => p.r));
    const mm3 = interiorVolume(profile, { wall: cup.wall, foot: cup.foot, rim: cup.rim });
    $('#preview-dims').textContent = `⌀ ${fmtIn(maxD)} in · h ${fmtIn(H)} in · holds ≈ ${flOz(mm3).toFixed(1)} fl oz`;
    return true;
}

function showPreview() {
    if (!toProfile(state.nodes, state.ctrls)) return;
    $('#b-arrange').textContent = editTarget.mode === 'existing' ? 'Apply →' : 'Arrange →';
    showPanel('#preview-panel');
    initThree();
    resizePreview();
    if (!rebuildSolid()) return;
    frameCamera(Math.max(profile[profile.length - 1].y + cup.rim, 2 * Math.max(...profile.map(p => p.r))), (profile[profile.length - 1].y + cup.rim) / 2);
    previewZoom.reframe();
    renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });
}

// Wall / foot / rim tweak the solid in place (camera stays put). The inputs are
// in inches; cup[] stays in mm for the geometry.
function bindCup(id, key) {
    $(id).addEventListener('input', e => {
        const v = Number(e.target.value);
        if (Number.isFinite(v)) { cup[key] = v * MM_PER_IN; rebuildSolid(); }
    });
}
bindCup('#cup-wall', 'wall');
bindCup('#cup-foot', 'foot');
bindCup('#cup-rim', 'rim');

// ── freeze ────────────────────────────────────────────────
// Advancing from Preview to Arrange freezes the current shape as a new pot:
// it stores enough to rebuild the exact same watertight solid on the arrange
// stage. The preview screen itself has no freeze button — it's just a preview.
function freezeCurrent() {
    if (!profile) return;
    frozen.push({
        id: ++potSeq,
        group: ++groupSeq,                         // a fresh lineage
        profile: profile.map(p => ({ r: p.r, y: p.y })),
        chain: cloneChain({ nodes: state.nodes, ctrls: state.ctrls }),
        opts: { ...cup },
        color: nextColor(),
        mesh: null,
    });
}

// ── arrange stage ─────────────────────────────────────────
// A grounded "table" of the frozen pots. Grab a pot and drag it directly:
// in Move it slides freely across the table (Shift-drag raises/lowers it); in
// Rotate, dragging spins (left–right) and tilts (up–down) it. Drag empty space
// to orbit the camera. Direct manipulation — no axis handles to pick.
const arrangeCanvas = $('#arrange-canvas');
let av = null;                 // { renderer, scene, camera, controls }
let ground = null;             // table grid at y=0
let selected = null;           // selected pot object (from frozen[]) or null
let manipMode = 'move';        // 'move' | 'rotate' — what a pot-drag does
let potDrag = null;           // active pot drag (see onArrangePointerDown)
const raycaster = new THREE.Raycaster();
const ROT_SPEED = 0.01;        // radians per pixel of drag, in Rotate mode
const _plane = new THREE.Plane();
const _hit = new THREE.Vector3();
const arrangeZoom = makeZoom('#arrange-zoom', () => av);

const potMaterial = color => new THREE.MeshStandardMaterial({
    color, emissive: color, emissiveIntensity: 0, roughness: 0.7, metalness: 0,
    transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide,
});

function initArrange() {
    if (av) return;
    av = createViewer(arrangeCanvas, 0x0f1215);
    ground = new THREE.GridHelper(600, 60, 0x2a2a2a, 0x1c1c1c);
    ground.position.y = 0;
    av.scene.add(ground);

    av.controls.addEventListener('change', arrangeZoom.sync);
    arrangeCanvas.addEventListener('pointerdown', onArrangePointerDown);
    arrangeCanvas.addEventListener('pointermove', onArrangePointerMove);
    arrangeCanvas.addEventListener('pointerup', onArrangePointerUp);
    arrangeCanvas.addEventListener('pointercancel', onArrangePointerUp);
    new ResizeObserver(resizeArrange).observe(arrangeCanvas);
}

function resizeArrange() {
    if (!av) return;
    const w = arrangeCanvas.clientWidth, h = arrangeCanvas.clientHeight;
    if (!w || !h) return;
    av.renderer.setSize(w, h, false);
    av.camera.aspect = w / h;
    av.camera.updateProjectionMatrix();
}

const allMeshes = () => frozen.filter(b => b.mesh).map(b => b.mesh);
const maxRadiusAll = () => Math.max(30, ...frozen.map(b => profileMaxRadius(b.profile)));

// Bounds of every placed pot (for framing). Falls back to a sensible box.
function groupBounds() {
    const box = new THREE.Box3();
    let any = false;
    for (const m of allMeshes()) { box.expandByObject(m); any = true; }
    if (!any) box.set(new THREE.Vector3(-60, 0, -60), new THREE.Vector3(60, 120, 60));
    return box;
}

// Build a mesh for any frozen pot that doesn't have one yet, dropping it at
// its layout slot on the table. Existing pots keep their moved poses.
function syncPotMeshes() {
    const spacing = maxRadiusAll() * 1.7;
    const layout = initialLayout(frozen.length, spacing);
    frozen.forEach((b, idx) => {
        if (b.mesh) return;
        const solid = buildCupSolid(b.profile, null, { segments: 120, ...b.opts });
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(solid.positions, 3));
        geo.setIndex(new THREE.BufferAttribute(solid.indices, 1));
        geo.computeVertexNormals();
        b.mesh = new THREE.Mesh(geo, potMaterial(b.color));
        const p = layout[idx];
        b.mesh.position.set(p.x, p.y, p.z);
        av.scene.add(b.mesh);
    });
    updateArrangeCount();
}

function updateArrangeCount() {
    const n = allMeshes().length;
    $('#arrange-count').textContent = `${n} pot${n === 1 ? '' : 's'}`;
    $('#a-merge').disabled = n < 2;   // need at least two pots to cut an overlap
}

function selectPot(b) {
    selected = b || null;
    for (const m of allMeshes()) m.material.emissiveIntensity = 0;
    if (selected) selected.mesh.material.emissiveIntensity = 0.35;
    $('#a-edit').disabled = !selected;
    $('#a-dup').disabled = !selected;
    $('#a-del').disabled = !selected;
}

// Pointer → arrange-canvas NDC.
function arrangeNDC(e) {
    const rect = arrangeCanvas.getBoundingClientRect();
    return new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1);
}

// World units spanned by one screen pixel at a given point's depth — for the
// vertical raise drag (screen Δy → world Δy, feels 1:1 at the pot).
function worldPerPixel(point) {
    const dist = av.camera.position.distanceTo(point);
    const vFOV = av.camera.fov * Math.PI / 180;
    return (2 * dist * Math.tan(vFOV / 2)) / (arrangeCanvas.clientHeight || 1);
}

// Grab a pot to drag it; empty space falls through to OrbitControls (which
// rotates the camera). The drag's sub-mode is fixed on pointer-down so it never
// switches mid-gesture: rotate; or, in Move, raise (Shift) vs slide (XZ).
function onArrangePointerDown(e) {
    raycaster.setFromCamera(arrangeNDC(e), av.camera);
    const hit = raycaster.intersectObjects(allMeshes(), false)[0];
    if (!hit) { selectPot(null); return; }          // → camera orbit
    const b = frozen.find(x => x.mesh === hit.object);
    selectPot(b);
    av.controls.enabled = false;                     // take the gesture from orbit
    arrangeCanvas.setPointerCapture(e.pointerId);
    if (manipMode === 'rotate') {
        potDrag = { pot: b, kind: 'rotate', sx: e.clientX, sy: e.clientY, startQuat: b.mesh.quaternion.clone() };
    } else if (e.shiftKey) {
        potDrag = { pot: b, kind: 'raise', sy: e.clientY, startY: b.mesh.position.y, scale: worldPerPixel(b.mesh.position) };
    } else {
        // Slide across a horizontal plane through the pot; keep the grab offset
        // so it doesn't jump to the cursor.
        _plane.setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 1, 0), b.mesh.position);
        raycaster.ray.intersectPlane(_plane, _hit);
        potDrag = { pot: b, kind: 'slide', grab: b.mesh.position.clone().sub(_hit) };
    }
}

function onArrangePointerMove(e) {
    if (!potDrag) return;
    const b = potDrag.pot;
    if (potDrag.kind === 'rotate') {
        const yaw = (e.clientX - potDrag.sx) * ROT_SPEED;
        const pitch = (e.clientY - potDrag.sy) * ROT_SPEED;
        const qYaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
        const qPitch = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), pitch);
        b.mesh.quaternion.copy(potDrag.startQuat).premultiply(qPitch).premultiply(qYaw);
    } else if (potDrag.kind === 'raise') {
        b.mesh.position.y = Math.max(0, potDrag.startY + (potDrag.sy - e.clientY) * potDrag.scale);
    } else {
        _plane.setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 1, 0), b.mesh.position);
        raycaster.setFromCamera(arrangeNDC(e), av.camera);
        if (!raycaster.ray.intersectPlane(_plane, _hit)) return;
        _hit.add(potDrag.grab);
        b.mesh.position.x = _hit.x;
        b.mesh.position.z = _hit.z;
    }
}

function onArrangePointerUp(e) {
    if (potDrag) { try { arrangeCanvas.releasePointerCapture(e.pointerId); } catch {} potDrag = null; }
    if (av) av.controls.enabled = true;
}

// Slight overhead 3/4 angle so the group reads like objects set out on a table.
function frameArrange() {
    const box = groupBounds();
    const c = box.getCenter(new THREE.Vector3());
    const span = Math.max(box.getSize(new THREE.Vector3()).length(), 60);
    av.camera.near = Math.max(0.05, span / 100);
    av.camera.far = span * 60;
    av.camera.position.set(c.x, c.y + span * 0.75, c.z + span * 1.4);
    av.camera.updateProjectionMatrix();
    av.controls.target.copy(c);
    av.controls.update();
}

function setManipMode(m) {
    manipMode = m;
    $('#g-move').classList.toggle('active', m === 'move');
    $('#g-rotate').classList.toggle('active', m === 'rotate');
    $('#arrange-hint').textContent = m === 'move'
        ? 'Drag a pot to slide it across the table · Shift-drag to raise or lower it · drag empty space to orbit the view.'
        : 'Drag a pot to spin (left–right) and tilt (up–down) it · drag empty space to orbit the view.';
}

// reframe=false preserves the current camera (e.g. returning from an edit).
function showArrange(reframe = true) {
    if (renderer) renderer.setAnimationLoop(null);   // pause preview
    showPanel('#arrange-panel');
    initArrange();
    resizeArrange();
    syncPotMeshes();
    setManipMode(manipMode);
    if (reframe) frameArrange();
    arrangeZoom.reframe();
    av.renderer.setAnimationLoop(() => { av.controls.update(); av.renderer.render(av.scene, av.camera); });
}

function duplicateSelected() {
    if (!selected) return;
    const src = selected;
    const b = {
        id: ++potSeq,
        group: src.group,                          // shares the original's lineage
        profile: src.profile.map(p => ({ r: p.r, y: p.y })),
        chain: cloneChain(src.chain),
        opts: { ...src.opts },
        color: nextColor(),
        mesh: null,
    };
    frozen.push(b);
    syncPotMeshes();
    // Offset the copy off the original so it's visibly a second pot.
    b.mesh.position.copy(src.mesh.position).add(new THREE.Vector3(profileMaxRadius(b.profile) * 0.9, 0, 0));
    b.mesh.quaternion.copy(src.mesh.quaternion);
    selectPot(b);
}

// ── edit an existing pot / create a new one ───────────────
function setCupInputs() {
    $('#cup-wall').value = inch(cup.wall).toFixed(2);
    $('#cup-foot').value = inch(cup.foot).toFixed(2);
    $('#cup-rim').value = inch(cup.rim).toFixed(2);
}

function updateEditScopeUI() {
    // Show the scope selector only when editing an existing pot that actually
    // has copies to choose between.
    const target = editTarget.mode === 'existing' && frozen.find(p => p.id === editTarget.potId);
    const n = target ? frozen.filter(p => p.group === target.group).length : 1;
    const show = !!target && n > 1;
    for (const id of ['#scope-seg', '#scope-sep', '#scope-label']) $(id).hidden = !show;
    if (!show) { editScope = 'this'; return; }
    $('#scope-all').textContent = `All ${n} copies`;
    setEditScope('all');
}

function setEditScope(s) {
    editScope = s;
    $('#scope-all').classList.toggle('active', s === 'all');
    $('#scope-this').classList.toggle('active', s === 'this');
}

// Show the editor, wiring the Cancel affordance (only when there's an
// arrangement to return to) and the scope selector for the current target.
function enterEditScreen() {
    if (av) av.renderer.setAnimationLoop(null);
    undoStack = [];
    state.sel = null;
    $('#e-cancel').hidden = frozen.length === 0;
    updateEditScopeUI();
    render();
    showPanel('#edit-panel');
}

function createNewPot() {
    editTarget = { mode: 'new' };
    const d = defaultChain();
    state.nodes = d.nodes;
    state.ctrls = d.ctrls;
    enterEditScreen();
}

function editSelectedPot() {
    if (!selected) return;
    editTarget = { mode: 'existing', potId: selected.id };
    const c = cloneChain(selected.chain);
    state.nodes = c.nodes;
    state.ctrls = c.ctrls;
    cup.wall = selected.opts.wall; cup.foot = selected.opts.foot; cup.rim = selected.opts.rim;
    setCupInputs();
    enterEditScreen();
}

// Rebuild one pot's mesh geometry in place, keeping its pose (position/rotation).
function rebuildPotMesh(p) {
    if (!p.mesh) return;   // not instantiated yet; syncPotMeshes will build it
    const solid = buildCupSolid(p.profile, null, { segments: 120, ...p.opts });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(solid.positions, 3));
    geo.setIndex(new THREE.BufferAttribute(solid.indices, 1));
    geo.computeVertexNormals();
    p.mesh.geometry.dispose();
    p.mesh.geometry = geo;
}

// Apply the edited design to the target pot, or to every copy in its group.
function applyEdits() {
    const target = frozen.find(p => p.id === editTarget.potId);
    if (!target) return showArrange(false);
    const newProfile = profile.map(p => ({ r: p.r, y: p.y }));
    const newChain = cloneChain({ nodes: state.nodes, ctrls: state.ctrls });
    const targets = editScope === 'all'
        ? frozen.filter(p => p.group === target.group)
        : [target];
    if (editScope === 'this') target.group = ++groupSeq;   // diverge from its siblings
    for (const p of targets) {
        p.profile = newProfile.map(x => ({ r: x.r, y: x.y }));
        p.chain = cloneChain(newChain);
        p.opts = { ...cup };
        rebuildPotMesh(p);
    }
    showArrange(false);
}

function deleteSelected() {
    if (!selected) return;
    const b = selected;
    av.scene.remove(b.mesh);
    b.mesh.geometry.dispose();
    b.mesh.material.dispose();
    const i = frozen.indexOf(b);
    if (i >= 0) frozen.splice(i, 1);
    selectPot(null);
    updateArrangeCount();
}

// ── merge stage ───────────────────────────────────────────
// The cut, per bowl. Where two posed pots overlap, that clay is doubled up. Each
// bowl is split by its neighbours into its solo body plus one CHUNK per overlap
// (chunk (i,j) = the part of bowl i that lies inside bowl j — bowl i's copy of
// the shared lens). You start with the whole merged form and click a chunk to
// trim it off its bowl: it lifts out as a removed piece; click again to put it
// back. Boolean geometry (three-bvh-csg): merged form = union of each bowl minus
// the neighbours it's been cut against; a cut chunk's removed piece = pot_i ∩
// pot_j. Cutting one copy of a doubled overlap leaves the outer form unchanged
// (the neighbour still fills it) but yields the offcut you'd physically trim;
// cutting both copies of a pair opens a notch. Triple overlaps fall out of the
// per-bowl subtract/union with no special case.
const mergeCanvas = $('#merge-canvas');
let mv = null;                     // { renderer, scene, camera, controls }
let mergeState = null;             // see buildMerge: { pots, baked, chunks, form, fCenter }
let hoverChunk = null;             // chunk mesh under the cursor (revealed on hover)
const mergeRay = new THREE.Raycaster();
const mergeZoom = makeZoom('#merge-zoom', () => mv);
// Classify by POSITION only. The inside/outside test three-bvh-csg runs is a
// point-in-solid raycast that needs no normals — and interpolating a normal on a
// degenerate sliver triangle (which CSG intermediates can carry) crashes the
// raycaster. Position-only brushes skip that path; we recompute normals on the
// display meshes afterwards for shading.
const csg = new Evaluator();
csg.attributes = ['position'];
const formMaterial = () => new THREE.MeshStandardMaterial({
    color: 0xc9c4b6, roughness: 0.85, metalness: 0, side: THREE.DoubleSide,
});
// Chunks paint in their bowl's colour. Kept chunks sit near-invisible in place
// (opacity nudged up on hover); cut chunks turn solid and slide out.
const chunkMaterial = color => new THREE.MeshStandardMaterial({
    color, emissive: color, emissiveIntensity: 0, roughness: 0.6, metalness: 0,
    transparent: true, opacity: 0.15, depthWrite: false, side: THREE.DoubleSide,
});

function initMerge() {
    if (mv) return;
    mv = createViewer(mergeCanvas, 0x0f1215);
    mv.controls.addEventListener('change', mergeZoom.sync);
    mergeCanvas.addEventListener('pointerdown', onMergePointerDown);
    mergeCanvas.addEventListener('pointermove', onMergePointerMove);
    new ResizeObserver(resizeMerge).observe(mergeCanvas);
}

function resizeMerge() {
    if (!mv) return;
    const w = mergeCanvas.clientWidth, h = mergeCanvas.clientHeight;
    if (!w || !h) return;
    mv.renderer.setSize(w, h, false);
    mv.camera.aspect = w / h;
    mv.camera.updateProjectionMatrix();
}

// Boolean CSG cost grows fast with triangle count (deep overlaps split every
// crossed face), so cut against a COARSER rebuild of each pot than the 120-seg
// display mesh — ~0.2 s/op here vs ~3 s at display resolution, with the same
// volumes. The merged form shown is this coarser solid; that's fine for a design
// preview.
const MERGE_SEGMENTS = 48;

// Cut a little shy of the true overlap: each pot keeps this band of wall (mm) past
// the seam, so joined pieces overlap slightly instead of gapping — clay to trim
// and refine in the studio rather than cutting too much away.
const MERGE_OVERLAP = 1.5;

// Wrap a solid's { positions, indices } into a posed, world-space Brush. Brushes
// are POSITION-ONLY (no normals): the boolean's inside/outside test is a
// point-raycast that needs none, and interpolating a normal on a degenerate
// sliver triangle crashes the raycaster — see the `csg` note above.
function makeBrush(positions, indices, m) {
    const world = applyMatrixToPositions(positions, m);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(world, 3));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    const brush = new Brush(geo);
    brush.updateMatrixWorld();
    return { brush, world };
}

// Bake a posed pot at merge resolution into TWO world-space brushes: `brush` is
// the real hollow bowl (the merged form is made of these); `filled` is its
// cavity-free outer envelope (buildFilledSolid), used as the CUTTER so trimming a
// bowl against a neighbour removes the bowl's whole wall FACE inside it, not just
// the thin doubled-wall sliver. Rebuilt coarse (MERGE_SEGMENTS) because CSG cost
// grows fast with triangle count.
function potBrush(b) {
    b.mesh.updateMatrixWorld(true);
    const m = b.mesh.matrixWorld.elements;
    const hollow = buildCupSolid(b.profile, null, { segments: MERGE_SEGMENTS, ...b.opts });
    // Cutter matches the bowl's height (incl. rim at H+rim so no rim is left
    // standing) but is shrunk radially by MERGE_OVERLAP, so each cut stops shy of
    // the seam and leaves an overlap band to trim.
    const filled = buildFilledSolid(b.profile, { segments: MERGE_SEGMENTS, rim: b.opts.rim, inflate: -MERGE_OVERLAP });
    const h = makeBrush(hollow.positions, hollow.indices, m);
    const f = makeBrush(filled.positions, filled.indices, m);
    return { brush: h.brush, filled: f.brush, world: h.world, indices: hollow.indices };
}

// Bake the brushes and build the per-bowl chunks for the current arrangement.
// Returns null if fewer than two pots overlap. Every chunk starts uncut (start
// whole); the merged form mesh is filled in by recomputeForm().
function buildMerge() {
    const pots = frozen.filter(b => b.mesh);
    if (pots.length < 2) return null;
    const baked = pots.map(potBrush);
    const boxes = baked.map(x => boundingBox(x.world));
    const chunks = [];
    for (const [i, j] of chunkPairs(boxes, 0.05)) {   // ordered: bowl i's face toward neighbour j
        // hollow_i ∩ filled_j = the whole wall FACE of bowl i inside j's envelope.
        const inter = csg.evaluate(baked[i].brush, baked[j].filled, INTERSECTION);
        const vol = Math.abs(meshVolume(inter.geometry.getAttribute('position').array));
        if (vol < 1) continue;   // numerical sliver, not a real overlap
        inter.geometry.computeVertexNormals();   // CSG output is position-only; shade it
        inter.geometry.computeBoundingSphere();
        chunks.push({ i, j, cut: false, geometry: inter.geometry, volume: vol, mesh: null });
    }
    if (!chunks.length) return null;
    return { pots, baked, chunks, form: null, fCenter: new THREE.Vector3() };
}

// The kept solid of bowl i = the hollow bowl minus the FILLED envelopes of the
// neighbours whose face it's been cut against (cutting a face opens bowl i's wall
// toward that neighbour). Returns the untouched bowl brush when nothing on it is
// cut.
function keptSolidBrush(i) {
    const cutAgainst = mergeState.chunks.filter(c => c.i === i && c.cut).map(c => c.j);
    if (!cutAgainst.length) return mergeState.baked[i].brush;
    let sub = mergeState.baked[cutAgainst[0]].filled;
    for (let k = 1; k < cutAgainst.length; k++) { sub = csg.evaluate(sub, mergeState.baked[cutAgainst[k]].filled, ADDITION); sub.updateMatrixWorld(); }
    const solid = csg.evaluate(mergeState.baked[i].brush, sub, SUBTRACTION);
    solid.updateMatrixWorld();
    return solid;
}

// Rebuild the merged form = union of every bowl's kept solid, then re-place the
// chunks and refresh the readout. Runs on entry and after each cut toggle; the
// pot counts are tiny so a full recompute is fine.
function recomputeForm() {
    if (!mergeState) return;   // guard: may fire from a deferred timeout after leaving
    let uni = keptSolidBrush(0); uni.updateMatrixWorld();
    for (let i = 1; i < mergeState.pots.length; i++) { uni = csg.evaluate(uni, keptSolidBrush(i), ADDITION); uni.updateMatrixWorld(); }
    const geo = uni.geometry;
    geo.computeVertexNormals();   // CSG output is position-only; shade the form
    if (mergeState.form) { mergeState.form.geometry.dispose(); mergeState.form.geometry = geo; }
    else { mergeState.form = new THREE.Mesh(geo, formMaterial()); mv.scene.add(mergeState.form); }
    mergeState.fCenter.fromArray(centroid(geo.getAttribute('position').array));
    geo.computeBoundingSphere();
    mergeState.fRadius = geo.boundingSphere ? geo.boundingSphere.radius : 60;
    for (const c of mergeState.chunks) placeChunk(c);
    rebuildCutsPanel();          // cut faces live in the 2D side panel, not the scene
    refreshMergeReadout();
}

// Toggle a chunk's cut state, then rebuild the merged form — cutting a wall face
// off a bowl (or restoring it) changes the form every time, so there's no cheap
// path to skip. The chunk lifts out immediately (placeChunk) so the click reads
// instantly; the boolean rebuild follows. `defer` (real clicks) paints a
// "Cutting…" cue before the rebuild blocks; the debug hook runs it synchronously.
function applyChunkToggle(c, defer = false) {
    c.cut = !c.cut;
    placeChunk(c);
    if (defer) { $('#merge-dims').textContent = 'Cutting…'; setTimeout(recomputeForm, 0); }
    else recomputeForm();
}

// A chunk's 3D mesh only shows while the face is still ON the form: near-invisible
// in place, hover reveals it, a click cuts it. Once CUT, the face leaves the scene
// entirely (it lives in the Cuts side panel) so it never clutters the view — the
// mesh is just hidden and can come back if the cut is restored.
function placeChunk(c) {
    const bowl = mergeState.pots[c.i];
    if (!c.mesh) { c.mesh = new THREE.Mesh(c.geometry, chunkMaterial(bowl.color)); c.mesh.renderOrder = 2; c.mesh.userData.chunk = c; mv.scene.add(c.mesh); }
    if (c.cut) {
        c.mesh.visible = false;
    } else {
        c.mesh.visible = true;
        c.mesh.position.set(0, 0, 0);
        const hot = hoverChunk === c.mesh;
        c.mesh.material.opacity = hot ? 0.55 : 0.14;
        c.mesh.material.emissiveIntensity = hot ? 0.4 : 0;
    }
}

// ── Cuts side panel (2D) ──────────────────────────────────
// Cut faces don't live in the 3D scene; they're listed in a fixed side panel,
// grouped by the pot they came from, each as a little rendered thumbnail. A single
// offscreen renderer makes those images.
const hel = (tag, cls) => { const e = document.createElement(tag); if (cls) e.className = cls; return e; };
let thumbGL = null;

function initThumb() {
    if (thumbGL) return;
    const renderer = new THREE.WebGLRenderer({ canvas: document.createElement('canvas'), antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(128, 128, false);
    const scene = new THREE.Scene();
    scene.add(new THREE.AmbientLight(0xffffff, 0.55));
    const key = new THREE.DirectionalLight(0xffffff, 1.0); key.position.set(60, 120, 90);
    const fill = new THREE.DirectionalLight(0xffffff, 0.4); fill.position.set(-60, -40, -70);
    scene.add(key, fill);
    thumbGL = { renderer, scene, camera: new THREE.PerspectiveCamera(35, 1, 0.1, 5000) };
}

// Render one cut face to a PNG data URL, viewed face-on in its pot's colour, and
// cache it on the chunk (geometry never changes once built).
function cutThumbURL(c) {
    if (c.thumb) return c.thumb;
    initThumb();
    const g = c.geometry;
    if (!g.boundingSphere) g.computeBoundingSphere();
    const bs = g.boundingSphere;
    const mat = new THREE.MeshStandardMaterial({ color: mergeState.pots[c.i].color, roughness: 0.7, metalness: 0, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(g, mat);
    thumbGL.scene.add(mesh);
    // Look along the line from the pot's centre out through the face → face-on.
    const dir = bs.center.clone().sub(mergeState.pots[c.i].mesh.getWorldPosition(new THREE.Vector3()));
    if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
    dir.normalize();
    const dist = bs.radius / Math.sin(35 * Math.PI / 360) * 1.05;
    thumbGL.camera.position.copy(bs.center).addScaledVector(dir, dist);
    thumbGL.camera.up.set(0, 1, 0);
    thumbGL.camera.lookAt(bs.center);
    thumbGL.camera.near = Math.max(0.1, dist - bs.radius * 2);
    thumbGL.camera.far = dist + bs.radius * 2;
    thumbGL.camera.updateProjectionMatrix();
    thumbGL.renderer.render(thumbGL.scene, thumbGL.camera);
    c.thumb = thumbGL.renderer.domElement.toDataURL();
    thumbGL.scene.remove(mesh);
    mat.dispose();
    return c.thumb;
}

// Redraw the Cuts panel from the current cut set: one group per pot (heading =
// colour swatch + "Pot N"), a clickable thumbnail per cut. Click restores the cut.
function rebuildCutsPanel() {
    const list = $('#cuts-list');
    list.innerHTML = '';
    const cut = mergeState ? mergeState.chunks.filter(c => c.cut) : [];
    if (!cut.length) {
        const p = hel('p'); p.id = 'cuts-empty';
        p.textContent = 'No cuts yet — click a wall face on the pot to cut it.';
        list.appendChild(p);
        return;
    }
    for (const bi of [...new Set(cut.map(c => c.i))].sort((a, b) => a - b)) {
        const pot = mergeState.pots[bi];
        const group = hel('div', 'cut-group');
        const head = hel('div', 'cut-group-head');
        const sw = hel('span', 'cut-swatch'); sw.style.background = '#' + pot.color.toString(16).padStart(6, '0');
        const label = hel('span', 'cut-group-label'); label.textContent = 'Pot ' + (bi + 1);
        head.append(sw, label);
        const thumbs = hel('div', 'cut-thumbs');
        for (const c of cut.filter(x => x.i === bi)) {
            const img = hel('img', 'cut-thumb');
            img.src = cutThumbURL(c);
            img.alt = img.title = 'Restore this cut (Pot ' + (bi + 1) + ')';
            img.addEventListener('click', () => applyChunkToggle(c, true));
            thumbs.appendChild(img);
        }
        group.append(head, thumbs);
        list.appendChild(group);
    }
}

function clearMergeScene() {
    if (!mv || !mergeState) return;
    const kill = m => { if (!m) return; mv.scene.remove(m); m.geometry.dispose(); m.material.dispose(); };
    kill(mergeState.form);
    for (const c of mergeState.chunks) kill(c.mesh);
    mergeState = null;
    hoverChunk = null;
}

function refreshMergeReadout() {
    if (!mergeState || !mergeState.form) return;
    const box = new THREE.Box3().setFromObject(mergeState.form);
    const size = box.getSize(new THREE.Vector3());
    const cut = mergeState.chunks.filter(c => c.cut);
    const removedMm3 = cut.reduce((s, c) => s + c.volume, 0);
    const n = cut.length;
    $('#merge-dims').textContent =
        `⌀ ${fmtIn(Math.max(size.x, size.z))} in · h ${fmtIn(size.y)} in · ${n} cut${n === 1 ? '' : 's'}, trimming ≈ ${cuIn(removedMm3).toFixed(1)} cu in`;
}

function showMerge() {
    const built = buildMerge();
    if (!built) { $('#arrange-hint').textContent = 'Move pots so they overlap, then Merge.'; return; }
    if (av) av.renderer.setAnimationLoop(null);     // pause arrange
    showPanel('#merge-panel');
    initMerge();
    resizeMerge();
    clearMergeScene();
    mergeState = built;
    recomputeForm();            // builds the form mesh and places every chunk
    frameMerge();
    mergeZoom.reframe();
    mv.renderer.setAnimationLoop(() => { mv.controls.update(); mv.renderer.render(mv.scene, mv.camera); });
}

function frameMerge() {
    const box = new THREE.Box3();
    box.expandByObject(mergeState.form);
    const c = box.getCenter(new THREE.Vector3());
    const span = Math.max(box.getSize(new THREE.Vector3()).length(), 60);
    mv.camera.near = Math.max(0.05, span / 100);
    mv.camera.far = span * 60;
    mv.camera.position.set(c.x, c.y + span * 0.5, c.z + span * 1.3);
    mv.camera.updateProjectionMatrix();
    mv.controls.target.copy(c);
    mv.controls.update();
}

// Pointer → merge-canvas NDC.
function mergeNDC(e) {
    const rect = mergeCanvas.getBoundingClientRect();
    return new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1);
}

const chunkMeshes = () => mergeState.chunks.map(c => c.mesh).filter(Boolean);

// Click a chunk to toggle whether it's cut off its bowl, then rebuild the form.
// Empty space falls through to OrbitControls (camera orbit).
function onMergePointerDown(e) {
    if (!mergeState) return;
    mergeRay.setFromCamera(mergeNDC(e), mv.camera);
    const hit = mergeRay.intersectObjects(chunkMeshes(), false)[0];
    if (!hit) return;
    applyChunkToggle(hit.object.userData.chunk, true);
}

// Hover to reveal the chunk under the cursor — kept chunks sit near-invisible in
// place until pointed at, so you can see what a click would trim.
function onMergePointerMove(e) {
    if (!mergeState) return;
    mergeRay.setFromCamera(mergeNDC(e), mv.camera);
    const hit = mergeRay.intersectObjects(chunkMeshes(), false)[0];
    const mesh = hit ? hit.object : null;
    if (mesh === hoverChunk) return;
    hoverChunk = mesh;
    mergeCanvas.style.cursor = mesh ? 'pointer' : '';
    for (const c of mergeState.chunks) placeChunk(c);
}

// Preview's forward button: for a new pot it freezes + arranges; for an edit
// it applies the changes. (Its label is set in showPreview.)
$('#b-arrange').addEventListener('click', () => {
    if (!profile) return;
    if (editTarget.mode === 'existing') applyEdits();
    else { freezeCurrent(); showArrange(); }
});
$('#e-cancel').addEventListener('click', () => showArrange(false));   // dismiss, no changes
$('#a-create').addEventListener('click', createNewPot);
$('#a-edit').addEventListener('click', editSelectedPot);
$('#scope-all').addEventListener('click', () => setEditScope('all'));
$('#scope-this').addEventListener('click', () => setEditScope('this'));
$('#g-move').addEventListener('click', () => setManipMode('move'));
$('#g-rotate').addEventListener('click', () => setManipMode('rotate'));
$('#a-dup').addEventListener('click', duplicateSelected);
$('#a-del').addEventListener('click', deleteSelected);
$('#a-merge').addEventListener('click', showMerge);
$('#m-back').addEventListener('click', () => {
    if (mv) mv.renderer.setAnimationLoop(null);
    showArrange(false);
});

// ── init ──────────────────────────────────────────────────
render();

// Debug hook for headless verification.
window.__ms = {
    state, render, showPreview,
    setChain: (nodes, ctrls) => { state.nodes = nodes; state.ctrls = ctrls; state.sel = null; render(); },
    outline: () => chainOutline(state.nodes, state.ctrls),
    profile: () => toProfile(state.nodes, state.ctrls),
    solid: () => solid && { verts: solid.positions.length / 3, tris: solid.indices.length / 3 },
    frozen: () => frozen,
    freeze: freezeCurrent,
    arrange: {
        enter: showArrange,
        instanceCount: () => allMeshes().length,
        select: i => selectPot(frozen[i]),
        selectedId: () => selected && selected.id,
        manipMode: () => manipMode,
        setManipMode,
        viewer: () => av,            // { camera, controls, … } for headless projection
        pose: i => frozen[i].mesh && {
            pos: frozen[i].mesh.position.toArray(),
            quat: frozen[i].mesh.quaternion.toArray(),
        },
        duplicate: duplicateSelected,
        deleteSel: deleteSelected,
        createNew: createNewPot,
        editSel: editSelectedPot,
        setScope: setEditScope,
        editTarget: () => ({ ...editTarget }),
        pots: () => frozen.map(p => ({ id: p.id, group: p.group, wall: p.opts.wall })),
        // World-space vertices of pot i via the pure arrange primitive — the
        // exact input Phase 3's boolean cut will consume.
        worldPositions: i => {
            const b = frozen[i];
            b.mesh.updateMatrixWorld(true);
            return applyMatrixToPositions(b.mesh.geometry.getAttribute('position').array, b.mesh.matrixWorld.elements);
        },
    },
    // Phase 3 merge stage — headless verification of the boolean cut.
    merge: {
        enter: showMerge,
        viewer: () => mv,
        chunkCount: () => (mergeState ? mergeState.chunks.length : 0),
        formVolume: () => mergeState && mergeState.form && Math.abs(meshVolume(mergeState.form.geometry.getAttribute('position').array)) / 1000,
        cutVolume: () => mergeState && mergeState.chunks.filter(c => c.cut).reduce((s, c) => s + c.volume, 0) / 1000,
        cutGroups: () => {
            if (!mergeState) return [];
            const cut = mergeState.chunks.filter(c => c.cut);
            return [...new Set(cut.map(c => c.i))].sort((a, b) => a - b)
                .map(bi => ({ pot: bi + 1, color: mergeState.pots[bi].color, count: cut.filter(c => c.i === bi).length }));
        },
        chunkState: k => mergeState && mergeState.chunks[k] && { i: mergeState.chunks[k].i, j: mergeState.chunks[k].j, cut: mergeState.chunks[k].cut, mL: mergeState.chunks[k].volume / 1000 },
        toggleChunk: k => {
            const c = mergeState && mergeState.chunks[k];
            if (!c) return null;
            applyChunkToggle(c);
            return { i: c.i, j: c.j, cut: c.cut };
        },
    },
};
