#!/usr/bin/env node
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const args = {
    listen: "127.0.0.1:18767",
    upstream: "http://127.0.0.1:18766/rpc",
    ledger: "",
    configPath: "",
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = argv[index + 1];
    if (arg === "--listen") {
      args.listen = next;
      index += 1;
    } else if (arg === "--upstream") {
      args.upstream = next;
      index += 1;
    } else if (arg === "--ledger") {
      args.ledger = next;
      index += 1;
    } else if (arg === "--config") {
      args.configPath = next;
      index += 1;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return args;
}

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => deepEqual(item, b[index]))
    );
  }
  if (isRecord(a) && isRecord(b)) {
    const aKeys = Object.keys(a).sort();
    const bKeys = Object.keys(b).sort();
    return deepEqual(aKeys, bKeys) && aKeys.every((key) => deepEqual(a[key], b[key]));
  }
  return false;
}

const ALLOWED_PARAMS = {
  health: [],
  "roles.list": [],
  "roles.set": ["config"],
  "projects.list": [],
  "projects.create_pending": [
    "name",
    "description",
    "language",
    "confinement",
    "approval_mode",
    "repo_path",
    "repo_url",
  ],
  "projects.get": ["id"],
  "budget.set": ["project_id", "cents"],
  "budget.show": ["project_id"],
  "interview.start": ["project_id", "seed_idea"],
  "interview.turn": ["project_id", "reply"],
  "interview.status": ["project_id"],
  "staffing.get": ["project_id"],
  "runs.list": ["project_id"],
  "usage.by_dimension": ["dimension", "project_id"],
  "usage.by_time": ["granularity", "project_id"],
  "usage.subscription_window": [],
};

const args = parseArgs(process.argv.slice(2));
if (!args.ledger) throw new Error("--ledger is required");
if (!args.configPath) throw new Error("--config is required");

const [listenHost, listenPortText] = args.listen.split(":");
const listenPort = Number(listenPortText);
if (!listenHost || !Number.isInteger(listenPort)) {
  throw new Error("--listen must be host:port");
}

const configText = readFileSync(args.configPath, "utf8");
const tokenMatch = configText.match(/auth_token\s*=\s*"([^"]+)"/);
if (!tokenMatch) {
  throw new Error("daemon token not found in config");
}
const daemonToken = tokenMatch[1];

const rolesSetFixture = JSON.parse(
  readFileSync(path.join(here, "fixtures", "roles-set.json"), "utf8"),
);

let seq = 0;
function writeLedger(entry) {
  seq += 1;
  appendFileSync(args.ledger, `${JSON.stringify({ seq, ...entry })}\n`, { mode: 0o600 });
}

function denyReason(method, params) {
  if (!Object.prototype.hasOwnProperty.call(ALLOWED_PARAMS, method)) {
    return "method not allowlisted";
  }
  if (!isRecord(params)) {
    return "params must be a named object";
  }
  const allowed = new Set(ALLOWED_PARAMS[method]);
  for (const key of Object.keys(params)) {
    if (!allowed.has(key)) return `unexpected param: ${key}`;
  }
  if (method === "roles.set" && !deepEqual(params, rolesSetFixture)) {
    return "roles.set payload must equal the frozen mock payload";
  }
  if (method === "budget.set" && params.cents !== 500) {
    return "budget.set cents must be 500";
  }
  if (method === "interview.start" && params.seed_idea !== null) {
    return "interview.start seed_idea must be null";
  }
  if (method === "usage.by_dimension" && params.dimension !== "agent_role") {
    return "usage.by_dimension must use agent_role";
  }
  if (method === "usage.by_time" && params.granularity !== "day") {
    return "usage.by_time must use day granularity";
  }
  return null;
}

function sendJsonRpcError(response, status, id, code, message) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }));
}

const server = createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/healthz") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true }));
    return;
  }

  if (request.method !== "POST" || request.url !== "/rpc") {
    sendJsonRpcError(response, 404, null, -32600, "not found");
    return;
  }

  const chunks = [];
  let size = 0;
  request.on("data", (chunk) => {
    size += chunk.length;
    if (size > 1024 * 1024) {
      request.destroy();
      return;
    }
    chunks.push(chunk);
  });

  request.on("end", async () => {
    const bodyText = Buffer.concat(chunks).toString("utf8");
    let body;
    try {
      body = JSON.parse(bodyText);
    } catch {
      sendJsonRpcError(response, 400, null, -32700, "parse error");
      return;
    }

    const method = typeof body.method === "string" ? body.method : "";
    const params = body.params ?? {};
    const id = body.id ?? null;
    const paramsKeys = isRecord(params) ? Object.keys(params).sort() : [];
    const baseLedger = {
      method,
      params_keys: paramsKeys,
      request_sha256: sha256(bodyText),
      params_sha256: sha256(JSON.stringify(params)),
    };

    const denied = denyReason(method, params);
    if (denied) {
      writeLedger({ ...baseLedger, decision: "deny", reason: denied, status: 403 });
      sendJsonRpcError(response, 403, id, -32601, denied);
      return;
    }

    try {
      const upstreamResponse = await fetch(args.upstream, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${daemonToken}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      });
      const upstreamText = await upstreamResponse.text();
      writeLedger({
        ...baseLedger,
        decision: "allow",
        status: upstreamResponse.status,
        response_sha256: sha256(upstreamText),
      });
      response.writeHead(upstreamResponse.status, { "content-type": "application/json" });
      response.end(upstreamText);
    } catch {
      writeLedger({ ...baseLedger, decision: "error", status: 502 });
      sendJsonRpcError(response, 502, id, -32603, "upstream request failed");
    }
  });
});

server.listen(listenPort, listenHost, () => {
  console.log(JSON.stringify({ ok: true, listening: args.listen }));
});
