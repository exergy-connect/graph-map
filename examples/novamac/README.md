# Example: novamac as a JAX application

[novamac](https://github.com/ConnorStoneAstro/novamac) is a JAX supernova sampler: a diffusion-model prior and
Hamiltonian Monte Carlo for LSST images. Its port to jax-js ([novamac-dcp](https://github.com/exergy-connect/novamac-dcp),
and `examples/novamac` in jax-native) runs the recorded JAX kernels on jax-js devices, including `@jax-native/ptx`.

This example describes it with a YANG model and draws it in graph-map. In the app, pick **novamac (JAX app)** next
to **Load sample**, or add the three `.yang` files and open `novamac.json`.

| File | What it holds |
|---|---|
| [jax-types.yang](jax-types.yang) | Reusable types: identities for frameworks, NN libraries, platforms and transformations (`jit`, `grad`, `scan`…), `dtype`, a `dimension` union (a size or a symbol such as `C`), log densities, relative errors |
| [jax-app.yang](jax-app.yang) | A generic JAX application: implementations, accelerators, devices, models, jitted functions with their input and output arrays, the pipeline stages, and measured runs |
| [novamac.yang](novamac.yang) | novamac's own settings, added by `augment`: the observation, the HMC sampler schedule, the NCSN++ prior config, and run flags (`accurate-math`, `segmented`) |
| [novamac.json](novamac.json) | The instance (RFC 7951) |

What the graph shows:

- **Leafref edges** link devices to their implementation and accelerator, functions to the model they close over,
  stages to the functions they call, and runs to their device. The port (`novamac-dcp`) points back to the
  Python implementation through `ported-from`.
- Each run's chain points to the same chain in its reference run. The path has a predicate,
  `/jax:application/jax:run[jax:id=current()/../../../reference]/jax:chain/jax:index`.
- Array shapes are leaf-lists of a union, so `["C", "dim"]` mixes symbolic and fixed sizes.

The numbers come from jax-native's `examples/novamac/README.md` (Quadro T1000, 128 px recording, 2 chains):
final log densities per chain for the recorded Python run, a deterministic XLA run, `ptx` and `webgpu`, plus
`ptx`'s kernel, launch and memory counts. The sampler settings are the `prod` profile from
`tools/workload_novamac.py`. Function inputs and outputs list only the arrays visible in the port's calls;
values the sources do not state (SDE sigmas, parameter count) are left out.
