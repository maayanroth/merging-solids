// Unit tests for arrange.js — the pure layout + world-space transform math for
// the arrange stage. Zero dependencies, runs under `node --test`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { profileMaxRadius, initialLayout, applyMatrixToPositions } from '../../arrange.js';

const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

test('profileMaxRadius returns the widest radius', () => {
    assert.equal(profileMaxRadius([{ r: 10, y: 0 }, { r: 34, y: 40 }, { r: 28, y: 90 }]), 34);
    assert.equal(profileMaxRadius([{ r: 5, y: 0 }]), 5);
});

test('initialLayout produces the right count, centred on the origin', () => {
    const four = initialLayout(4, 40);
    assert.equal(four.length, 4);
    const sumX = four.reduce((s, p) => s + p.x, 0);
    assert.ok(near(sumX, 0), 'row should be centred on x=0');
    for (const p of four) { assert.equal(p.y, 0); assert.equal(p.z, 0); }
});

test('initialLayout spaces neighbours by exactly `spacing`', () => {
    const pts = initialLayout(3, 50);
    assert.ok(near(pts[1].x - pts[0].x, 50));
    assert.ok(near(pts[2].x - pts[1].x, 50));
    // 3 bowls centred → middle one at the origin.
    assert.ok(near(pts[1].x, 0));
});

test('initialLayout of a single bowl sits at the origin', () => {
    assert.deepEqual(initialLayout(1, 40), [{ x: 0, y: 0, z: 0 }]);
});

test('applyMatrixToPositions with identity leaves vertices unchanged', () => {
    const I = [1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  0, 0, 0, 1];
    const pos = new Float32Array([1, 2, 3, -4, 5, -6]);
    const out = applyMatrixToPositions(pos, I);
    for (let i = 0; i < pos.length; i++) assert.ok(near(out[i], pos[i]));
    assert.ok(out instanceof Float32Array);
    assert.notEqual(out, pos);   // new buffer, not aliased
});

test('applyMatrixToPositions applies a translation (column-major m[12..14])', () => {
    const T = [1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  10, 20, 30, 1];
    const out = applyMatrixToPositions(new Float32Array([1, 2, 3]), T);
    assert.ok(near(out[0], 11) && near(out[1], 22) && near(out[2], 33));
});

test('applyMatrixToPositions applies a 90° rotation about Y: (r,0,0) → (0,0,−r)', () => {
    // THREE.Matrix4 for RotationY(θ), column-major:
    //   [ cosθ, 0, −sinθ, 0,  0,1,0,0,  sinθ,0,cosθ,0,  0,0,0,1 ]
    // At θ=90°: cos=0, sin=1.
    const Ry90 = [0, 0, -1, 0,  0, 1, 0, 0,  1, 0, 0, 0,  0, 0, 0, 1];
    const out = applyMatrixToPositions(new Float32Array([5, 0, 0]), Ry90);
    assert.ok(near(out[0], 0) && near(out[1], 0) && near(out[2], -5));
});

test('applyMatrixToPositions preserves length under rotation', () => {
    const Ry90 = [0, 0, -1, 0,  0, 1, 0, 0,  1, 0, 0, 0,  0, 0, 0, 1];
    const v = new Float32Array([3, 4, 12]);
    const out = applyMatrixToPositions(v, Ry90);
    const len = a => Math.hypot(a[0], a[1], a[2]);
    assert.ok(near(len(out), len(v), 1e-5));
});
