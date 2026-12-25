// Takes the search helper out of public/index.html and tests it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const plain = new Function(html.match(/function plain\(s\) \{.*\}/)[0] + "; return plain;")();

test("the search finds Spanish names typed without accents, and Thai words as they are", () => {
  assert.equal(plain("Zócalo"), "zocalo");
  assert.equal(plain("Museo Nacional de Antropología"), "museo nacional de antropologia");
  assert.equal(plain("ถนนคนเดิน"), "ถนนคนเดิน");
});
