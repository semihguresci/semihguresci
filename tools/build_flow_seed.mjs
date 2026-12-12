// Run with node tools/build_flow_seed.mjs. Coordinates increase right and down.
import { writeFileSync } from 'node:fs';

const width = 288, height = 128, cells = width * height;
const cx = 56, cy = 64, radius = 10, speed = 0.085, reynolds = 160;
const omega = 1 / (0.5 + 3 * (2 * radius * speed / reynolds));
const solid = new Uint8Array(cells);
let source = new Float32Array(9 * cells), target = new Float32Array(source.length);

// D2Q9 populations, in opposing pairs after the rest population.
function relax(out, i, rho, u, v, rate, rest, e, w, s, n, se, nw, ne, sw) {
  const keep = 1 - rate, axis = rate * rho / 9, diagonal = axis / 4;
  const base = 1 - 1.5 * (u * u + v * v);
  const x = 3 * u, y = 3 * v, a = x + y, b = x - y;
  out[i]     = keep * rest + 4 * axis * base;
  out[i + 1] = keep * e + axis * (base + x + 0.5 * x * x);
  out[i + 2] = keep * w + axis * (base - x + 0.5 * x * x);
  out[i + 3] = keep * s + axis * (base + y + 0.5 * y * y);
  out[i + 4] = keep * n + axis * (base - y + 0.5 * y * y);
  out[i + 5] = keep * se + diagonal * (base + a + 0.5 * a * a);
  out[i + 6] = keep * nw + diagonal * (base - a + 0.5 * a * a);
  out[i + 7] = keep * ne + diagonal * (base + b + 0.5 * b * b);
  out[i + 8] = keep * sw + diagonal * (base - b + 0.5 * b * b);
}

function equilibrium(out, i, rho, u, v) {
  relax(out, i, rho, u, v, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0);
}

function step() {
  const row = 9 * width;
  for (let y = 0; y < height; y++) {
    const above = y === 0 ? row * (height - 1) : -row;
    const below = y === height - 1 ? -row * (height - 1) : row;
    let i = y * row;
    equilibrium(target, i, 1, speed, 0);
    for (let x = 1; x < width - 1; x++) {
      i += 9;
      const rest = source[i];
      const e = source[i - 9 + 1], w = source[i + 9 + 2];
      const s = source[i + above + 3], n = source[i + below + 4];
      const se = source[i + above - 9 + 5], nw = source[i + below + 9 + 6];
      const ne = source[i + below - 9 + 7], sw = source[i + above + 9 + 8];
      if (solid[y * width + x]) {
        // Full-way bounce-back on the obstacle, without collision.
        target[i] = rest;
        target[i + 1] = w; target[i + 2] = e;
        target[i + 3] = n; target[i + 4] = s;
        target[i + 5] = nw; target[i + 6] = se;
        target[i + 7] = sw; target[i + 8] = ne;
        continue;
      }
      const rho = rest + e + w + s + n + se + nw + ne + sw;
      const u = (e - w + se - nw + ne - sw) / rho;
      const v = (s - n + se - nw - ne + sw) / rho;
      relax(target, i, rho, u, v, omega, rest, e, w, s, n, se, nw, ne, sw);
    }
    // Outlet copies the penultimate column from the previous time step.
    for (let j = 0; j < 9; j++) target[i + 9 + j] = source[i + j];
  }
  [source, target] = [target, source];
}

function sample(cell) {
  const [rest, e, w, s, n, se, nw, ne, sw] = source.subarray(9 * cell, 9 * cell + 9);
  const rho = rest + e + w + s + n + se + nw + ne + sw;
  const u = (e - w + se - nw + ne - sw) / rho;
  const v = (s - n + se - nw - ne + sw) / rho;
  if (!(rho > 0.9 && rho < 1.1 && Math.hypot(u, v) < 0.2)) throw new Error(`Unstable cell ${cell}`);
  return [u, v, rho];
}

// Detect shedding at five diameters downstream. Ignore small velocity fluctuations.
function checkWake(steps) {
  const probe = cy * width + cx + 10 * radius;
  let sign = 0, reversals = 0;
  for (let t = 1; t <= steps; t++) {
    step();
    if (t % 20) continue;
    const [, v] = sample(probe);
    if (Math.abs(v) > 0.01 && Math.sign(v) !== sign) {
      if (sign) reversals++;
      sign = Math.sign(v);
    }
  }
  if (reversals < steps / 1200) throw new Error(`Weak wake: ${reversals} reversals`);
  console.log(`${reversals} wake reversals in ${steps} steps.`);
}

for (let cell = 0; cell < cells; cell++) {
  const dx = cell % width - cx, dy = Math.floor(cell / width) - cy;
  solid[cell] = dx * dx + dy * dy <= radius * radius;
  // One small transverse pulse behind the cylinder breaks the initial symmetry.
  const pulse = 0.003 * Math.exp(-((dx - 20) ** 2 + dy ** 2) / 128);
  equilibrium(source, 9 * cell, 1, solid[cell] ? 0 : speed, solid[cell] ? 0 : pulse);
}

for (let t = 0; t < 10000; t++) step();
checkWake(6000);

const packed = new Uint8ClampedArray(3 * cells).fill(128);
for (let cell = 0; cell < cells; cell++) {
  if (solid[cell]) continue;
  const [u, v, rho] = sample(cell);
  packed[3 * cell] = Math.round(128 + u * 700);
  packed[3 * cell + 1] = Math.round(128 + v * 700);
  packed[3 * cell + 2] = Math.round(128 + (rho - 1) * 1500);
}

// Verify that reconstructing equilibrium from the quantized seed preserves the wake.
for (let cell = 0; cell < cells; cell++) {
  const i = 3 * cell;
  equilibrium(source, 9 * cell, 1 + (packed[i + 2] - 128) / 1500,
    (packed[i] - 128) / 700, (packed[i + 1] - 128) / 700);
}
checkWake(2400);
for (let cell = 0; cell < cells; cell++) if (!solid[cell]) sample(cell);

writeFileSync(new URL('../assets/images/flow-seed.bin', import.meta.url), packed);
console.log(`Wrote ${packed.length} bytes to flow-seed.bin.`);
