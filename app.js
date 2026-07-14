// merging-solids — forked from Cup Playground's first two screens.
//
// Screen 1 (edit): sketch a bowl's side profile as a mirrored chain of
// line/curve nodes; profile.js fairs it into a corner-free outline.
// Screen 2 (preview): revolve that profile into a watertight solid via
// cup.js buildCupSolid, orbit it in 3D, then FREEZE it — locking the shape
// and pushing a copy onto the arrange stage (built in a later phase).
//
// Dropped from the original: texture band, texture-playground handoff,
// STL/3MF export, slip-cast mold pipeline. Kept: the proven editor + revolve.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { buildCupSolid, interiorVolume } from './cup.js';
import { R_MAX, H_MAX, MIN_R, GRID, snapToGrid, midpoint, isStraight,
         chainOutline, toProfile, dims, defaultChain } from './profile.js';
import { profileMaxRadius, initialLayout, applyMatrixToPositions } from './arrange.js';

const $ = s => document.querySelector(s);
const SVGNS = 'http://www.w3.org/2000/svg';

// Editor space: viewBox 0 0 220 220, 1 unit = 1 mm. Axis down the middle,
// base 10 units above the bottom edge; r measured out from the axis, y up.
const AXIS = 110, BASE = 210;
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

// Frozen bowls the arrange stage copies/merges. Each: { id, profile, opts,
// color, mesh } — mesh is built lazily on the arrange scene and its
// position/quaternion carry the pose. Distinct hues so overlaps read clearly.
const frozen = [];
let bowlSeq = 0;
const PALETTE = [0xe06c75, 0x98c379, 0x61afef, 0xe5c07b, 0xc678dd, 0x56b6c2];
const nextColor = () => PALETTE[frozen.length % PALETTE.length];

const svg = $('#editor'), gGrid = $('#grid'), gArt = $('#art'), gHandles = $('#handles');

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
    // grid (5 mm minor, 25 mm major, axis + base emphasized)
    gGrid.innerHTML = '';
    for (let k = 5; k <= R_MAX; k += GRID) {
        const cls = k % 25 ? 'g-minor' : 'g-major';
        gGrid.appendChild(el('line', { x1: AXIS - k, y1: 10, x2: AXIS - k, y2: BASE, class: cls }));
        gGrid.appendChild(el('line', { x1: AXIS + k, y1: 10, x2: AXIS + k, y2: BASE, class: cls }));
    }
    for (let k = GRID; k <= H_MAX; k += GRID) {
        gGrid.appendChild(el('line', { x1: 10, y1: sy(k), x2: 210, y2: sy(k), class: k % 25 ? 'g-minor' : 'g-major' }));
    }
    gGrid.appendChild(el('line', { x1: AXIS, y1: 4, x2: AXIS, y2: 216, class: 'g-axis' }));
    gGrid.appendChild(el('line', { x1: 10, y1: BASE, x2: 210, y2: BASE, class: 'g-base' }));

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
    $('#dims-out').textContent = dm ? `⌀ ${dm.maxD.toFixed(0)} mm · h ${dm.height.toFixed(0)} mm` : '';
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

function initThree() {
    if (renderer) return;
    ({ renderer, scene, camera, controls } = createViewer(previewCanvas, 0x0b120b));
    material = new THREE.MeshStandardMaterial({ color: 0xc9c4b6, roughness: 0.85, metalness: 0, side: THREE.DoubleSide });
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
    const mL = interiorVolume(profile, { wall: cup.wall, foot: cup.foot, rim: cup.rim }) / 1000;
    $('#preview-dims').textContent = `⌀ ${maxD.toFixed(0)} mm · h ${H.toFixed(0)} mm · holds ≈ ${mL.toFixed(0)} mL`;
    return true;
}

function showPreview() {
    if (!toProfile(state.nodes, state.ctrls)) return;
    showPanel('#preview-panel');
    initThree();
    resizePreview();
    if (!rebuildSolid()) return;
    frameCamera(Math.max(profile[profile.length - 1].y + cup.rim, 2 * Math.max(...profile.map(p => p.r))), (profile[profile.length - 1].y + cup.rim) / 2);
    renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });
}

// Wall / foot / rim tweak the solid in place (camera stays put).
function bindCup(id, key) {
    $(id).addEventListener('input', e => {
        const v = Number(e.target.value);
        if (Number.isFinite(v)) { cup[key] = v; rebuildSolid(); }
    });
}
bindCup('#cup-wall', 'wall');
bindCup('#cup-foot', 'foot');
bindCup('#cup-rim', 'rim');

