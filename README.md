# Vortex Torus

Digital roots, the 1-2-4-8-7-5 doubling circuit, the 3-6-9 set and a flat-to-torus morph, in one HTML file.
Inspired by https://www.infinitelysimple.org/vortex-mathematics-volume-2.

    ./build.sh                       # dist/index.html
    blood test                       # core unit tests
    node tests/verify.mjs            # browser pass (set PLAYWRIGHT if not installed here)

- `core/` (Blood): arithmetic, orbit decomposition, torus morph, meshes, coils, pulses.
- `web/`: Blood exports, plus `host.js` for WebGL2, labels, Web Audio and input.

The digit skin is this app's own lattice in the style of Rodin and Powell's maps: doubling and halving strips
with 3-6-9 strips between them. It is not a copy of Powell's published Abha torus tile map.
