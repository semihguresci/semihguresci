// Low-Mach flow in lattice units. See tools/build_flow_seed.mjs
// for the developed wake used to start the simulation without a long warm-up.
const width = 288;
const height = 128;
const nodes = width * height;
const ticksPerSecond = 360;
const home = [56, 64];

const shader = /* wgsl */ `
const W = ${width}u;
const H = ${height}u;
const N = W * H;
const home = vec2f(${home.join(', ')});
const radius = 10.0;
const speed = 0.085;
const reynolds = 160.0;
const omega = 1.0 / (0.5 + 3.0 * speed * 2.0 * radius / reynolds);
const directions = array<vec2i, 9>(
  vec2i(0, 0), vec2i(1, 0), vec2i(0, 1), vec2i(-1, 0), vec2i(0, -1),
  vec2i(1, 1), vec2i(-1, 1), vec2i(-1, -1), vec2i(1, -1)
);
const weights = array<f32, 9>(4./9., 1./9., 1./9., 1./9., 1./9., 1./36., 1./36., 1./36., 1./36.);
const opposite = array<u32, 9>(0, 3, 4, 1, 2, 7, 8, 5, 6);

@group(0) @binding(0) var<storage, read> src: array<f32>;
@group(0) @binding(1) var<storage, read_write> dst: array<f32>;
@group(0) @binding(2) var field: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var<uniform> u: array<vec4f, 9>;

// Use the very same projection for the pixel and the pointer, including
// the tilted flow axis and the alternate framing on narrow screens.
fn viewScale() -> f32 {
  return select(clamp(146. * u[0].x / u[0].y, 366., 448.), 234., u[3].x > 0.5);
}

fn viewSlope() -> f32 {
  return select(0.30, 0.13, u[3].x > 0.5);
}

fn latticeVector(uv: vec2f) -> vec2f {
  let slope = viewSlope();
  let d = uv * u[0].xy * (viewScale() / u[0].x);
  return vec2f(d.x - slope * d.y, d.y + slope * d.x) * inverseSqrt(1.0 + slope * slope);
}

fn latticePoint(uv: vec2f) -> vec2f {
  let origin = select(vec2f(0.55, 0.54), vec2f(0.23, 0.235), u[3].x > 0.5);
  return home + latticeVector(uv - origin);
}

// Keep the centre with the nine population planes. Each tick reads a
// consistent position, even when a frame contains several dispatches.
fn cylinder() -> vec2f {
  return vec2f(src[9u * N], src[9u * N + 1u]);
}

fn pointerPoint() -> vec2f {
  if (u[8].x < 0.) { return home; }
  let margin = (radius + 3.) / viewScale();
  let left = select(0.5, margin, u[3].x > 0.5);
  let p = latticePoint(vec2f(clamp(u[8].x, left, 1. - margin), u[8].y));
  // Keep the rim clear of the periodic seam. Compensate for the tilt
  // so the cylinder still follows horizontal motion along the edges.
  let y = clamp(p.y, 26., f32(H) - 26.);
  return vec2f(clamp(p.x + (p.y - y) * viewSlope(), 28., f32(W) - 32.), y);
}

fn moveCylinder(center: vec2f, goal: vec2f) -> vec2f {
  // Ease toward the pointer, advancing less than one cell per tick.
  let delta = goal - center;
  let d = length(delta);
  if (d < 0.01) { return goal; }
  return center + delta * min(0.06, 0.85 / d);
}

fn interactionMask(point: vec2f) -> f32 {
  // Keep the forcing clear of the inlet, outlet and periodic seam.
  return smoothstep(2., 19., point.x) * (1. - smoothstep(241., 266., point.x))
       * (1. - smoothstep(42., 58., abs(point.y - home.y)));
}

fn brushRadius() -> f32 {
  // A held pointer must reach the fluid beyond the solid surface.
  return mix(10., 22., u[3].z);
}

fn stir(point: vec2f, v: vec2f, center: vec2f) -> vec2f {
  let strength = u[3].y;
  if (strength == 0.) { return vec2f(0); }
  let spin = u[3].z;
  let delta = point - center;
  let brush = brushRadius();
  let falloff = 1. - dot(delta, delta) / (brush * brush);
  if (falloff <= 0.) { return vec2f(0); }

  let drag = latticeVector(u[8].zw) * (0.32 / ${ticksPerSecond}.0);
  let tangent = vec2f(-delta.y, delta.x) * inverseSqrt(12. + dot(delta, delta));
  let desired = drag + 0.085 * spin * tangent;
  let targetVelocity = desired * (0.075 / max(0.075, length(desired)));
  let rate = mix(0.0035, 0.014, max(spin, smoothstep(0., 0.075, length(drag))));
  let change = (targetVelocity - v) * rate;
  let bounded = change * (0.0016 / max(0.0016, length(change)));
  return bounded * (strength * interactionMask(point) * falloff * falloff);
}

fn equilibrium(i: u32, rho: f32, v: vec2f) -> f32 {
  let uv = dot(vec2f(directions[i]), v);
  return weights[i] * rho * (1.0 + 3.0 * uv + 4.5 * uv * uv - 1.5 * dot(v, v));
}

// D2Q9 lattice Boltzmann. Pull the nine populations from neighbouring
// cells, then relax towards local equilibrium. Each dispatch advances one tick.
@compute @workgroup_size(8, 8)
fn advance(@builtin(global_invocation_id) id: vec3u) {
  let node = id.y * W + id.x;
  var f: array<f32, 9>;
  var rho = 0.0;
  var momentum = vec2f(0);
  for (var i = 0u; i < 9u; i++) {
    let neighbor = vec2i(id.xy) - directions[i];
    let y = u32(neighbor.y + i32(H)) % H;
    // Constant inlet, periodic across the stream, zero gradient at the outlet.
    if (id.x == 0u) {
      f[i] = equilibrium(i, 1.0, vec2f(speed, 0));
    } else if (id.x == W - 1u) {
      f[i] = src[i * N + node - 1u];
    } else {
      f[i] = src[i * N + y * W + u32(neighbor.x)];
    }
    rho += f[i];
    momentum += f[i] * vec2f(directions[i]);
  }
  let v = momentum / rho;
  let goal = pointerPoint();
  let previous = cylinder();
  let center = moveCylinder(previous, goal);
  if (node == 0u) {
    dst[9u * N] = center.x;
    dst[9u * N + 1u] = center.y;
  }
  let offset = vec2f(id.xy) - center;
  let solid = dot(offset, offset) <= radius * radius;
  // Relax newly disturbed cells more gently during fast sweeps.
  let motion = smoothstep(0., 0.2, distance(center, previous));
  let rate = mix(omega, 1., motion * (1. - smoothstep(radius + 1., radius + 5., length(offset))));
  let dv = stir(vec2f(id.xy), v, goal);
  for (var i = 0u; i < 9u; i++) {
    var value = f[i];
    if (solid) {
      // Only reflect links leading back into the fluid. Keep the interior
      // at rest so movement uncovers calm fluid instead of trapped waves.
      let next = offset + vec2f(directions[i]);
      let reflected = mix(f[opposite[i]], weights[i], motion * 0.6);
      value = select(weights[i], reflected, dot(next, next) > radius * radius);
    } else if (id.x > 0u && id.x < W - 1u) {
      let eq = equilibrium(i, rho, v);
      value += rate * (eq - value);
      // The exact difference of equilibria adds momentum without adding mass.
      if (any(dv != vec2f(0))) {
        value += equilibrium(i, rho, v + dv) - eq;
      }
    }
    dst[i * N + node] = value;
  }
  textureStore(field, vec2i(id.xy), vec4f(select((v + dv) / speed, vec2f(0), solid), 0.0, 1.0));
}

@group(0) @binding(4) var velocity: texture_2d<f32>;
@group(0) @binding(5) var linearSampler: sampler;
@group(0) @binding(6) var lines: texture_storage_2d<rgba16float, write>;

// Integrate horizontal flux down each column. Contours of this approximate
// stream function follow the flow. Centre differences give signed vorticity.
@compute @workgroup_size(32)
fn integrate(@builtin(global_invocation_id) id: vec3u) {
  let x = i32(id.x);
  var flux = -home.y;
  var prev = textureLoad(velocity, vec2i(x, 0), 0).xy;
  for (var y = 0; y < i32(H); y++) {
    let v = textureLoad(velocity, vec2i(x, y), 0).xy;
    let down = textureLoad(velocity, vec2i(x, min(y + 1, i32(H)-1)), 0).xy;
    let left = textureLoad(velocity, vec2i(max(x - 1, 0), y), 0).y;
    let right = textureLoad(velocity, vec2i(min(x + 1, i32(W)-1), y), 0).y;
    let spin = 0.5 * (right - left - down.x + prev.x);
    textureStore(lines, vec2i(x, y), vec4f(v, flux + 0.5 * v.x, spin));
    flux += v.x;
    prev = v;
  }
}

@vertex
fn fullscreen(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  let corners = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
  return vec4f(corners[index], 0, 1);
}

fn filament(phase: f32, distance: f32) -> f32 {
  let width = clamp(fwidth(phase) * 0.5, 0.025, 0.45);
  let line = abs(fract(phase) - 0.5);
  let pulse = 0.5 + 0.5 * cos(distance + floor(phase) * 32.68);
  return (1.0 - smoothstep(0.0, width * 1.5, line)) * (0.25 + pulse * pulse);
}

@fragment
fn wake(@builtin(position) frag: vec4f) -> @location(0) vec4f {
  let res = u[0].xy;
  let uv = frag.xy / res;
  let p = latticePoint(uv);
  let r = distance(p, cylinder());
  let sample = textureSampleLevel(velocity, linearSampler, (p + 0.5) / vec2f(f32(W), f32(H)), 0.0);
  let intensity = length(sample.xy);
  let spin = smoothstep(0.001, 0.165, abs(sample.w));
  let band = exp(-0.00094 * (p.y - home.y) * (p.y - home.y));
  let cold = vec3f(0.012, 0.42, 1.0);
  let warm = vec3f(1.0, 0.24, 0.027);
  let ink = mix(cold, warm, smoothstep(-0.02, 0.02, sample.w));
  let travel = p.x - u[5].w * 30.6;
  let flux = mix(p.y - home.y + 0.5, sample.z, smoothstep(0., 18., p.x));
  let light = filament(flux * 0.46, travel * 0.09)
            + 0.4 * filament(flux * 0.77, travel * 0.19);
  let fast = smoothstep(1.01, 1.48, intensity);
  var color = vec3f(0.0025, 0.005, 0.010);
  let streak = vec3f(0.02, 0.35, 0.63) * (band * 0.31 + fast);
  color += (streak + ink * spin * 1.4) * (0.13 + light * 0.98);
  color += ink * spin * spin * 0.44;
  color = mix(color, vec3f(0.0025, 0.005, 0.010), smoothstep(40., 63., abs(p.y - home.y)));
  let surface = r - radius;
  let edge = viewScale() / res.x;
  let rim = exp(-abs(surface) / edge);
  color = mix(vec3f(0.004, 0.008, 0.016), color, smoothstep(-edge, edge, surface));
  color += vec3f(0.45, 0.75, 1.0) * (0.75 * rim + 0.08 * exp(-abs(surface) * 0.7));
  // Trace the active footprint while the fluid gathers momentum.
  if (u[3].y > 0. && surface > 0.) {
    let center = pointerPoint();
    let delta = p - center;
    let d = length(delta);
    let phase = u[5].w * 4.0;
    let arc = dot(delta / max(d, 0.01), vec2f(cos(phase), sin(phase)));
    let ring = 1. - smoothstep(0., 1.25 * edge, abs(d - brushRadius() * 0.77));
    let glow = (1. - smoothstep(0., brushRadius(), d)) * (0.035 + light * 0.18);
    let accent = mix(vec3f(0.31, 0.72, 1.), vec3f(1., 0.70, 0.32), u[3].z);
    let trail = mix(0.15, 0.08 + 0.85 * pow(max(0., arc), 3.), u[3].z);
    color += accent * u[3].y * interactionMask(center) * (glow + ring * trail);
  }
  return vec4f(color, 1.0);
}
`;

