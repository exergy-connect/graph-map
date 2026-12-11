# graph-map

A web app that draws a JSON instance document as a graph and colors each node by
the data type its YANG model defines. YANG parsing, type information and
validation come from [xYang](https://github.com/exergy-connect/xYang)
(`@exergy-connect/xyang`). The app runs entirely in the browser.

## Run

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # static site in dist/ (relative paths; host anywhere)
npm test
```

The app opens with a sample: two modules (`acme-network`, which imports
`acme-types`) and a data-center fabric instance that contains one deliberate
range error.

A second sample, **novamac (JAX app)**, describes a JAX application in YANG: three modules (`jax-types`,
`jax-app`, and `novamac`, which augments `jax-app`) and an instance for the novamac supernova sampler and its
jax-js port. Pick it next to **Load sample**; see [examples/novamac](examples/novamac).

## Use

- **YANG modules**: add `.yang` files, or drop them anywhere on the page. Include
  every module the data needs, imported ones too (`name.yang` and
  `name@revision.yang` both resolve). If a module fails to parse, it is skipped
  and listed under Validation; the other modules still load.
- **JSON instance**: open a `.json` file or edit the text. The default encoding
  is RFC 7951. xYang's native JSON (keyed lists, bare names) is also available.
- **Graph**: Tree, Radial or Force layout. Click a node to see its YANG definition.
  Double-click a node to fold or unfold it. Large documents start partly folded.
- **Legend**: click a type to highlight its nodes. **Table** lists every node
  with its path, type, value and validation result.
- **Find**: searches names and values. Press Enter for the next match and
  Shift+Enter for the previous one.

## How nodes are colored

Each leaf's type is resolved through its typedef chain (across imports) to a
YANG built-in type. The built-in type picks the color:

| Color slot | Built-in types |
|---|---|
| string | `string` |
| integer | `int8` … `uint64` |
| decimal64 | `decimal64` |
| boolean | `boolean` |
| enum / bits | `enumeration`, `bits` |
| identityref | `identityref` |
| leafref | `leafref`, `instance-identifier` |
| union | `union` |
| empty / binary | `empty`, `binary`, `anydata` |

Structural nodes are drawn in a neutral color and differ by shape: container,
list, list entry and leaf-list. A node that is not in the schema is hollow with a
dashed outline. A validation error adds a red ring and a ⚠ before the label.
Dashed arrows go from each leafref to the leaf it points to. Path predicates such
as `[name = current()/../device]` are evaluated when resolving these targets.

RFC 8791 `sx:structure` roots are drawn like containers. Module-qualified content
inside `anydata` is typed whenever its module is loaded.

## How it uses xYang

- `src/yang.ts` parses all modules with one `YangParser`, so `uses` and
  `augment` land on a single schema tree. It also resolves typedefs and runs
  `YangValidator.validateDetailed` once for each module that owns top-level data.
- xYang resolves `import` through `node:fs`. `vite.config.ts` maps `node:fs`,
  `node:path` and `node:url` to small in-memory shims (`src/shims/`), so
  multi-module models parse in the browser.
- `src/shims/buffer.ts` adds the `Buffer.from(…, "base64")` call that xYang's
  `binary` check needs. Browsers lack it, and without the shim every `binary`
  value fails validation. xYang's own browser bundle has the same issue.
