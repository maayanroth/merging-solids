// Unit tests for profile.js — the pure sketch→faired-outline→revolve-profile
// geometry, plus the design encode/decode. No DOM, no three.js: runs under
// Node's built-in test runner with zero dependencies (`npm test`).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    R_MAX, H_MAX, MIN_R, GRID, SAMPLES,
    snapToGrid, midpoint, isStraight,
    sampleChain, resamplePoints, fairPoints,
    chainOutline, toProfile, dims, defaultChain,
    encodeDesign, decodeDesign,
} from '../../profile.js';

const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

test('snapToGrid rounds to the step, and step 0 is a no-op', () => {
    assert.equal(snapToGrid(12, 5), 10);
    assert.equal(snapToGrid(13, 5), 15);
    assert.equal(snapToGrid(2.4, 5), 0);
    assert.equal(snapToGrid(37.3, 0), 37.3);   // no snapping when disabled
});

test('midpoint returns the segment centre as a control', () => {
    assert.deepEqual(midpoint({ r: 0, y: 0 }, { r: 10, y: 20 }), { cr: 5, cy: 10 });
});

test('isStraight: control on the midpoint reads straight, offset reads curved', () => {
    const a = { r: 0, y: 0 }, b = { r: 10, y: 20 };
    assert.equal(isStraight(midpoint(a, b), a, b), true);
    assert.equal(isStraight(null, a, b), true);                    // no control → straight
    assert.equal(isStraight({ cr: 20, cy: 10 }, a, b), false);     // pulled off the midpoint
});

test('sampleChain: n segments give n*perSeg+1 points with endpoints preserved', () => {
    const nodes = [{ r: 30, y: 0 }, { r: 40, y: 45 }, { r: 35, y: 95 }];
    const ctrls = [null, null];
    const pts = sampleChain(nodes, ctrls, 8);
    assert.equal(pts.length, 2 * 8 + 1);
    assert.deepEqual(pts[0], { r: 30, y: 0 });
    assert.deepEqual(pts[pts.length - 1], { r: 35, y: 95 });
});

test('sampleChain returns empty for a degenerate chain', () => {
    assert.deepEqual(sampleChain([{ r: 1, y: 1 }], [], 8), []);
    assert.deepEqual(sampleChain(null, null), []);
});

test('resamplePoints keeps endpoints and spaces points evenly by arc length', () => {
    // A straight diagonal: even arc-length spacing means equal gaps.
    const line = Array.from({ length: 5 }, (_, i) => ({ r: i, y: 2 * i }));
    const out = resamplePoints(line, 11);
    assert.equal(out.length, 11);
    assert.deepEqual(out[0], { r: 0, y: 0 });
    assert.ok(near(out[10].r, 4) && near(out[10].y, 8));
    const gap = (p, q) => Math.hypot(q.r - p.r, q.y - p.y);
    const g0 = gap(out[0], out[1]);
    for (let i = 1; i < out.length - 1; i++) assert.ok(near(gap(out[i], out[i + 1]), g0, 1e-6));
});

test('fairPoints pins the endpoints and smooths a spike inward', () => {
    const spike = [{ r: 0, y: 0 }, { r: 0, y: 1 }, { r: 10, y: 2 }, { r: 0, y: 3 }, { r: 0, y: 4 }];
    const faired = fairPoints(spike, 1);
    assert.deepEqual(faired[0], { r: 0, y: 0 });                   // first pinned
    assert.deepEqual(faired[faired.length - 1], { r: 0, y: 4 });   // last pinned
    assert.ok(faired[2].r < 10 && faired[2].r > 0);                // spike pulled in, not flattened
});

test('fairPoints with window 0 is a pure copy (new objects, same values)', () => {
    const pts = [{ r: 1, y: 2 }, { r: 3, y: 4 }];
    const out = fairPoints(pts, 0);
    assert.deepEqual(out, pts);
    assert.notEqual(out[0], pts[0]);   // copied, not aliased
});

