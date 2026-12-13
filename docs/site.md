# Website technical notes

For an overview of this repository, see the [README](../README.md).

A static portfolio for GPU rendering, simulation and performance work. The site uses HTML, CSS and JavaScript without a framework or runtime dependencies.

## Local review

From the project directory in PowerShell:

```powershell
./serve-local.ps1
```

Open **http://127.0.0.1:4000**. The script builds the source into `.preview/` and serves it locally. After editing, rebuild with `./serve-local.ps1 -BuildOnly`, then refresh the page.

## Static build

The Python template and Markdown renderer in `tools/preview_site.py` is also the static build tool. It uses the Python standard library only; Jekyll, Ruby, npm packages, and a backend are not required.

```powershell
python -B tools/preview_site.py --source . --output dist
```

`dist/` contains the complete site, including `.nojekyll`, assets, articles, the CV, the 404 page, and the custom domain file. It can be served on GitHub Pages or another static host. Building locally does not publish anything. The templates stay within the Liquid subset that the builder supports, and they remain compatible with the Jekyll structure.

## Content security

The shared HTML head sets a Content Security Policy for the static site. It allows the site's assets, same-origin page requests, inline style attributes used by the charts and tables, and the endpoints Google documents for GA4 without advertising. The Google tag still loads only after visitors opt in.

Framing protection requires a response header from the host or a reverse proxy. When one is available, set `Content-Security-Policy: frame-ancestors 'none'` on HTML responses. Browsers enforce this header alongside the policy in the page. GitHub Pages serves fixed response headers, so the current deployment cannot supply this directive on its own.

### Cloudflare in front of GitHub Pages

Review the complete DNS zone at the registrar before switching nameservers. Preserve the existing GitHub Pages records and any mail or verification records. Keep the site records DNS-only during the nameserver change, then enable Cloudflare proxying for the site once its edge certificate is active. Keep the custom domain and HTTPS enforcement on GitHub Pages and use Full (strict) origin TLS in Cloudflare.

Create a Cloudflare response header transform rule with this expression.

```text
http.host in {"semihguresci.com" "www.semihguresci.com"} and http.response.content_type.media_type eq "text/html"
```

Use **Add static** for `Content-Security-Policy` with the value `frame-ancestors 'none'` so any other response policies are preserved. Use **Set static** for `X-Frame-Options` with the value `DENY` for older browsers. Keep Rocket Loader and Cloudflare analytics injection off for these hostnames so the site controls when its analytics script loads.

After cutover, check the HTTP redirect and both framing headers on the homepage, blog, and CV.

## Google Analytics

The production site loads the Google tag only after opt-in. The initial view and subsequent `site:page-change` events use the rendered page's canonical URL and title. The previous measured page supplies the referrer. The landing view accepts short campaign labels in `utm_source`, `utm_medium` and `utm_campaign`. Use general labels such as `linkedin` or `portfolio` and keep personal information out of campaign links.

