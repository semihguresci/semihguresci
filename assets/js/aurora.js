// Procedural auroral emission integrated through altitude, in linear light.
export const auroraShader = /* wgsl */ `
@group(0) @binding(0) var<uniform> u: array<vec4f, 9>;

fn hash(p: vec2f) -> f32 {
  var q = fract(p.xyx * vec3f(0.1031, 0.1030, 0.0973));
  q += vec3f(dot(q, q.yzx + vec3f(33.33)));
  return fract((q.x + q.y) * q.z);
}

fn noise(p: vec2f) -> f32 {
  let cell = floor(p);
  let f = fract(p);
  let w = f * f * (vec2f(3.0) - 2.0 * f);
  return mix(
    mix(hash(cell), hash(cell + vec2f(1, 0)), w.x),
    mix(hash(cell + vec2f(0, 1)), hash(cell + vec2f(1, 1)), w.x), w.y);
}

fn gaussian(x: f32) -> f32 {
  return exp(-x * x);
}

// Points have stable identities as the field moves. Their cores stay inside their cells.
fn skyPoints(p: vec2f, time: f32, spacing: f32, drifting: bool) -> vec3f {
  let travel = select(vec2f(0), vec2f(0.0012, 0.0017) * time, drifting);
  let grid = (p - travel) / spacing;
  let cell = floor(grid);
  let seed = hash(cell + 13.7);
  if (seed < select(0.54, 0.94, drifting)) { return vec3f(0); }
  var center = vec2f(hash(cell + 7.3), hash(cell + 54.1)) * 0.68 + 0.16;
  if (drifting) {
    center += 0.055 * vec2f(sin(time * 0.12 + 44.0 * seed), cos(time * 0.09 + 81.0 * seed));
  }
  let delta = (fract(grid) - center) * spacing;
  let size = mix(0.00045, select(0.0013, 0.0023, drifting), hash(cell - 23.1));
  let pixel = 0.52 / u[0].y;
  let radius2 = size * size + pixel * pixel;
  let d2 = dot(delta, delta);
  let core = (size * size / radius2) * exp(-d2 / radius2);
  let halo = select(0.0, 0.045 * exp(-d2 / (16.0 * radius2)), drifting);
  let glimmer = select(0.93 + 0.07 * sin(time * 0.23 + seed * 32.0),
    0.62 + 0.38 * sin(time * 0.15 + seed * 41.0), drifting);
  let starTint = mix(vec3f(0.53, 0.67, 0.92), vec3f(0.88, 0.91, 1.0), hash(cell + 31.8));
  let tint = select(starTint, vec3f(0.45, 0.88, 0.72), drifting);
  let luminosity = pow(hash(cell + 8.7), 2.4);
  let brightness = select(mix(0.055, 0.52, luminosity), mix(0.16, 0.55, luminosity), drifting);
  return tint * (core + halo) * glimmer * brightness;
}

@vertex
fn fullscreen(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  let corners = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
  return vec4f(corners[index], 0, 1);
}

@fragment
fn nightSky(@builtin(position) frag: vec4f) -> @location(0) vec4f {
  let p = (frag.xy / u[0].xy - 0.5) * vec2f(u[0].x / u[0].y, -1);
  let time = u[5].w;
  let aspect = u[0].x / u[0].y;
  let elevation = smoothstep(-0.46, 0.40, p.y);
  var color = mix(vec3f(0.0085, 0.0180, 0.0400), vec3f(0.0038, 0.0080, 0.0220), elevation);
  let glowHeight = -0.10 + 0.035 * sin(p.x * 2.1 + time * 0.035);
  let airglow = gaussian((p.y - glowHeight) / 0.24)
    * gaussian((p.x - 0.16 * aspect) / (0.44 + 0.34 * aspect));
  color += airglow * vec3f(0.0023, 0.0088, 0.0082);
  color += gaussian((p.y + 0.42) / 0.13) * vec3f(0.0038, 0.0085, 0.0155);
  color += skyPoints(p, time, 0.060, false);
  color += skyPoints(p, time, 0.10, true);
  color += auroralRadiance(p, time);
  // Irregular slopes make a distant low ridge, softened by blue atmospheric haze.
  let broadSlope = noise(vec2f(p.x * 3.7 + 4.1, 6.3));
  let brokenCrests = 1.0 - abs(2.0 * noise(vec2f(p.x * 9.4 + 1.2, 17.8)) - 1.0);
  let foothills = noise(vec2f(p.x * 23.0 + 9.1, 3.7));
  let ridge = 0.965 - 0.020 * broadSlope - 0.009 * brokenCrests - 0.0035 * foothills;
  let ridgeEdge = 0.0008 + 0.85 / u[0].y;
  let depth = max(0.0, frag.y / u[0].y - ridge);
  let land = smoothstep(ridge - ridgeEdge, ridge + ridgeEdge, frag.y / u[0].y);
  let terrain = mix(vec3f(0.0038, 0.0073, 0.0150), vec3f(0.0084, 0.0170, 0.0310), exp(-depth * 43.0));
  color = mix(color, terrain, land);
  return vec4f(color, 1);
}

// The auroral oval is described in a horizontal plane. Twist it locally to form
// a fold. Moving the fold and the light travelling along it have independent speeds.
fn footprint(q: vec2f, center: vec2f, phase: vec2f) -> vec2f {
  let offset = q - center;
  let turn = (2.75 + 0.28 * phase.y) * exp(-dot(offset, offset) * 0.89);
  let c = cos(turn);
  let s = sin(turn);
  let material = center + vec2f(c * offset.x - s * offset.y, s * offset.x + c * offset.y);
  let along = material.x;
  let ripple = sin(2.7 * along + 0.85 * sin(1.2 * along + phase.x) - 1.4 * phase.y);
  let near = material.y - (center.y - 0.57 * (along - center.x)
    + 0.53 * sin(1.55 * (along - center.x) + phase.x)
    + 0.20 * ripple + 0.072 * sin(6.8 * along + ripple + phase.x));
  let far = q.y - (6.4 + 0.54 * q.x + 1.24 * sin(q.x * 0.84 + 0.9 + phase.y));
  return vec2f(near, far);
}

// Integrate a soft sheet across one ray segment. Evaluating its integral
// keeps thin rays continuous even when the segment straddles the whole sheet.
fn sampleSheet(dist: vec2f, width: f32) -> vec2f {
  let x = dist / width;
  let inv = inverseSqrt(vec2f(1.0) + x * x);
  // The kernel (1 + x²)^(-3/2) has a closed-form mean and centroid.
  // Rationalize the mean on the same side of the sheet to avoid cancellation.
  let product = inv.x * inv.y;
  let sum = inv.x + inv.y;
  var mean: f32;
  if (x.x * x.y < 0.0) {
    mean = (x.y * inv.y - x.x * inv.x) / (x.y - x.x);
  } else {
    mean = sum * product / (1.0 + (1.0 + x.x * x.y) * product);
  }
  return vec2f(mean, inv.y / sum);
}

struct RayProfile {
  base: f32,
  reach: f32,
  width: f32,
  lower: vec3f,
  upper: vec3f,
  edge: vec3f,
  diffuse: vec3f,
}

// Emission varies across magnetic field lines. Sample their angular coordinate
// once per pixel so fine streaks stay continuous through every altitude slice.
fn rayProfile(azimuth: f32, p: vec2f, time: f32, far: bool) -> RayProfile {
  let s = azimuth * select(3.3, 5.6, far) + select(0.0, 8.4, far);
  let shear = (p.y + 0.36) * (0.19 * sin(s * 2.7 + p.y * 4.1 + time * 0.10)
    + 0.11 * (noise(vec2f(s * 2.3 + time * 0.048, p.y * 2.8 - time * 0.07)) - 0.5));
  let flow = s - 0.067 * time + 0.11 * sin(s * 1.6 + time * 0.15) + shear;
  let activity = noise(vec2f(flow * 1.15 + 2.7, 6.3 + time * 0.071));
  let bundles = noise(vec2f(flow * 6.3 + 1.7 * activity, 3.2 + time * 0.12));
  let veins = noise(vec2f(flow * 44.0 + 3.1 * bundles, 15.1 + time * 0.095));
  let fine = noise(vec2f(flow * 126.0 + 6.4 * bundles, 2.0 + time * 0.11));
  let rayStrength = 0.14 + 0.65 * bundles * bundles + 0.52 * veins * veins + 0.13 * fine;
  let distantFlux = 0.14 + 0.26 * gaussian((azimuth + 0.30) / 0.8);
  let flux = (0.24 + 1.31 * activity * activity) * select(1.0, distantFlux, far);
  var profile: RayProfile;
  profile.base = 0.93 + 0.1 * activity + 0.044 * sin(4.4 * flow + 2.8 * activity) + 0.014 * bundles;
  profile.reach = 0.19 + 0.46 * activity + 0.29 * bundles + 0.32 * smoothstep(0.48, 0.92, veins);
  profile.width = select(0.066, 0.14, far);
  let green = mix(vec3f(0.15, 0.94, 0.30), vec3f(0.065, 0.66, 0.37), activity);
  profile.lower = green * rayStrength * flux;
  let violet = smoothstep(0.29, 0.86, activity);
  profile.upper = mix(vec3f(0.095, 0.41, 0.38), vec3f(0.38, 0.14, 0.33), violet) * rayStrength * flux;
  profile.edge = mix(vec3f(0.26, 0.81, 0.32), vec3f(0.53, 0.42, 0.33),
    smoothstep(0.55, 0.88, activity)) * (0.18 + 0.82 * bundles) * flux;
  profile.diffuse = vec3f(0.058, 0.22, 0.16) * (0.45 + 0.55 * activity) * flux;
  return profile;
}

fn segmentLight(dist: vec2f, altitudes: vec2f, profile: RayProfile) -> vec3f {
  if (dist.x * dist.y > 0.0 && min(abs(dist.x), abs(dist.y)) > profile.width * 12.0) {
    return vec3f(0);
  }
  let sheet = sampleSheet(dist, profile.width);
  let height = mix(altitudes.x, altitudes.y, sheet.y) - profile.base;
  let above = max(height, 0.0);
  let body = smoothstep(-0.065, 0.07, height) * exp(-above / profile.reach - 0.82 * above * above);
  let edge = 0.48 * gaussian((height - 0.04) / 0.076);
  let color = mix(profile.lower, profile.upper, smoothstep(0.21, 0.89, above));
  let core = (color * body + profile.edge * edge) * sheet.x;
  let veil = profile.diffuse * gaussian((height - 0.16) / 0.36) * sampleSheet(dist, 3.1 * profile.width).x;
  return 6.8 * core + veil;
}

fn auroralRadiance(p: vec2f, time: f32) -> vec3f {
  // A camera tilted 27 degrees up from the horizon. Trace only the portion of
  // the ray between the lowest and highest luminous altitudes.
  let ray = normalize(vec3f(p.x, 0.363 + 0.891 * p.y, 0.713 - 0.454 * p.y));
  if (ray.y < 0.065) { return vec3f(0); }
  let aim = clamp(u[3].xy, vec2f(-1), vec2f(1));
  let eye = vec2f(-0.19 * aim.x, 0.13 * aim.y);
  // Remove the tilt of the magnetic field to follow one filament through altitude.
  let slope = ray.xz / ray.y - vec2f(-0.13, 0.21);
  let aspect = u[0].x / u[0].y;
  let center = vec2f(0.46 * min(aspect, 2.5) + 0.23 * sin(time * 0.13), 2.16 + 0.27 * sin(time * 0.082));
  let phase = vec2f(0.53 * sin(time * 0.12), 0.47 * sin(time * 0.19 + 1.3));
  let steps = u32(u[7].x);
  var altitude = 0.82;
  let azimuth = atan2(slope.x, slope.y);
  let nearProfile = rayProfile(azimuth, p, time, false);
  let farProfile = rayProfile(azimuth, p, time, true);
  var start = footprint(eye + altitude * slope, center, phase);
  var radiance = vec3f(0);
  for (var i = 1u; i <= steps; i++) {
    let fraction = f32(i) / f32(steps);
    let nextAltitude = 0.82 + fraction * (1.08 + 0.62 * fraction);
    let nextQ = eye + nextAltitude * slope;
    let end = footprint(nextQ, center, phase);
    let heights = vec2f(altitude, nextAltitude);
    let near = segmentLight(vec2f(start.x, end.x), heights, nearProfile);
    let far = segmentLight(vec2f(start.y, end.y), heights, farProfile);
    radiance += (near + far) * ((nextAltitude - altitude) / ray.y);
    start = end;
    altitude = nextAltitude;
  }
  return radiance * smoothstep(0.065, 0.15, ray.y);
}
`;