test('chainOutline returns SAMPLES points, all clamped to the legal r range', () => {
    const nodes = [{ r: 30, y: 0 }, { r: 40, y: 45 }, { r: 35, y: 95 }];
    const out = chainOutline(nodes, [null, null]);
    assert.equal(out.length, SAMPLES);
    for (const p of out) {
        assert.ok(p.r >= MIN_R && p.r <= R_MAX);
    }
});

test('toProfile is bottom-first, re-based to y=0, and draw-direction invariant', () => {
    const nodes = [{ r: 30, y: 0 }, { r: 40, y: 45 }, { r: 35, y: 95 }];
    const up = toProfile(nodes, [null, null]);
    assert.ok(up);
    assert.equal(up[0].y, 0);                                      // re-based
    for (let i = 1; i < up.length; i++) assert.ok(up[i].y >= up[i - 1].y);   // monotonic up

    // Drawing the same bowl rim-first must yield the same profile.
    const down = toProfile(nodes.slice().reverse(), [null, null]);
    assert.equal(down.length, up.length);
    for (let i = 0; i < up.length; i++) {
        assert.ok(near(up[i].r, down[i].r, 1e-9) && near(up[i].y, down[i].y, 1e-9));
    }
});

test('toProfile rejects degenerate shapes (too short / too thin)', () => {
    assert.equal(toProfile([{ r: 30, y: 0 }, { r: 30, y: 2 }], [null]), null);   // height < 5mm
    assert.equal(toProfile([{ r: 1, y: 0 }, { r: 1, y: 50 }], [null]), null);    // max r < 2mm
    assert.equal(toProfile([{ r: 30, y: 0 }], []), null);                        // single node
});

test('dims reports widest diameter and total height', () => {
    const d = dims([{ r: 10, y: 0 }, { r: 25, y: 40 }, { r: 20, y: 90 }]);
    assert.equal(d.maxD, 50);
    assert.equal(d.height, 90);
});

test('defaultChain is a valid, previewable bowl', () => {
    const { nodes, ctrls } = defaultChain();
    assert.ok(nodes.length >= 2);
    assert.ok(toProfile(nodes, ctrls));
});

test('encodeDesign → decodeDesign round-trips a chain design', () => {
    const design = {
        nodes: [{ r: 30, y: 0 }, { r: 42, y: 45 }, { r: 35, y: 95 }],
        ctrls: [{ cr: 40, cy: 20 }, null],
        band: [0, 1], wall: 2.5, foot: 3, rim: 5,
    };
    const back = decodeDesign(encodeDesign(design));
    assert.ok(back);
    assert.equal(back.nodes.length, 3);
    assert.ok(near(back.nodes[1].r, 42) && near(back.nodes[1].y, 45));
    assert.ok(near(back.ctrls[0].cr, 40) && near(back.ctrls[0].cy, 20));
    assert.equal(back.ctrls[1], null);
    assert.equal(back.wall, 2.5);
    assert.equal(back.foot, 3);
    assert.equal(back.rim, 5);
});

test('decodeDesign rejects garbage and clamps out-of-range values', () => {
    assert.equal(decodeDesign('not-base64-at-all!!'), null);
    assert.equal(decodeDesign(''), null);
    // Hand-built payload with a wild radius and wall — must come back clamped.
    const enc = encodeDesign({
        nodes: [{ r: 9999, y: -50 }, { r: 40, y: 95 }],
        ctrls: [null], band: [0, 1], wall: 99, foot: 3, rim: 5,
    });
    const back = decodeDesign(enc);
    assert.ok(back.nodes[0].r <= R_MAX && back.nodes[0].r >= MIN_R);
    assert.ok(back.nodes[0].y >= 0 && back.nodes[0].y <= H_MAX);
    assert.ok(back.wall >= 1 && back.wall <= 6);
});
