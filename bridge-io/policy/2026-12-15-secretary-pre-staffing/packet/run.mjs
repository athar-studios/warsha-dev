#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const args = {
    proxyUrl: "http://127.0.0.1:18767/rpc",
    phase: "primary",
    locale: "en",
    projectId: "",
    out: "",
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = argv[index + 1];
    if (arg === "--proxy") {
      args.proxyUrl = next;
      index += 1;
    } else if (arg === "--phase") {
      args.phase = next;
      index += 1;
    } else if (arg === "--locale") {
      args.locale = next;
      index += 1;
    } else if (arg === "--project-id") {
      args.projectId = next;
      index += 1;
    } else if (arg === "--out") {
      args.out = next;
      index += 1;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (args.locale !== "en" && args.locale !== "ar") {
  throw new Error("--locale must be en or ar");
}
if (args.phase !== "primary" && args.phase !== "verify") {
  throw new Error("--phase must be primary or verify");
}
if (!args.out) {
  throw new Error("--out is required");
}
if (args.phase === "verify" && !args.projectId) {
  throw new Error("--project-id is required in verify phase");
}

const fixture = JSON.parse(
  readFileSync(path.join(here, "fixtures", `${args.locale}.json`), "utf8"),
);
const rolesSetPayload = JSON.parse(
  readFileSync(path.join(here, "fixtures", "roles-set.json"), "utf8"),
);

let nextId = 1;
async function rpc(method, params = {}) {
  const response = await fetch(args.proxyUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId, method, params }),
  });
  nextId += 1;
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`${method} returned non-JSON response (HTTP ${response.status})`);
  }
  if (!response.ok || body.error) {
    const message = body.error?.message ?? `HTTP ${response.status}`;
    throw new Error(`${method} failed: ${message}`);
  }
  return body.result;
}

function projectIds(projects) {
  return projects.map((project) => project.id);
}

async function collectUsage(projectId) {
  return {
    subscription_window: await rpc("usage.subscription_window"),
    by_time: await rpc("usage.by_time", { granularity: "day", project_id: projectId }),
    by_dimension: await rpc("usage.by_dimension", {
      dimension: "agent_role",
      project_id: projectId,
    }),
  };
}

async function runPrimary() {
  await rpc("health");
  await rpc("roles.list");
  await rpc("roles.set", rolesSetPayload);

  const projectsBefore = projectIds(await rpc("projects.list"));
  const project = await rpc("projects.create_pending", fixture.create_pending);
  const projectId = project.id;

  await rpc("budget.set", { project_id: projectId, cents: fixture.budget_cents });
  const budget = await rpc("budget.show", { project_id: projectId });

  await rpc("interview.start", {
    project_id: projectId,
    seed_idea: fixture.seed_idea,
  });

  let lastTurnOutcome = null;
  for (const answer of fixture.answers) {
    lastTurnOutcome = await rpc("interview.turn", {
      project_id: projectId,
      reply: answer,
    });
  }

  const interviewStatus = await rpc("interview.status", { project_id: projectId });
  const staffing = await rpc("staffing.get", { project_id: projectId });
  const projectsAfterInterview = projectIds(await rpc("projects.list"));

  const runsAfterInterview = {};
  for (const id of projectsAfterInterview) {
    runsAfterInterview[id] = await rpc("runs.list", { project_id: id });
  }

  return {
    phase: "primary",
    locale: args.locale,
    project_id: projectId,
    project,
    budget,
    interview_status: interviewStatus,
    last_turn_outcome: lastTurnOutcome,
    staffing,
    projects_before: projectsBefore,
    projects_after_interview: projectsAfterInterview,
    runs_after_interview: runsAfterInterview,
    usage: await collectUsage(projectId),
  };
}

async function runVerify() {
  const projectId = args.projectId;
  await rpc("health");
  const projectsAfterRestart = projectIds(await rpc("projects.list"));
  const projectAfterRestart = await rpc("projects.get", { id: projectId });
  const interviewStatus = await rpc("interview.status", { project_id: projectId });
  const staffing = await rpc("staffing.get", { project_id: projectId });
  const runs = await rpc("runs.list", { project_id: projectId });

  return {
    phase: "verify",
    locale: args.locale,
    project_id: projectId,
    project_after_restart: projectAfterRestart,
    interview_status: interviewStatus,
    staffing,
    projects_after_restart: projectsAfterRestart,
    runs_after_restart: { [projectId]: runs },
    usage: await collectUsage(projectId),
  };
}

const output = args.phase === "primary" ? await runPrimary() : await runVerify();
writeFileSync(args.out, `${JSON.stringify(output, null, 2)}\n`, { mode: 0o600 });
console.log(JSON.stringify({ ok: true, phase: args.phase, project_id: output.project_id }));
