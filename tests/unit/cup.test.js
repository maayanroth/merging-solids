// Unit tests for cup.js — revolving a profile into a watertight solid, and the
// interior-volume integration. Pure math (no three.js), so it runs under Node's
// built-in test runner with zero dependencies (`npm test`).
//
// The watertightness check is the important one: Phase 3's boolean cutting needs
// every input mesh to be a closed 2-manifold (each edge shared by exactly two
// triangles). If a change to the builder ever breaks that, this test catches it
// before it corrupts a cut.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parametricProfile, buildCupSolid, buildFilledSolid, interiorVolume } from '../../cup.js';

const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

// Count how many triangles use each undirected edge.
function edgeUsage(indices) {
    const edges = new Map();
    const key = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`);
    for (let t = 0; t < indices.length; t += 3) {
        const [a, b, c] = [indices[t], indices[t + 1], indices[t + 2]];
        for (const [u, v] of [[a, b], [b, c], [c, a]]) {
            const k = key(u, v);
            edges.set(k, (edges.get(k) || 0) + 1);
        }
    }
    return edges;
}

test('parametricProfile: bottom at y=0, top at y=height, radii stay positive', () => {
    const prof = parametricProfile({ height: 95, rBottom: 30, rTop: 34, belly: 8, steps: 50 });
    assert.equal(prof.length, 50);
    assert.equal(prof[0].y, 0);
    assert.ok(near(prof[prof.length - 1].y, 95));
    for (const p of prof) assert.ok(p.r >= 0.5);
});

test('buildCupSolid returns typed arrays with valid, in-range triangle indices', () => {
    const prof = parametricProfile({ steps: 60 });
    const s = buildCupSolid(prof, null, { segments: 48, wall: 2.5, rim: 5, foot: 3 });
    assert.ok(s.positions instanceof Float32Array);
    assert.ok(s.indices instanceof Uint32Array);
    assert.equal(s.positions.length % 3, 0);
    assert.equal(s.indices.length % 3, 0);

    const nv = s.positions.length / 3;
    for (const i of s.indices) assert.ok(i >= 0 && i < nv, `index ${i} out of range`);
    for (const p of s.positions) assert.ok(Number.isFinite(p), 'position is NaN/Inf');
});

test('buildCupSolid produces a watertight closed mesh (every edge shared by 2 tris)', () => {
    // Cover a few shapes: straight taper, bellied, waisted, no foot, no rim.
    const cases = [
        { belly: 0, foot: 3, rim: 5 },
        { belly: 10, foot: 3, rim: 5 },    // convex bulge
        { belly: -8, foot: 3, rim: 5 },    // concave waist
        { belly: 0, foot: 0, rim: 0 },     // flat bottom, no rim
    ];
    for (const c of cases) {
        const prof = parametricProfile({ belly: c.belly, steps: 60 });
        const s = buildCupSolid(prof, null, { segments: 48, wall: 2.5, rim: c.rim, foot: c.foot });
        const usage = edgeUsage(s.indices);
        for (const [edge, count] of usage) {
            assert.equal(count, 2, `edge ${edge} used ${count}× (not watertight) for ${JSON.stringify(c)}`);
        }
    }
});

test('buildCupSolid revolve is seamless: segment count changes tris but stays watertight', () => {
    const prof = parametricProfile({ steps: 40 });
    for (const segments of [12, 33, 90]) {
        const s = buildCupSolid(prof, null, { segments, wall: 2, rim: 4, foot: 2 });
        const usage = edgeUsage(s.indices);
        let bad = 0;
        for (const count of usage.values()) if (count !== 2) bad++;
        assert.equal(bad, 0, `non-manifold edges at segments=${segments}`);
    }
});

test('buildFilledSolid produces a watertight closed envelope (every edge shared by 2 tris)', () => {
    // The merge stage's cutter must be a closed 2-manifold or booleans corrupt.
    for (const belly of [0, 10, -8]) {
        const prof = parametricProfile({ belly, steps: 50 });
        const s = buildFilledSolid(prof, { segments: 40 });
        assert.ok(s.positions instanceof Float32Array);
        assert.ok(s.indices instanceof Uint32Array);
        const usage = edgeUsage(s.indices);
        for (const [edge, count] of usage) {
            assert.equal(count, 2, `edge ${edge} used ${count}× (not watertight) for belly=${belly}`);
        }
    }
});

test('buildFilledSolid is a filled envelope: more volume than the hollow cup', () => {
    // A cavity-free blob must enclose more than the same profile's hollow vessel.
    const prof = parametricProfile({ steps: 60 });
    const hollowVol = interiorVolume(prof, { wall: 2.5, foot: 3, rim: 5 });
    const filled = buildFilledSolid(prof, { segments: 48 });
    // Signed volume of the filled envelope via the divergence/tetra sum.
    let v = 0;
    const p = filled.positions, idx = filled.indices;
    for (let t = 0; t < idx.length; t += 3) {
        const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
        v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1])
           + p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2])
           + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
    }
    assert.ok(Math.abs(v / 6) > hollowVol, 'filled envelope should enclose more than the hollow interior');
});

test('buildFilledSolid encloses the whole bowl: reaches above the rim and out past the wall', () => {
    // Regression: a too-short cutter left each cut face's rim standing behind.
    const prof = parametricProfile({ steps: 50 });
    const H = prof[prof.length - 1].y, rim = 5;
    const rMax = Math.max(...prof.map(p => p.r));
    const s = buildFilledSolid(prof, { segments: 40, rim });
    let maxY = -Infinity, maxR = 0;
    for (let i = 0; i < s.positions.length; i += 3) {
        const y = s.positions[i + 1];
        const r = Math.hypot(s.positions[i], s.positions[i + 2]);
        if (y > maxY) maxY = y;
        if (r > maxR) maxR = r;
    }
    assert.ok(maxY >= H + rim, `cutter top ${maxY} must clear the rim at ${H + rim}`);
    assert.ok(maxR > rMax, 'cutter must be inflated past the true wall radius');
});

test('interiorVolume is positive and grows with a wider bowl', () => {
    const narrow = parametricProfile({ rBottom: 20, rTop: 24, height: 80, steps: 60 });
    const wide = parametricProfile({ rBottom: 40, rTop: 44, height: 80, steps: 60 });
    const vN = interiorVolume(narrow, { wall: 2.5, foot: 3, rim: 5 });
    const vW = interiorVolume(wide, { wall: 2.5, foot: 3, rim: 5 });
    assert.ok(vN > 0);
    assert.ok(vW > vN, 'wider bowl should hold more');
});

test('interiorVolume of a straight cylinder matches the analytic frustum volume', () => {
    // Inner radius = rBottom - wall, from the inner floor up to the rim opening.
    const height = 100, rBottom = 30, wall = 2.5, foot = 0, rim = 0;
    const prof = parametricProfile({ height, rBottom, rTop: rBottom, belly: 0, steps: 200 });
    const vol = interiorVolume(prof, { wall, foot, rim });
    // floorY = min(foot + floorT, H*0.6); floorT defaults to wall.
    const floorT = wall, floorY = Math.min(foot + floorT, height * 0.6);
    const rInner = rBottom - wall;
    const expected = Math.PI * rInner * rInner * (height - floorY);
    assert.ok(near(vol, expected, 1e-3), `got ${vol}, expected ${expected}`);
});
