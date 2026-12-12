// Low-Mach flow in lattice units. See tools/build_flow_seed.mjs
// for the developed wake used to start the simulation without a long warm-up.
const width = 288;
const height = 128;
const nodes = width * height;
const ticksPerSecond = 360;

const shader = /* wgsl */ `
const W = ${width}u;
const H = ${height}u;
const N = W * H;
const cylinder = vec2f(56, 64);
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
  let solid = distance(vec2f(id.xy), cylinder) <= radius;
  for (var i = 0u; i < 9u; i++) {
    var value = f[i];
    if (solid) {
      value = f[opposite[i]];
    } else if (id.x > 0u && id.x < W - 1u) {
      value += omega * (equilibrium(i, rho, v) - value);
    }
    dst[i * N + node] = value;
  }
  textureStore(field, vec2i(id.xy), vec4f(select(v / speed, vec2f(0), solid), 0.0, 1.0));
}

@group(0) @binding(3) var<uniform> u: array<vec4f, 9>;
@group(0) @binding(4) var velocity: texture_2d<f32>;
@group(0) @binding(5) var linearSampler: sampler;
@group(0) @binding(6) var lines: texture_storage_2d<rgba16float, write>;

// Integrate horizontal flux down each column. Contours of this approximate
// stream function follow the flow. Centre differences give signed vorticity.
@compute @workgroup_size(32)
fn integrate(@builtin(global_invocation_id) id: vec3u) {
  let x = i32(id.x);
  var flux = -cylinder.y;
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
  let compact = u[3].x > 0.5;
  let origin = select(vec2f(0.55, 0.54), vec2f(0.23, 0.235), compact);
  let scale = select(clamp(146. * res.x / res.y, 366., 448.), 234., compact);
  let slope = select(0.30, 0.13, compact);
  let offset = (uv - origin) * res * (scale / res.x);
  let p = cylinder + vec2f(offset.x - slope * offset.y, offset.y + slope * offset.x) * inverseSqrt(1.0 + slope * slope);
  let r = length(offset);
  let sample = textureSampleLevel(velocity, linearSampler, (p + 0.5) / vec2f(f32(W), f32(H)), 0.0);
  let intensity = length(sample.xy);
  let spin = smoothstep(0.001, 0.165, abs(sample.w));
  let band = exp(-0.00094 * (p.y - cylinder.y) * (p.y - cylinder.y));
  let cold = vec3f(0.012, 0.42, 1.0);
  let warm = vec3f(1.0, 0.24, 0.027);
  let ink = mix(cold, warm, smoothstep(-0.02, 0.02, sample.w));
  let travel = p.x - u[5].w * 30.6;
  let flux = mix(p.y - cylinder.y + 0.5, sample.z, smoothstep(0., 18., p.x));
  let light = filament(flux * 0.46, travel * 0.09)
            + 0.4 * filament(flux * 0.77, travel * 0.19);
  let fast = smoothstep(1.01, 1.48, intensity);
  var color = vec3f(0.0025, 0.005, 0.010);
  let streak = vec3f(0.02, 0.35, 0.63) * (band * 0.31 + fast);
  color += (streak + ink * spin * 1.4) * (0.13 + light * 0.98);
  color += ink * spin * spin * 0.44;
  color = mix(color, vec3f(0.0025, 0.005, 0.010), smoothstep(40., 63., abs(p.y - cylinder.y)));
  let surface = r - radius;
  let edge = scale / res.x;
  let rim = exp(-abs(surface) / edge);
  color = mix(vec3f(0.004, 0.008, 0.016), color, smoothstep(-edge, edge, surface));
  color += vec3f(0.45, 0.75, 1.0) * (0.75 * rim + 0.08 * exp(-abs(surface) * 0.7));
  return vec4f(color, 1.0);
}
`;

// Reconstruct populations from the compact velocity and density snapshot.
async function initialState() {
  const response = await fetch(new URL('../images/flow-seed.bin', import.meta.url));
  const data = new Uint8Array(await response.arrayBuffer());
  if (!response.ok || data.length !== nodes * 3) throw new Error('Invalid CFD starting field');
  const result = new Float32Array(nodes * 9);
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
      { binding: 2, resource: view }
    ]
  }));
  const integrateGroup = device.createBindGroup({
    layout: integrate.getBindGroupLayout(0),
    entries: [{ binding: 4, resource: view }, { binding: 6, resource: streamlines.createView() }]
  });
  const group = device.createBindGroup({
    layout: display.getBindGroupLayout(0),
    entries: [
      { binding: 3, resource: { buffer: uniformBuffer } },
      { binding: 4, resource: streamlines.createView() },
      { binding: 5, resource: sampler }
    ]
  });
  let parity = 0;
  let pending = 1;
  return {
    display, group,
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
