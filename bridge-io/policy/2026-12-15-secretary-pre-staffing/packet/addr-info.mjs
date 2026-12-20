#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(errorCode, reason) {
  return {
    ok: false,
    lo_addr: "",
    has_ipv6_loopback: false,
    interfaces: [],
    sanitized_interfaces: [],
    error_code: errorCode,
    reason,
  };
}

export function validateAddrInfo(data) {
  if (!Array.isArray(data)) {
    return fail("E_SCHEMA_NOT_ARRAY", "ip -j addr show output must be a JSON array");
  }

  let loSeen = false;
  let hasLoopbackIpv4 = false;
  let hasLoopbackIpv6 = false;
  const interfaces = [];
  const sanitizedInterfaces = [];

  for (let i = 0; i < data.length; i += 1) {
    const iface = data[i];
    if (!isPlainObject(iface)) {
      return fail("E_SCHEMA_INTERFACE_OBJECT", `interface entry at index ${i} must be an object`);
    }
    if (typeof iface.ifname !== "string" || iface.ifname.length === 0) {
      return fail("E_SCHEMA_IFNAME", `interface entry at index ${i} is missing a valid ifname`);
    }
    if (!Array.isArray(iface.addr_info)) {
      return fail(
        "E_SCHEMA_ADDR_INFO",
        `interface '${iface.ifname}' must have an array addr_info field`,
      );
    }

    interfaces.push(iface.ifname);
    const sanitizedAddrs = [];

    if (iface.ifname === "lo") {
      loSeen = true;
      if (iface.addr_info.length === 0) {
        return fail("E_EMPTY_ADDR_INFO", "interface 'lo' has empty addr_info");
      }

      for (let j = 0; j < iface.addr_info.length; j += 1) {
        const addr = iface.addr_info[j];
        if (!isPlainObject(addr)) {
          return fail("E_SCHEMA_ADDR_ENTRY", `lo addr_info[${j}] must be an object`);
        }
        if (
          typeof addr.family !== "string" ||
          typeof addr.local !== "string" ||
          !Number.isInteger(addr.prefixlen)
        ) {
          return fail(
            "E_SCHEMA_ADDR_FIELDS",
            `lo addr_info[${j}] must include string family, string local, and integer prefixlen`,
          );
        }

        sanitizedAddrs.push({
          family: addr.family,
          local: addr.local,
          prefixlen: addr.prefixlen,
          ...(typeof addr.scope === "string" ? { scope: addr.scope } : {}),
        });

        if (addr.family === "inet") {
          if (addr.local === "127.0.0.1" && addr.prefixlen === 8) {
            hasLoopbackIpv4 = true;
          } else if (addr.local !== "127.0.0.1" && !addr.local.startsWith("127.")) {
            return fail(
              "E_NONLOOPBACK_IPV4_ON_LO",
              `disallowed non-loopback IPv4 address on lo: ${addr.local}/${addr.prefixlen}`,
            );
          } else if (addr.local !== "127.0.0.1") {
            return fail(
              "E_WRONG_IPV4_LOCAL",
              `disallowed IPv4 local address on lo: ${addr.local}/${addr.prefixlen}`,
            );
          } else {
            return fail(
              "E_BAD_IPV4_PREFIXLEN",
              `127.0.0.1 on lo must have prefixlen 8 (got ${addr.prefixlen})`,
            );
          }
        } else if (addr.family === "inet6") {
          if (addr.local === "::1" && addr.prefixlen === 128) {
            hasLoopbackIpv6 = true;
          } else {
            return fail(
              "E_NONLOOPBACK_IPV6_ON_LO",
              `disallowed IPv6 address on lo: ${addr.local}/${addr.prefixlen}`,
            );
          }
        } else {
          return fail("E_DISALLOWED_FAMILY_ON_LO", `disallowed address family on lo: ${addr.family}`);
        }
      }
    } else {
      if (iface.addr_info.length > 0) {
        const first = iface.addr_info[0];
        const summary = isPlainObject(first)
          ? `${String(first.family ?? "unknown")} ${String(first.local ?? "unknown")}`
          : "non-empty addr_info";
        return fail(
          "E_NONLOOPBACK_INTERFACE_ADDR",
          `non-lo interface '${iface.ifname}' must have zero addresses (found ${summary})`,
        );
      }
    }

    sanitizedInterfaces.push({
      ifname: iface.ifname,
      addr_info: sanitizedAddrs,
    });
  }

  if (!loSeen || !hasLoopbackIpv4) {
    return fail("E_ABSENT_LOOPBACK_IPV4", "required 127.0.0.1/8 address on interface 'lo' is absent");
  }

  return {
    ok: true,
    lo_addr: "127.0.0.1/8",
    has_ipv6_loopback: hasLoopbackIpv6,
    interfaces,
    sanitized_interfaces: sanitizedInterfaces,
    error_code: null,
    reason: null,
  };
}

export function parseAndValidateAddrInfo(rawText) {
  if (typeof rawText !== "string" || rawText.trim().length === 0) {
    return fail("E_EMPTY_INPUT", "ip -j addr show output is empty");
  }
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    return fail(
      "E_MALFORMED_JSON",
      `ip -j addr show produced malformed JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return validateAddrInfo(parsed);
}

function runCli(argv) {
  let rawJson = "";
  let printLoAddrOnly = false;
  let useStdin = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--stdin") {
      useStdin = true;
    } else if (arg === "--print-lo-addr") {
      printLoAddrOnly = true;
    } else if (arg === "--json") {
      if (i + 1 >= argv.length) {
        process.stderr.write("--json requires a value\n");
        process.exit(2);
      }
      rawJson = argv[i + 1];
      i += 1;
    } else if (!arg.startsWith("-")) {
      rawJson = arg;
    } else {
      process.stderr.write(`unknown argument: ${arg}\n`);
      process.exit(2);
    }
  }

  if (useStdin) {
    rawJson = readFileSync(0, "utf8");
  }

  const result = parseAndValidateAddrInfo(rawJson);
  if (printLoAddrOnly) {
    if (result.ok) {
      process.stdout.write(`${result.lo_addr}\n`);
      process.exit(0);
    }
    process.exit(1);
  }

  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exit(result.ok ? 0 : 1);
}

const isMain =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  runCli(process.argv.slice(2));
}