// Reconstruct populations from the compact velocity and density snapshot.
async function initialState() {
  const response = await fetch(new URL('../images/flow-seed.bin', import.meta.url));
  const data = new Uint8Array(await response.arrayBuffer());
  if (!response.ok || data.length !== nodes * 3) throw new Error('Invalid CFD starting field');
  const result = new Float32Array(nodes * 9 + 2);
  result.set(home, nodes * 9);
  for (let i = 0; i < nodes; i++) {
    const x = (data[i * 3] - 128) / 700;
    const y = (data[i * 3 + 1] - 128) / 700;
    const rho = 1 + (data[i * 3 + 2] - 128) / 1500;
    const rest = 1 - 1.5 * (x * x + y * y);
    const projections = [0, x, y, -x, -y, x + y, y - x, -x - y, x - y];
    for (let d = 0; d < 9; d++) {
      const speed = projections[d];
      const weight = d === 0 ? 4 / 9 : d < 5 ? 1 / 9 : 1 / 36;
      result[d * nodes + i] = weight * rho * (rest + 3 * speed + 4.5 * speed * speed);
    }
  }
  return result;
}

export async function createFlow(device, uniformBuffer, sampler) {
  const module = device.createShaderModule({ label: 'CFD cylinder wake', code: shader });
  const [seed, step, integrate, display] = await Promise.all([
    initialState(),
    device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'advance' } }),
    device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'integrate' } }),
    device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: { module, entryPoint: 'fullscreen' },
      fragment: { module, entryPoint: 'wake', targets: [{ format: 'rgba16float' }] }
    })
  ]);
  const buffers = [0, 1].map(() => device.createBuffer({
    size: seed.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
  }));
  device.queue.writeBuffer(buffers[0], 0, seed);
  const makeField = () => device.createTexture({
    size: [width, height], format: 'rgba16float',
    usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING
  });
  const field = makeField();
  const streamlines = makeField();
  const view = field.createView();
  const groups = buffers.map((buffer, i) => device.createBindGroup({
    layout: step.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer } },
      { binding: 1, resource: { buffer: buffers[1 - i] } },
      { binding: 2, resource: view },
      { binding: 3, resource: { buffer: uniformBuffer } }
    ]
  }));
  const integrateGroup = device.createBindGroup({
    layout: integrate.getBindGroupLayout(0),
    entries: [{ binding: 4, resource: view }, { binding: 6, resource: streamlines.createView() }]
  });
  const displayGroups = buffers.map(buffer => device.createBindGroup({
    layout: display.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer } },
      { binding: 3, resource: { buffer: uniformBuffer } },
      { binding: 4, resource: streamlines.createView() },
      { binding: 5, resource: sampler }
    ]
  }));
  let parity = 0;
  let pending = 1;
  return {
    display,
    get group() { return displayGroups[parity]; },
    simulate(encoder, dt, timestampWrites) {
      // Bound catch-up work on slow devices and when returning from another tab.
      pending += Math.min(12, dt * ticksPerSecond);
      const pass = encoder.beginComputePass({ timestampWrites });
      pass.setPipeline(step);
      while (pending >= 1) {
        pass.setBindGroup(0, groups[parity]);
        pass.dispatchWorkgroups(width / 8, height / 8);
        parity ^= 1;
        pending--;
      }
      pass.setPipeline(integrate);
      pass.setBindGroup(0, integrateGroup);
      pass.dispatchWorkgroups(width / 32);
      pass.end();
    },
    dispose() {
      field.destroy();
      streamlines.destroy();
      buffers.forEach(buffer => buffer.destroy());
    }
  };
}