// ── freeze ────────────────────────────────────────────────
// Lock the current shape as a reusable bowl. Stores enough to rebuild the
// exact same watertight solid on the arrange stage (built next phase).
function updateFrozenReadout() {
    const n = frozen.length;
    $('#frozen-out').textContent = n ? `${n} bowl${n > 1 ? 's' : ''} frozen` : '';
    $('#b-arrange').disabled = n < 1;
}

$('#b-freeze').addEventListener('click', () => {
    if (!profile) return;
    frozen.push({
        id: ++bowlSeq,
        profile: profile.map(p => ({ r: p.r, y: p.y })),
        opts: { ...cup },
        color: nextColor(),
        mesh: null,
    });
    updateFrozenReadout();
});

// ── arrange stage ─────────────────────────────────────────
// A grounded "table" of the frozen bowls you can slide/spin into overlap, plus
// an "observe" mode that frees the camera to inspect the in-progress piece
// without moving anything. One three.js scene, two interaction modes.
const arrangeCanvas = $('#arrange-canvas');
let av = null;                 // { renderer, scene, camera, controls }
let tcontrol = null;           // TransformControls (move/rotate gizmo)
let ground = null;             // table grid at y=0
let selected = null;           // selected bowl object (from frozen[]) or null
let arrangeMode = 'table';     // 'table' | 'observe'
const raycaster = new THREE.Raycaster();

const bowlMaterial = color => new THREE.MeshStandardMaterial({
    color, emissive: color, emissiveIntensity: 0, roughness: 0.7, metalness: 0,
    transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide,
});

function initArrange() {
    if (av) return;
    av = createViewer(arrangeCanvas, 0x0e0e10);
    ground = new THREE.GridHelper(600, 60, 0x2a2a2a, 0x1c1c1c);
    ground.position.y = 0;
    av.scene.add(ground);

    tcontrol = new TransformControls(av.camera, av.renderer.domElement);
    tcontrol.setSize(0.8);
    // While a gizmo drags, freeze the orbit camera so they don't fight.
    tcontrol.addEventListener('dragging-changed', e => { av.controls.enabled = !e.value; });
    av.scene.add(tcontrol.getHelper());

    arrangeCanvas.addEventListener('pointerdown', onArrangePointerDown);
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

// Bounds of every placed bowl (for framing). Falls back to a sensible box.
function groupBounds() {
    const box = new THREE.Box3();
    let any = false;
    for (const m of allMeshes()) { box.expandByObject(m); any = true; }
    if (!any) box.set(new THREE.Vector3(-60, 0, -60), new THREE.Vector3(60, 120, 60));
    return box;
}

// Build a mesh for any frozen bowl that doesn't have one yet, dropping it at
// its layout slot on the table. Existing bowls keep their moved poses.
function syncBowlMeshes() {
    const spacing = maxRadiusAll() * 1.7;
    const layout = initialLayout(frozen.length, spacing);
    frozen.forEach((b, idx) => {
        if (b.mesh) return;
        const solid = buildCupSolid(b.profile, null, { segments: 120, ...b.opts });
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(solid.positions, 3));
        geo.setIndex(new THREE.BufferAttribute(solid.indices, 1));
        geo.computeVertexNormals();
        b.mesh = new THREE.Mesh(geo, bowlMaterial(b.color));
        const p = layout[idx];
        b.mesh.position.set(p.x, p.y, p.z);
        av.scene.add(b.mesh);
    });
    updateArrangeCount();
}

function updateArrangeCount() {
    const n = allMeshes().length;
    $('#arrange-count').textContent = `${n} bowl${n === 1 ? '' : 's'}`;
}

function selectBowl(b) {
    selected = b || null;
    if (selected && arrangeMode === 'table') tcontrol.attach(selected.mesh);
    else tcontrol.detach();
    for (const m of allMeshes()) m.material.emissiveIntensity = 0;
    if (selected) selected.mesh.material.emissiveIntensity = 0.35;
    $('#a-dup').disabled = !selected;
    $('#a-del').disabled = !selected;
}

function onArrangePointerDown(e) {
    if (arrangeMode !== 'table') return;          // observe mode never picks
    if (tcontrol && (tcontrol.dragging || tcontrol.axis)) return;   // grabbing a handle
    const rect = arrangeCanvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, av.camera);
    const hit = raycaster.intersectObjects(allMeshes(), false)[0];
    selectBowl(hit ? frozen.find(b => b.mesh === hit.object) : null);
}

