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
import { buildCupSolid, interiorVolume } from './cup.js';
import { R_MAX, H_MAX, MIN_R, GRID, snapToGrid, midpoint, isStraight,
         chainOutline, toProfile, dims, defaultChain } from './profile.js';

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

// Frozen bowls: each locked shape the arrange stage will copy/merge.
const frozen = [];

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

function initThree() {
    if (renderer) return;
    renderer = new THREE.WebGLRenderer({ canvas: previewCanvas, antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b120b);
    camera = new THREE.PerspectiveCamera(45, 1, 0.1, 4000);
    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    scene.add(new THREE.AmbientLight(0xffffff, 0.4));
    const key = new THREE.DirectionalLight(0xffffff, 1.0);
    key.position.set(80, 160, 120);
    const fill = new THREE.DirectionalLight(0xffffff, 0.45);
    fill.position.set(-70, -60, -90);
    scene.add(key, fill);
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
}

$('#b-freeze').addEventListener('click', () => {
    if (!profile) return;
    frozen.push({
        profile: profile.map(p => ({ r: p.r, y: p.y })),
        opts: { ...cup },
        stamp: Date.now(),
    });
    updateFrozenReadout();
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
    freeze: () => $('#b-freeze').click(),
};
