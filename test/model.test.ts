import { describe, expect, it } from "vitest";
import networkYang from "../src/samples/acme-network.yang?raw";
import typesYang from "../src/samples/acme-types.yang?raw";
import networkJson from "../src/samples/network.json?raw";
import { buildTree, attachIssues } from "../src/tree";
import { formatType, loadSchema, validateInstance } from "../src/yang";

const sample = () =>
  loadSchema([
    { file: "acme-network.yang", text: networkYang },
    { file: "acme-types.yang", text: typesYang },
  ]);
const data = JSON.parse(networkJson);

describe("sample model", () => {
  it("resolves imports through the virtual filesystem", () => {
    const schema = sample();
    expect(schema.roots.map((m) => m.name)).toEqual(["acme-network"]);
    expect([...schema.modules.keys()].sort()).toContain("acme-types");
  });

  it("colors leaves by their resolved built-in type", () => {
    const tree = buildTree(data, sample());
    const at = (p: string) => tree.byId.get(p)!;
    expect(at("/acme-network:network/name").category).toBe("string");
    expect(at("/acme-network:network/settings/utilization-alarm").type?.base).toBe("uint8");
    expect(at("/acme-network:network/settings/utilization-alarm").type?.chain).toEqual(["at:percent"]);
    expect(at("/acme-network:network/settings/latency-budget-ms").category).toBe("decimal");
    expect(at("/acme-network:network/settings/features").category).toBe("enumeration");
    expect(at("/acme-network:network/settings/debug").label).toBe("debug: empty");
    expect(at("/acme-network:network/service/0/protocol").category).toBe("identityref");
    expect(at("/acme-network:network/service/0/host").category).toBe("union");
    expect(formatType(at("/acme-network:network/service/0/host").type!)).toBe("at:host → union { ipv4-address → string | string }");
    expect(at("/acme-network:network/link/0/a/device").category).toBe("reference");
    expect(at("/acme-network:network/device").kind).toBe("list");
    expect(at("/acme-network:network/device/1").label).toBe("name=leaf1");
    expect(at("/acme-network:network/device/1/interface/1/vlans").kind).toBe("leaf-list");
  });

  it("resolves leafref targets, including predicates", () => {
    const tree = buildTree(data, sample());
    const targets = (p: string) => tree.refs.filter((r) => r.from.id === p).map((r) => r.to.id);
    expect(targets("/acme-network:network/link/0/b/device")).toEqual(["/acme-network:network/device/1/name"]);
    // eth1 exists on three devices; the predicate picks leaf2's
    expect(targets("/acme-network:network/link/1/b/interface")).toEqual([
      "/acme-network:network/device/2/interface/0/name",
    ]);
  });

  it("validates with xYang and attaches issues to nodes", () => {
    const schema = sample();
    const issues = validateInstance(schema, data, false);
    expect(issues.map((i) => i.path)).toEqual(["/acme-network:network/link/1/utilization"]);
    const tree = buildTree(data, schema);
    attachIssues(tree, issues);
    expect(tree.byId.get("/acme-network:network/link/1/utilization")!.issues).toHaveLength(1);
  });

  it("marks members that are not in the schema", () => {
    const tree = buildTree({ "acme-network:network": { name: "x", bogus: { a: 1 } } }, sample());
    expect(tree.byId.get("/acme-network:network/bogus")!.kind).toBe("unknown");
  });
});

describe("structures and anydata", () => {
  const ext = `module ietf-yang-structure-ext { namespace "urn:ietf:params:xml:ns:yang:ietf-yang-structure-ext"; prefix sx;
    extension structure { argument name; } }`;
  const host = `module host { namespace "urn:host"; prefix h; import ietf-yang-structure-ext { prefix sx; }
    sx:structure envelope { leaf seq { type uint32; } anydata contents; } }`;
  const payload = `module payload { namespace "urn:payload"; prefix p;
    container event { leaf severity { type enumeration { enum minor; enum major; } } } }`;

  it("types RFC 8791 structures and module-qualified anydata content", () => {
    const schema = loadSchema([
      { file: "host.yang", text: host },
      { file: "ietf-yang-structure-ext.yang", text: ext },
      { file: "payload.yang", text: payload },
    ]);
    const tree = buildTree(
      { "host:envelope": { seq: 7, contents: { "payload:event": { severity: "major" } } } },
      schema,
    );
    expect(tree.byId.get("/host:envelope/seq")!.category).toBe("integer");
    expect(tree.byId.get("/host:envelope/contents")!.kind).toBe("anydata");
    expect(tree.byId.get("/host:envelope/contents/payload:event/severity")!.category).toBe("enumeration");
  });

  it("skips a module that fails to parse and keeps the rest", () => {
    const schema = loadSchema([
      { file: "payload.yang", text: payload },
      { file: "broken.yang", text: "module broken { namespace urn:b; prefix b; leaf x { type nosuchtype; " },
    ]);
    expect(schema.roots.map((m) => m.name)).toEqual(["payload"]);
    expect(schema.warnings).toHaveLength(1);
  });
});
