import test from "node:test";
import assert from "node:assert/strict";
import { findItemPage, paginateItems } from "./pagination.mjs";

test("paginateItems handles empty and invalid lists safely", () => {
  assert.deepEqual(paginateItems([], 1, 24), {
    items: [],
    page: 1,
    pageSize: 24,
    total: 0,
    totalPages: 1,
    startIndex: 0,
    endIndex: 0,
  });
  assert.deepEqual(paginateItems(null, 3, 0), {
    items: [],
    page: 1,
    pageSize: 1,
    total: 0,
    totalPages: 1,
    startIndex: 0,
    endIndex: 0,
  });
});

test("paginateItems slices pages and clamps out-of-range page and pageSize", () => {
  const source = Array.from({ length: 55 }, (_, i) => i + 1);
  const page2 = paginateItems(source, 2, 20);
  assert.equal(page2.page, 2);
  assert.equal(page2.totalPages, 3);
  assert.equal(page2.startIndex, 20);
  assert.equal(page2.endIndex, 40);
  assert.equal(page2.items[0], 21);
  assert.equal(page2.items.at(-1), 40);

  const clampedHigh = paginateItems(source, 99, 20);
  assert.equal(clampedHigh.page, 3);
  assert.deepEqual(clampedHigh.items, source.slice(40));

  const clampedLow = paginateItems(source, -3, 20);
  assert.equal(clampedLow.page, 1);
  assert.equal(clampedLow.items.length, 20);

  const clampedNaN = paginateItems(source, Number.NaN, -5);
  assert.equal(clampedNaN.page, 1);
  assert.equal(clampedNaN.pageSize, 1);
  assert.equal(clampedNaN.totalPages, 55);
  assert.deepEqual(clampedNaN.items, [1]);
});

test("findItemPage resolves 1-based page indices accurately", () => {
  const items = Array.from({ length: 45 }, (_, i) => ({ id: `id-${i}` }));
  assert.equal(findItemPage(items, (item) => item.id === "id-0", 20), 1);
  assert.equal(findItemPage(items, (item) => item.id === "id-19", 20), 1);
  assert.equal(findItemPage(items, (item) => item.id === "id-20", 20), 2);
  assert.equal(findItemPage(items, (item) => item.id === "id-44", 20), 3);
  assert.equal(findItemPage(items, (item) => item.id === "missing", 20), 1);
  assert.equal(findItemPage(null, () => true, 20), 1);
});
