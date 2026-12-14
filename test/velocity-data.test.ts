import { test } from "node:test";
import assert from "node:assert/strict";
import { hasSea, parseVelocityData, sameGrid, sampleVelocity, VelocityRecord } from "../src/core/VelocityData";
import { fieldTexels, gridArea, NO_HEIGHT, seaShare } from "../src/webgl/field";

// grib2json-like records on a 3 × 2 grid, cell centres at 0, 1, 2 °E and
// 11, 10 °N. Cell 2 (top right) is land.
const header = (parameterNumber: number) => ({
  parameterCategory: 2,
  parameterNumber,
  lo1: 0,
  la1: 11,
  dx: 1,
  dy: 1,
  nx: 3,
  ny: 2,
});
const records = (u: Array<number | null>, v: Array<number | null>, height?: Array<number | null>): VelocityRecord[] => {
  const list: VelocityRecord[] = [
    { header: header(2), data: u },
    { header: header(3), data: v },
  ];
  if (height) list.push({ header: header(4), data: height });
  return list;
};

const sample = records([1, 1, null, 1, 1, 1], [0, 0, null, 0, 0, 0], [1, 2, -999, 1, 2, 3]);

test("parses u, v and wave height, and marks land", () => {
  const data = parseVelocityData(sample)!;
  assert.equal(data.nx, 3);
  assert.equal(data.ny, 2);
  assert.equal(data.hasHeight, true);
  assert.deepEqual(Array.from(data.valid), [1, 1, 0, 1, 1, 1]);
  assert.equal(data.u[2], 0);
  assert.equal(data.height![1], 2);
});

test("a missing u or v record is rejected", () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(parseVelocityData([{ header: header(2), data: [1] }]), null);
  } finally {
    console.warn = warn;
  }
});

test("grid area spans the cells from edge to edge", () => {
  const area = gridArea(parseVelocityData(sample)!);
  assert.deepEqual(area, { west: -0.5, north: 11.5, width: 3, height: 2, global: false });
  const global = parseVelocityData([
    { header: { ...header(2), nx: 1440, ny: 1, dx: 0.25 }, data: new Array(1440).fill(1) },
    { header: { ...header(3), nx: 1440, ny: 1, dx: 0.25 }, data: new Array(1440).fill(0) },
  ])!;
  assert.equal(gridArea(global).global, true);
});

test("field texels pack u, v, valid and height", () => {
  const texels = fieldTexels(parseVelocityData(sample)!);
  assert.deepEqual(Array.from(texels.slice(0, 4)), [1, 0, 1, 1]);
  // Land: zero vector, invalid, no height.
  assert.deepEqual(Array.from(texels.slice(8, 12)), [0, 0, 0, NO_HEIGHT]);
  const noHeight = fieldTexels(parseVelocityData(records([1], [1]).map((r) => ({ ...r, header: { ...r.header, nx: 1, ny: 1 } })))!);
  assert.equal(noHeight[3], NO_HEIGHT);
});

test("sea share counts the view over valid cells", () => {
  const data = parseVelocityData(sample)!;
  // The whole grid: 5 of 6 cells are sea.
  const share = seaShare({ west: -0.5, north: 11.5, width: 3, height: 2 }, data);
  assert.ok(Math.abs(share - 5 / 6) < 0.02, String(share));
  // Off the grid: no sea at all.
  assert.equal(seaShare({ west: 50, north: 11.5, width: 3, height: 2 }, data), 0);
});

test("two data sets blend linearly, and land is land in either", () => {
  const a = parseVelocityData(sample)!;
  const b = parseVelocityData(records([3, 3, 3, 3, 3, 3], [2, 2, 2, 2, 2, 2], [3, 4, 5, 3, 4, 5]))!;
  assert.equal(sameGrid(a, b), true);
  const mid = sampleVelocity(a, b, 0.5, 0.5, 10.5);
  assert.ok(Math.abs(mid.u - 2) < 1e-9);
  assert.ok(Math.abs(mid.v - 1) < 1e-9);
  assert.equal(sampleVelocity(a, b, 0, 0.5, 10.5).u, 1);
  assert.equal(hasSea(a, b, 0.5, 10.5), true);
  assert.equal(hasSea(a, b, 1.5, 10.5), false);
});
