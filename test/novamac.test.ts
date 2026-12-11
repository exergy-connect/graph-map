import { describe, expect, it } from "vitest";
import jaxTypes from "../examples/novamac/jax-types.yang?raw";
import jaxApp from "../examples/novamac/jax-app.yang?raw";
import novamacYang from "../examples/novamac/novamac.yang?raw";
import novamacJson from "../examples/novamac/novamac.json?raw";
import { buildTree, attachIssues } from "../src/tree";
import { loadSchema, validateInstance } from "../src/yang";

const schema = () =>
  loadSchema([
    { file: "jax-types.yang", text: jaxTypes },
    { file: "jax-app.yang", text: jaxApp },
    { file: "novamac.yang", text: novamacYang },
  ]);
const data = JSON.parse(novamacJson);
const A = "/jax-app:application";

describe("novamac example", () => {
  it("parses all three modules", () => {
    const s = schema();
    expect(s.warnings).toEqual([]);
    expect(s.roots.map((m) => m.name)).toEqual(["novamac"]);
    expect([...s.modules.keys()]).toEqual(expect.arrayContaining(["jax-app", "jax-types"]));
  });

  it("types leaves, including augmented ones", () => {
    const tree = buildTree(data, schema());
    const at = (p: string) => tree.byId.get(A + p)!;
    expect(at("/implementation/1/framework").category).toBe("identityref");
    expect(at("/device/3/platform").category).toBe("identityref");
    expect(at("/function/0/input/0/shape").kind).toBe("leaf-list");
    expect(at("/function/0/input/0/dtype").category).toBe("enumeration");
    expect(at("/run/2/chain/0/final-log-density").category).toBe("decimal");
    expect(at("/run/2/kernels/launches").category).toBe("integer");
    expect(at("/novamac:sampler/num-chains").category).toBe("integer");
    expect(at("/novamac:sampler/profile").category).toBe("enumeration");
    expect(at("/model/0/novamac:ncsnpp/attention").category).toBe("boolean");
    expect(at("/run/2/novamac:accurate-math").category).toBe("boolean");
  });

  it("resolves leafrefs, including the predicate into the reference run", () => {
    const tree = buildTree(data, schema());
    const targets = (p: string) => tree.refs.filter((r) => r.from.id === A + p).map((r) => r.to.id);
    expect(targets("/device/3/accelerator")).toEqual([A + "/accelerator/0/name"]);
    expect(targets("/implementation/1/ported-from")).toEqual([A + "/implementation/0/name"]);
    expect(targets("/run/2/chain/1/versus-reference/chain")).toEqual([A + "/run/0/chain/1/index"]);
  });

  it("validates cleanly with xYang", () => {
    const s = schema();
    const issues = validateInstance(s, data, false);
    expect(issues).toEqual([]);
    const tree = buildTree(data, s);
    attachIssues(tree, issues);
    expect([...tree.byId.values()].filter((n) => n.kind === "unknown")).toEqual([]);
  });
});