In the GA4 web stream, keep **Enhanced measurement → Page views → Show advanced settings → Page changes based on browser history events** off. Otherwise Back and Forward trigger [duplicate pageviews](https://developers.google.com/analytics/devguides/collection/ga4/views). Enhanced measurement handles file downloads and outbound clicks.

Run `node --test _tests/analytics.test.cjs` to check consent and the queued Google tag commands without sending data. After deployment, check that rejection sends no Analytics requests, accepting produces one view per page including Back and Forward, and withdrawing consent clears both GA cookies. Section links on the same page should not count as additional views.

## Structure

- `index.html` contains the scene controls, the Vulkan Scene Renderer gallery, benchmarks, measured results, capabilities, experience, writing, about and contact.
- `cv/index.html`: the CV page. **Download PDF** serves `assets/cv/SemihGuresciCV.pdf`, the original supplied CV.
- `blog/index.html` and `_posts/`: the writing index and the articles. Article URLs are preserved. Posts marked `featured: true` appear on the home page.
- `feed.xml`: the RSS feed of all articles, linked from every page.
- `_layouts/` and `_includes/`: the page shell, navigation, metadata, and article layout.
- `_data/projects.yml`: the repository list on the home page.
- `_config.yml`: site settings. `reading_wpm` sets the reading-time estimate for articles, which excludes code blocks.
- `404.html`: the not-found page (noindex).
- `assets/css/style.css`: the design system, responsive layouts, and reduced-motion support.
- `assets/js/site.js`: navigation, section highlighting, reveal animations, and the article progress bar.
- `assets/js/light-volume.js`: the WebGPU background and its shared `MODEL` parameters.
- `tools/`: the static builder, the reference renderer, the image generator, and the model checks.

## Search and sharing

The HTML contains the main copy, navigation, project links and article text even when JavaScript is disabled. The renderer gallery uses native radio controls. `_includes/head.html` supplies canonical URLs, page descriptions, social previews and structured data for the author, blog, articles and renderer. Mark articles about Vulkan Scene Renderer with `renderer_project: true` to connect them to the project.

`robots.txt` points crawlers to `/sitemap.xml`. The sitemap includes the default-layout pages and posts, skips `noindex: true` and uses `last_modified_at` for significant content changes. Posts without a revision date use the publication date. GitHub Pages builds the production site with Jekyll when changes land on `main`.

## WebGPU background

The default scene, **CFD · Cylinder wake**, runs a two-dimensional lattice Boltzmann simulation in `assets/js/flow.js`. Each compute step streams nine particle populations per grid point and relaxes them toward local equilibrium (D2Q9 with BGK collision). The 288 × 128 domain has a circular obstacle 20 cells across, an inlet speed of 0.085 cells per tick and a Reynolds number of 160. The obstacle reflects incoming populations. The top and bottom wrap, and the outlet copies the previous interior column.

The renderer integrates horizontal velocity down each column to draw approximate streamlines. Blue and amber distinguish the signs of vorticity. Pulses along the lines are a visual aid. The simulation targets 360 fixed steps per second and caps work at 12 steps per frame, so it can slow down on busy devices. Quality changes the display resolution while the flow grid stays fixed.

Move the pointer across the wake to steer the cylinder. It stays under a stationary mouse within the flow band and glides home when the pointer leaves the scene. Holding the primary button adds a circular force around the cylinder. A quick click or tap gives a short impulse. Links, page scrolling and paused scenes keep their usual behavior.

The solver moves the circular boundary by up to 0.85 cells per tick. The display reads its position from the latest simulation buffer. To limit pressure spikes during fast motion, the shader dampens reflections, keeps the interior at rest and increases local viscosity near the moving surface. This is a visual approximation of a moving wall. Pointer stirring adds the difference between two equilibrium distributions at the same density, with a velocity change capped at 0.0016 lattice units per tick. The force tapers near the boundaries.

Run `node tools/build_flow_seed.mjs` to regenerate the initial field after changing the flow parameters. It checks vortex shedding and verifies a restart from the packed velocity and density in `assets/images/flow-seed.bin`. The browser continues the simulation from this snapshot. The desktop and mobile fallback images are captures of the WebGPU scene.

The selector also offers **Northern lights** and **Spotlights** and remembers the choice for the tab. The northern lights shader traces each view ray through two curtains above a star field and distant ridge. It integrates the light across each altitude interval, from the bright green lower edge to the fainter violet tips. Quality controls the number of intervals, from 32 on Eco to 80 on Ultra. Moving the pointer shifts the viewpoint, so the nearer curtain moves farther across the sky. The shader source is in `assets/js/aurora.js`. Spotlights renders a single-scattering dust volume with a warm light on the upper left and a cool light on the upper right.

All three scenes use the same fixed canvas, playback clock, quality controls and display pass. Browsers that support the Navigation API keep the canvas and renderer running as visitors follow internal links. Scrolling keeps the active scene behind the page. If WebGPU is unavailable or the device is lost, the selector switches between static images.

The spotlight renderer works in four stages.

1. **Density:** a 64³ value-noise volume is baked by a compute pass at startup. Each density sample is one trilinear fetch. The field drifts across the frame, and a time-varying warp makes the dust boil, so the structure keeps changing. An analytic ellipsoid envelope keeps the edges soft.
2. **Trace:** each pixel takes one jittered estimate. A sample inside either spotlight cone marches toward that light to estimate shadowing. A cool ambient term adds fill, and a halo marks each light source.
3. **Accumulation:** the estimate is blended into a running average of eight frames. That smooths the jitter without smearing the moving dust. The average restarts when the light moves.
4. **Present:** an ACES tone map, a small glow around bright regions, a vignette, and triangular dither before the sRGB encode.

The HUD reports GPU time from timestamp queries when the browser exposes them, and it plots the last 120 samples against a 10 ms budget. In Auto quality, the render scale adjusts to hold that budget. Eco, Balanced, and Ultra fix the scale and sample counts.

Both spotlights aim toward the pointer across the site. Their shared target stays inside the dust volume near the viewport edges. The beams sweep on their own when the pointer leaves the page. The pause button sits to the right of the status indicator on the homepage and in the header on other pages. It freezes the active scene and remembers the choice for the tab. Switching scenes while paused shows one frame of the selected scene. Changes to render quality and canvas resolution take effect when playback resumes. Reduced motion starts paused. The animation also pauses when the tab is hidden.

### Volume model

Distances are normalized scene units, and radiance is relative. Density is a prescribed field, not a fluid or particle simulation. Multiple scattering is omitted. The parameters live in the `MODEL` object at the top of `assets/js/light-volume.js`:

```text
density(p, t) = envelope(p) * (floor + gain * smoothstep(low, high, noise(q)))
q = p / extent + 0.5 + drift * t / extent + warpAmount * warp(t)
Tsegment = exp(-sigmaT * density * stepLength)
L += Tview * (sigmaS / sigmaT) * (1 - Tsegment) * (incident * phaseHG(mu) + ambient)
Tview *= Tsegment
```

`warp(t)` is a smooth set of sine offsets in the three axes, so the dust boils as well as drifting. `sigmaT = sigmaA + sigmaS`. The segment transmittance is analytic. The in-scattered light is sampled at the jittered point. Both spotlights have inverse-square falloff and soft cones. The Henyey–Greenstein phase uses `g = 0.30`. The references are [Beer–Lambert transmittance](https://www.pbr-book.org/4ed/Volume_Scattering/Transmittance) and [Henyey–Greenstein scattering](https://www.pbr-book.org/4ed/Volume_Scattering/Phase_Functions).

Because the same `MODEL` object feeds both the WGSL shaders and the Python reference, editing a parameter there and regenerating the fallback keeps the static image in step with the live background.

## Tools

`python -B tools/render_dust_reference.py` regenerates `assets/images/dust-volume-fallback.webp` from `MODEL` at 1600×900, with 96 view and 12 light midpoint samples and the moment `--time` (default 0). It applies the same warp, bloom, tone map, vignette, and dither as the live pass. Options: `--width`, `--height`, `--view-steps`, `--light-steps`, `--time`, and `--output`. NumPy and Pillow are needed only for this development step.

`python -B tools/build_web_images.py` creates WebP variants of the large home-page images and the 1200×630 social card at `assets/images/og-card.jpg`. The source images stay in place, so the articles keep their original files. Run it again after replacing a source image or the fallback.

`python -B tools/validate_volume_study.py` checks the Python reference against the model: the Henyey–Greenstein normalization, the noise periodicity and range, the baked volume distribution, the placement of the lamp and camera outside the dust envelope, and the ray–box span. These are equation and layout checks. They do not compare pixels with a GPU frame.

## Color and typography

The palette is dark and restrained. Cool graphite neutrals carry the text. Warm amber marks actions, focus, and the spotlight. Cyan marks measured values, and green marks status. Manrope and IBM Plex Mono are self-hosted. Their open font licenses are in `assets/fonts/`.

Text and control color pairs are checked against the [WCAG contrast guidance](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html). Color is reinforced by text, shape, and position, following the [use of color guidance](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html).
