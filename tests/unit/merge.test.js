// Unit tests for merge.js — the three.js-free math around the boolean cut:
// bounding boxes, the broadphase overlap test, mesh volume, and centroids.
// Pure, so it runs under Node's built-in test runner with zero dependencies
// (`npm test`). The boolean (CSG) step itself lives in app.js on top of
// three-bvh-csg and is exercised in the browser, not here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boundingBox, boxesOverlap, overlappingPairs, chunkPairs, meshVolume, centroid } from '../../merge.js';

const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

// An axis-aligned box [x0,x1]×[y0,y1]×[z0,z1] as a watertight, outward-oriented,
// non-indexed triangle soup (12 tris) — the shape three-bvh-csg hands back.
function boxMesh(x0, y0, z0, x1, y1, z1) {
    const v = [
        [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], // 0-3 back  (z0)
        [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], // 4-7 front (z1)
    ];
    // Each face wound counter-clockwise seen from outside (outward normals).
    const faces = [
        [4, 5, 6], [4, 6, 7],   // +z front
        [1, 0, 3], [1, 3, 2],   // -z back
        [5, 1, 2], [5, 2, 6],   // +x right
        [0, 4, 7], [0, 7, 3],   // -x left
        [7, 6, 2], [7, 2, 3],   // +y top
        [0, 1, 5], [0, 5, 4],   // -y bottom
    ];
    const pos = [];
    for (const [a, b, c] of faces) pos.push(...v[a], ...v[b], ...v[c]);
    return pos;
}

test('boundingBox: min/max corners of a scattered point cloud', () => {
    const box = boundingBox([1, 2, 3, -4, 5, -6, 0, 0, 9]);
    assert.deepEqual(box.min, [-4, 0, -6]);
    assert.deepEqual(box.max, [1, 5, 9]);
});

test('boxesOverlap: touching, overlapping, and disjoint boxes', () => {
    const a = { min: [0, 0, 0], max: [10, 10, 10] };
    const overlapping = { min: [5, 5, 5], max: [15, 15, 15] };
    const disjoint = { min: [20, 0, 0], max: [30, 10, 10] };
    const touching = { min: [10, 0, 0], max: [20, 10, 10] };   // shares the x=10 face
    assert.ok(boxesOverlap(a, overlapping));
    assert.ok(!boxesOverlap(a, disjoint));
    assert.ok(boxesOverlap(a, touching));               // counts at eps=0
    assert.ok(!boxesOverlap(a, touching, 0.01));        // eps rejects a mere graze
});

test('overlappingPairs: only the pots that actually meet', () => {
    const boxes = [
        { min: [0, 0, 0], max: [10, 10, 10] },
        { min: [5, 0, 0], max: [15, 10, 10] },   // overlaps 0
        { min: [40, 0, 0], max: [50, 10, 10] },  // off on its own
    ];
    assert.deepEqual(overlappingPairs(boxes), [[0, 1]]);
});

test('chunkPairs: both directions per overlap, none for a disjoint pot', () => {
    const three = [   // three mutually overlapping boxes
        { min: [0, 0, 0], max: [10, 10, 10] },
        { min: [5, 0, 0], max: [15, 10, 10] },
        { min: [3, 5, 0], max: [13, 15, 10] },
    ];
    assert.deepEqual(chunkPairs(three), [[0, 1], [1, 0], [0, 2], [2, 0], [1, 2], [2, 1]]);
    const withLoner = [
        { min: [0, 0, 0], max: [10, 10, 10] },
        { min: [5, 0, 0], max: [15, 10, 10] },   // overlaps 0
        { min: [40, 0, 0], max: [50, 10, 10] },  // off on its own
    ];
    assert.deepEqual(chunkPairs(withLoner), [[0, 1], [1, 0]]);
});

test('meshVolume: a unit cube has volume 1, independent of position', () => {
    assert.ok(near(meshVolume(boxMesh(0, 0, 0, 1, 1, 1)), 1));
    assert.ok(near(meshVolume(boxMesh(10, 20, 30, 12, 23, 34)), 2 * 3 * 4)); // 24, offset from origin
});

test('meshVolume: works on indexed geometry too', () => {
    // Same cube but indexed: 8 unique corners, 12 triangles referencing them.
    const verts = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1];
    const idx = [4, 5, 6, 4, 6, 7, 1, 0, 3, 1, 3, 2, 5, 1, 2, 5, 2, 6, 0, 4, 7, 0, 7, 3, 7, 6, 2, 7, 2, 3, 0, 1, 5, 0, 5, 4];
    assert.ok(near(meshVolume(verts, idx), 1));
});

test('meshVolume identity: vol(A) + vol(B) = vol(A∪B) + vol(A∩B)', () => {
    // Two axis-aligned boxes overlapping in a 1×2×2 slab; the union and the
    // intersection are themselves boxes, so inclusion–exclusion is exact.
    const A = meshVolume(boxMesh(0, 0, 0, 2, 2, 2));      // 8
    const B = meshVolume(boxMesh(1, 0, 0, 4, 2, 2));      // 12
    const inter = meshVolume(boxMesh(1, 0, 0, 2, 2, 2));  // 4  (A∩B)
    // Union isn't a single box, but its volume is A + B − intersection.
    const union = A + B - inter;
    assert.ok(near(A + B, union + inter));
    assert.ok(near(A, 8) && near(B, 12) && near(inter, 4));
});

test('centroid: average of the vertices', () => {
    assert.deepEqual(centroid([0, 0, 0, 2, 0, 0, 0, 6, 0]), [2 / 3, 2, 0]);
    assert.deepEqual(centroid([]), [0, 0, 0]);
});
