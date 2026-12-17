// Контракт реального софтфона CrmFix — без сетевых вызовов и реальных звонков.
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCallParams, validateCallParams, buildCallEndParams, extractCallSessionId
} from "../shared/todo/call.js";

test("parameters match the exact /api/orders/call/begin contract", () => {
  const p = buildCallParams({
    entityId: "3be141f2-eb54-4a9e-8729-15e21bf73c4d",
    entityType: "Enrollment",
    visiblePhone: "73832853175",
    customerPhone: "*******0557",
    employeeId: "623169"
  });
  assert.equal(p.get("entityId"), "3be141f2-eb54-4a9e-8729-15e21bf73c4d");
  assert.equal(p.get("entityType"), "Enrollment");
  assert.equal(p.get("visiblePhone"), "73832853175");
  assert.equal(p.get("customerPhone"), "*******0557");
  assert.equal(p.get("employeeId"), "623169");
  assert.equal(validateCallParams(p), null);
});

test("entityId/entityType added only as a pair, like the CRM does", () => {
  assert.equal(buildCallParams({ entityId: "x" }).has("entityId"), false);
  assert.equal(buildCallParams({ entityType: "Order" }).has("entityType"), false);
  const p = buildCallParams({ entityId: "x", entityType: "Order" });
  assert.equal(p.get("entityType"), "Order");
});

test("unknown entity type falls back to Enrollment", () => {
  const p = buildCallParams({ entityId: "x", entityType: "Anything" });
  assert.equal(p.get("entityType"), "Enrollment");
});

test("missing required fields reported before any network call", () => {
  const p = buildCallParams({ entityId: "x", entityType: "Enrollment" });
  assert.match(validateCallParams(p), /visiblePhone, customerPhone, employeeId/);
});

test("finish call and session id extraction", () => {
  assert.equal(buildCallEndParams("sess-1").get("callSessionId"), "sess-1");
  assert.equal(buildCallEndParams("").has("callSessionId"), false);
  assert.equal(extractCallSessionId({ Result: { Data: { call_session_id: "sess-2" } } }), "sess-2");
  assert.equal(extractCallSessionId({}), null);
});
