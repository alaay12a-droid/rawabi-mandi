import assert from "node:assert/strict";
import { addOrMergeCartLine } from "../utils/cartPricing.ts";
import {
  decrementItemLines,
  findSingleLineKey,
  incrementLine,
  totalQuantityForItem,
} from "../utils/cartQuantity.ts";

const tays = { id: "tays", price: 1500 };
const rice = { id: "rice", price: 7 };
const lamb = { id: "lamb", price: 90 };

// ── Tays (item with a customization line): add 1 → decrement → removed ──
let cart = addOrMergeCartLine([], tays, 1, { variantId: "tays:base", unitPrice: 1500 }, 1500);
assert.equal(totalQuantityForItem(cart, "tays"), 1);
cart = decrementItemLines(cart, "tays");
assert.equal(cart.length, 0, "quantity 1 → minus removes the item from the cart");
assert.equal(totalQuantityForItem(cart, "tays"), 0);

// ── Tays: 3 on one line, minus walks 3 → 2 → 1 → removed ──
cart = addOrMergeCartLine([], lamb, 3, { variantId: "lamb:base", unitPrice: 90 }, 90);
cart = decrementItemLines(cart, "lamb");
assert.equal(cart[0].quantity, 2);
cart = decrementItemLines(cart, "lamb");
assert.equal(cart[0].quantity, 1);
cart = decrementItemLines(cart, "lamb");
assert.equal(cart.length, 0);

// ── Plus on a single existing line raises that line ──
cart = addOrMergeCartLine([], tays, 1, { variantId: "tays:base", unitPrice: 1500 }, 1500);
const onlyKey = findSingleLineKey(cart, "tays");
assert.ok(onlyKey, "single line is found");
cart = incrementLine(cart, onlyKey!);
assert.equal(cart[0].quantity, 2);
assert.equal(cart.length, 1);

// ── Several lines of the same item: no single line, minus reduces the newest ──
cart = addOrMergeCartLine([], tays, 2, { size: "كبير", variantId: "tays:size:كبير", unitPrice: 1700 }, 1700);
cart = addOrMergeCartLine(cart, tays, 1, { size: "وسط", variantId: "tays:size:وسط", unitPrice: 1500 }, 1500);
assert.equal(findSingleLineKey(cart, "tays"), null, "two lines → plus must open the options sheet");
assert.equal(totalQuantityForItem(cart, "tays"), 3);
cart = decrementItemLines(cart, "tays");
assert.equal(cart.length, 1, "newest line (quantity 1) removed first");
assert.equal(cart[0].customization?.size, "كبير");
assert.equal(totalQuantityForItem(cart, "tays"), 2);

// ── Other items are never touched ──
cart = addOrMergeCartLine(cart, rice, 1);
const before = cart.find((line) => line.item.id === "rice");
cart = decrementItemLines(cart, "tays");
cart = decrementItemLines(cart, "tays");
assert.equal(totalQuantityForItem(cart, "tays"), 0);
assert.equal(cart.length, 1);
assert.deepEqual(cart[0], before, "rice line is untouched");

// ── Rice (plain item) keeps working: add, add, minus, minus ──
cart = addOrMergeCartLine([], rice, 1);
cart = addOrMergeCartLine(cart, rice, 1);
assert.equal(cart[0].quantity, 2);
cart = decrementItemLines(cart, "rice");
assert.equal(cart[0].quantity, 1);
cart = decrementItemLines(cart, "rice");
assert.equal(cart.length, 0);

// ── Edge cases: unknown item / empty cart / unknown key change nothing ──
assert.deepEqual(decrementItemLines([], "x"), []);
cart = addOrMergeCartLine([], rice, 1);
assert.equal(decrementItemLines(cart, "missing"), cart);
assert.equal(incrementLine(cart, "missing"), cart);
assert.equal(findSingleLineKey(cart, "missing"), null);

console.log("cart quantity regression tests passed");
