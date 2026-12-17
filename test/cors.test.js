import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { createLocalServer } from "../src/server.js";
import { tempDir } from "./helpers.js";

test("CORS разрешает Cache-Control для SSE-префлайта", async (t) => {
  const dir = await tempDir(t);
  const server = await createLocalServer({
    config: {
      service: "cfmod-local",
      version: "test",
      host: "127.0.0.1",
      port: 0,
      dataFile: path.join(dir, "state.json"),
      extensionDir: "",
      extensionApiToken: "",
      mainPollEnabled: false,
      outboxEnabled: false,
      mainBaseUrl: "",
      publicUrls: { apiPublicUrl: "", webClientPublicUrl: "" },
      endpoints: { localApi: "http://127.0.0.1:8100" },
      limits: { sseHeartbeatMs: 20000, qrTtlMs: 300000 },
      installedVersion: ""
    }
  });
  await server.start();
  t.after(() => server.stop());
  const base = `http://127.0.0.1:${server.server.address().port}`;

  const response = await fetch(`${base}/api/stream`, {
    method: "OPTIONS",
    headers: {
      Origin: "chrome-extension://example",
      "Access-Control-Request-Method": "GET",
      "Access-Control-Request-Headers": "cache-control"
    }
  });
  assert.equal(response.status, 204);
  const allow = response.headers.get("access-control-allow-headers") || "";
  assert.match(allow, /Cache-Control/i);
  assert.match(allow, /Content-Type/i);
  assert.match(allow, /Authorization/i);
});
