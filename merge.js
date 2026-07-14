// merge.js — pure geometry for the merge stage: the cheap, three.js-free math
// that surrounds the boolean (CSG) cut. No DOM, no three.js (the CSG itself
// lives in app.js on top of three-bvh-csg), so this unit-tests under node --test
// like profile.js, cup.js and arrange.js.
//
// The merge stage takes the posed pots in world space (arrange.js's
// applyMatrixToPositions bakes each pot's vertices into a common frame), finds
// which ones actually overlap, feeds those pairs to the boolean engine, and
// reports volumes so the potter sees how much clay each cut removes. Everything
// here is the surrounding bookkeeping: axis-aligned bounds, a broadphase overlap
// test, mesh volume, and a centroid for exploding offcuts outward in the view.

// Axis-aligned bounds of a flat [x,y,z, x,y,z, …] world-space vertex buffer.
// Returns { min:[x,y,z], max:[x,y,z] }; an empty buffer yields a zero box.
export function boundingBox(positions) {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i += 3) {
        for (let k = 0; k < 3; k++) {
            const v = positions[i + k];
            if (v < min[k]) min[k] = v;
            if (v > max[k]) max[k] = v;
        }
    }
    if (!positions.length) return { min: [0, 0, 0], max: [0, 0, 0] };
    return { min, max };
}

// Do two axis-aligned boxes overlap? `eps` shrinks the test so pots that merely
// graze (shared surface, no shared volume) don't count as overlapping — a cheap
// broadphase to skip boolean work on pairs that can't produce a real offcut.
export function boxesOverlap(a, b, eps = 0) {
    for (let k = 0; k < 3; k++) {
        if (a.min[k] > b.max[k] - eps || b.min[k] > a.max[k] - eps) return false;
    }
    return true;
}

// Unordered index pairs [i,j] (i<j) whose boxes overlap — the pot pairs worth
// handing to the boolean engine. `boxes` is one bounding box per pot, in order.
export function overlappingPairs(boxes, eps = 0) {
    const pairs = [];
    for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
            if (boxesOverlap(boxes[i], boxes[j], eps)) pairs.push([i, j]);
        }
    }
    return pairs;
}

// Ordered index pairs [i,j] for every selectable cut chunk: for each unordered
// overlapping pair, BOTH directions (i,j) and (j,i). Chunk (i,j) is "the part of
// bowl i that lies inside bowl j" — bowl i's copy of the overlap, the piece you'd
// trim off bowl i. So two touching pots give two chunks (each bowl's copy of the
// shared lens). Built on top of overlappingPairs.
export function chunkPairs(boxes, eps = 0) {
    const chunks = [];
    for (const [i, j] of overlappingPairs(boxes, eps)) { chunks.push([i, j]); chunks.push([j, i]); }
    return chunks;
}

// Signed volume (mm³) of a closed triangle mesh: sum of the signed volumes of
// the tetrahedra each triangle forms with the origin, V = Σ v0·(v1×v2) / 6.
// For an outward-oriented watertight mesh this is positive and independent of
// where the origin sits. `indices` may be null/omitted for a non-indexed buffer
// (three-bvh-csg returns non-indexed geometry) — then vertices are read in
// consecutive triples. Divide by 1000 for mL.
export function meshVolume(positions, indices = null) {
    let v = 0;
    const tri = (a, b, c) => {
        const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
        const bx = positions[b], by = positions[b + 1], bz = positions[b + 2];
        const cx = positions[c], cy = positions[c + 1], cz = positions[c + 2];
        // v0 · (v1 × v2)
        v += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    };
    if (indices) {
        for (let t = 0; t < indices.length; t += 3) {
            tri(indices[t] * 3, indices[t + 1] * 3, indices[t + 2] * 3);
        }
    } else {
        for (let i = 0; i < positions.length; i += 9) tri(i, i + 3, i + 6);
    }
    return v / 6;
}

// Centroid [x,y,z] of a vertex buffer (plain average of the points). Used to
// pick the direction to slide an offcut away from the merged form so it reads as
// a separate floating chunk in the exploded view.
export function centroid(positions) {
    const c = [0, 0, 0];
    const n = positions.length / 3;
    if (!n) return c;
    for (let i = 0; i < positions.length; i += 3) {
        c[0] += positions[i]; c[1] += positions[i + 1]; c[2] += positions[i + 2];
    }
    return [c[0] / n, c[1] / n, c[2] / n];
}
