import assert from "node:assert/strict";
import test from "node:test";
import { parseAndValidateAddrInfo, validateAddrInfo } from "../packet/addr-info.mjs";

test("1. valid nested IPv4 lo", () => {
  const input = JSON.stringify([
    {
      ifindex: 1,
      ifname: "lo",
      flags: ["LOOPBACK", "UP", "LOWER_UP"],
      addr_info: [
        {
          family: "inet",
          local: "127.0.0.1",
          prefixlen: 8,
          scope: "host",
          label: "lo",
        },
      ],
    },
    {
      ifindex: 2,
      ifname: "eth0",
      flags: ["BROADCAST", "MULTICAST"],
      addr_info: [],
    },
  ]);

  const res = parseAndValidateAddrInfo(input);
  assert.equal(res.ok, true);
  assert.equal(res.lo_addr, "127.0.0.1/8");
  assert.equal(res.has_ipv6_loopback, false);
  assert.deepEqual(res.interfaces, ["lo", "eth0"]);
  assert.equal(res.error_code, null);
});

test("2. valid IPv4 plus ::1/128 lo", () => {
  const input = JSON.stringify([
    {
      ifname: "lo",
      addr_info: [
        { family: "inet", local: "127.0.0.1", prefixlen: 8, scope: "host" },
        { family: "inet6", local: "::1", prefixlen: 128, scope: "host" },
      ],
    },
  ]);

  const res = parseAndValidateAddrInfo(input);
  assert.equal(res.ok, true);
  assert.equal(res.lo_addr, "127.0.0.1/8");
  assert.equal(res.has_ipv6_loopback, true);
});

test("3. missing addr_info", () => {
  const input = JSON.stringify([{ ifname: "lo", flags: ["LOOPBACK", "UP"] }]);
  const res = parseAndValidateAddrInfo(input);
  assert.equal(res.ok, false);
  assert.equal(res.lo_addr, "");
  assert.equal(res.error_code, "E_SCHEMA_ADDR_INFO");
});

test("4. empty addr_info", () => {
  const input = JSON.stringify([{ ifname: "lo", addr_info: [] }]);
  const res = parseAndValidateAddrInfo(input);
  assert.equal(res.ok, false);
  assert.equal(res.lo_addr, "");
  assert.equal(res.error_code, "E_EMPTY_ADDR_INFO");
});

test("5. prefixlen not 8", () => {
  const input = JSON.stringify([
    {
      ifname: "lo",
      addr_info: [{ family: "inet", local: "127.0.0.1", prefixlen: 24 }],
    },
  ]);
  const res = parseAndValidateAddrInfo(input);
  assert.equal(res.ok, false);
  assert.equal(res.lo_addr, "");
  assert.equal(res.error_code, "E_BAD_IPV4_PREFIXLEN");
});

test("6. wrong IPv4 local", () => {
  const input = JSON.stringify([
    {
      ifname: "lo",
      addr_info: [{ family: "inet", local: "127.0.0.2", prefixlen: 8 }],
    },
  ]);
  const res = parseAndValidateAddrInfo(input);
  assert.equal(res.ok, false);
  assert.equal(res.lo_addr, "");
  assert.equal(res.error_code, "E_WRONG_IPV4_LOCAL");
});

test("7. nonloopback IPv4 on lo", () => {
  const input = JSON.stringify([
    {
      ifname: "lo",
      addr_info: [
        { family: "inet", local: "127.0.0.1", prefixlen: 8 },
        { family: "inet", local: "192.168.1.50", prefixlen: 24 },
      ],
    },
  ]);
  const res = parseAndValidateAddrInfo(input);
  assert.equal(res.ok, false);
  assert.equal(res.lo_addr, "");
  assert.equal(res.error_code, "E_NONLOOPBACK_IPV4_ON_LO");
});

test("8. nonloopback IPv6 on lo", () => {
  const input = JSON.stringify([
    {
      ifname: "lo",
      addr_info: [
        { family: "inet", local: "127.0.0.1", prefixlen: 8 },
        { family: "inet6", local: "fe80::1", prefixlen: 64 },
      ],
    },
  ]);
  const res = parseAndValidateAddrInfo(input);
  assert.equal(res.ok, false);
  assert.equal(res.lo_addr, "");
  assert.equal(res.error_code, "E_NONLOOPBACK_IPV6_ON_LO");
});

test("9. malformed JSON", () => {
  const res = parseAndValidateAddrInfo('[{"ifname": "lo", "addr_info": [');
  assert.equal(res.ok, false);
  assert.equal(res.lo_addr, "");
  assert.equal(res.error_code, "E_MALFORMED_JSON");
});

test("10. wrong schema or scalar addr_info", () => {
  const scalarRes = parseAndValidateAddrInfo(
    JSON.stringify([{ ifname: "lo", addr_info: "127.0.0.1/8" }]),
  );
  assert.equal(scalarRes.ok, false);
  assert.equal(scalarRes.error_code, "E_SCHEMA_ADDR_INFO");

  const nonArrayRes = validateAddrInfo({ ifname: "lo", addr_info: [] });
  assert.equal(nonArrayRes.ok, false);
  assert.equal(nonArrayRes.error_code, "E_SCHEMA_NOT_ARRAY");
});

test("11. absent 127.0.0.1", () => {
  const input = JSON.stringify([
    {
      ifname: "lo",
      addr_info: [{ family: "inet6", local: "::1", prefixlen: 128 }],
    },
  ]);
  const res = parseAndValidateAddrInfo(input);
  assert.equal(res.ok, false);
  assert.equal(res.lo_addr, "");
  assert.equal(res.error_code, "E_ABSENT_LOOPBACK_IPV4");
});

test("12. nonloopback address on second interface", () => {
  const input = JSON.stringify([
    {
      ifname: "lo",
      addr_info: [{ family: "inet", local: "127.0.0.1", prefixlen: 8 }],
    },
    {
      ifname: "eth0",
      addr_info: [{ family: "inet", local: "10.0.2.15", prefixlen: 24 }],
    },
  ]);
  const res = parseAndValidateAddrInfo(input);
  assert.equal(res.ok, false);
  assert.equal(res.lo_addr, "");
  assert.equal(res.error_code, "E_NONLOOPBACK_INTERFACE_ADDR");
});