// Table view: slight overhead 3/4 angle so the group reads like objects set
// out on a surface.
function frameArrangeTable() {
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

function setArrangeMode(m) {
    arrangeMode = m;
    $('#m-table').classList.toggle('active', m === 'table');
    $('#m-observe').classList.toggle('active', m === 'observe');
    $('#gizmo-seg').classList.toggle('disabled', m !== 'table');
    if (m === 'observe') {
        tcontrol.detach();
        ground.visible = false;
        $('#observe-note').textContent = 'Observing — bowls are locked. Back to Table to edit.';
        $('#arrange-hint').textContent = 'Orbit freely to inspect the whole piece · nothing moves in this mode.';
    } else {
        ground.visible = true;
        if (selected) tcontrol.attach(selected.mesh);
        frameArrangeTable();
        $('#observe-note').textContent = '';
        $('#arrange-hint').textContent = 'Click a bowl to select it, then drag the handles to move or rotate it · switch to Observe to orbit the whole piece without moving anything.';
    }
}

function showArrange() {
    if (renderer) renderer.setAnimationLoop(null);   // pause preview
    showPanel('#arrange-panel');
    initArrange();
    resizeArrange();
    syncBowlMeshes();
    setArrangeMode('table');
    av.renderer.setAnimationLoop(() => { av.controls.update(); av.renderer.render(av.scene, av.camera); });
}

function duplicateSelected() {
    if (!selected) return;
    const src = selected;
    const b = {
        id: ++bowlSeq,
        profile: src.profile.map(p => ({ r: p.r, y: p.y })),
        opts: { ...src.opts },
        color: nextColor(),
        mesh: null,
    };
    frozen.push(b);
    syncBowlMeshes();
    // Offset the copy off the original so it's visibly a second bowl.
    b.mesh.position.copy(src.mesh.position).add(new THREE.Vector3(profileMaxRadius(b.profile) * 0.9, 0, 0));
    b.mesh.quaternion.copy(src.mesh.quaternion);
    updateFrozenReadout();
    selectBowl(b);
}

function deleteSelected() {
    if (!selected) return;
    const b = selected;
    tcontrol.detach();
    av.scene.remove(b.mesh);
    b.mesh.geometry.dispose();
    b.mesh.material.dispose();
    const i = frozen.indexOf(b);
    if (i >= 0) frozen.splice(i, 1);
    selectBowl(null);
    updateArrangeCount();
    updateFrozenReadout();
}

$('#b-arrange').addEventListener('click', showArrange);
$('#a-preview').addEventListener('click', () => {
    if (av) av.renderer.setAnimationLoop(null);
    showPreview();
});
$('#a-add').addEventListener('click', () => {
    if (av) av.renderer.setAnimationLoop(null);
    showPanel('#edit-panel');
});
$('#m-table').addEventListener('click', () => setArrangeMode('table'));
$('#m-observe').addEventListener('click', () => setArrangeMode('observe'));
$('#g-move').addEventListener('click', () => {
    tcontrol.setMode('translate');
    $('#g-move').classList.add('active'); $('#g-rotate').classList.remove('active');
});
$('#g-rotate').addEventListener('click', () => {
    tcontrol.setMode('rotate');
    $('#g-rotate').classList.add('active'); $('#g-move').classList.remove('active');
});
$('#a-dup').addEventListener('click', duplicateSelected);
$('#a-del').addEventListener('click', deleteSelected);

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
    freeze: () => $('#b-freeze').click(),
    arrange: {
        enter: showArrange,
        instanceCount: () => allMeshes().length,
        select: i => selectBowl(frozen[i]),
        selectedId: () => selected && selected.id,
        setMode: m => tcontrol.setMode(m),
        viewMode: () => arrangeMode,
        setViewMode: setArrangeMode,
        duplicate: duplicateSelected,
        deleteSel: deleteSelected,
        // World-space vertices of bowl i via the pure arrange primitive — the
        // exact input Phase 3's boolean cut will consume.
        worldPositions: i => {
            const b = frozen[i];
            b.mesh.updateMatrixWorld(true);
            return applyMatrixToPositions(b.mesh.geometry.getAttribute('position').array, b.mesh.matrixWorld.elements);
        },
    },
};
