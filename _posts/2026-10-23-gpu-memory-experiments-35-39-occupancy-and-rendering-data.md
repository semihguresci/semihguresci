---
title: "GPU memory experiments, part 8: occupancy and rendering data"
date: 2026-10-23
last_modified_at: 2026-12-12
og_image: /assets/blog/gpu-memory-experiments-2026-12-12/charts/occupancy_modeling_gpu_ms.png
og_image_alt: "Median GPU times for three shared-memory declarations with direct and staged buffers"
tags: [gpu, memory, vulkan, experiments]
excerpt: "How buffer placement changes a shared-memory comparison, why I keep all eight frame outputs, and what happens when the same light overlaps land on fewer tiles."
---

**Part 8 of 10.** [Series overview](/blog/gpu-memory-experiments-series/) · [Previous: subgroups, transpose, and radix sort](/blog/gpu-memory-experiments-30-34-subgroups-transpose-and-radix-sort/) · [Next: queues, fusion, and reproducibility](/blog/gpu-memory-experiments-40-45-queues-fusion-and-reproducibility/)

If I increase a workgroup’s shared array from 1 KiB to 32 KiB, how much slower does the kernel get? On my RTX 2080 SUPER I can give two answers for the same shader pair and element count. One timing barely moves. The other goes up by two thirds. The first thing I check now is where I put the input and output buffers.

That question carries through the rendering experiments. I want to know which node fields I actually read, which frame outputs survive for validation, and how much work changes when I move a set of lights.

The **December evidence set** combines December 12 runs for 35, 38 and 39 with November 8 runs for 36 and 37. I used an NVIDIA GeForce RTX 2080 SUPER, driver 610.88 and Vulkan 1.4.341. The total scratch budget was **64 MiB for 35** and **32 MiB for 36–39**. Each case had two warmups and five timed samples. I report median GPU time including the output visibility dependency. CPU checks ran outside that interval and all 240 timed rows passed. Vulkan validation layers were off during collection.

## 35. The same shader on two memory heaps

Each group of 256 invocations loads one integer per lane, synchronizes, combines each value with its next neighbor and writes one result per lane. All three shaders index only the first 256 shared words. The declared arrays occupy 1, 8 and 32 KiB in the source.

I ran the same shaders twice at each size. The direct path binds host-visible, coherent memory on heap 1. The staged path binds device-local memory on heap 0 and uses the two host buffers for transfers. The four live buffers share the scratch budget. I initialize each output to the complement of the expected result and check every element after each dispatch.

| Elements | Shader buffers | 1 KiB, ms | 8 KiB, ms | 32 KiB, ms |
|---:|---|---:|---:|---:|
| 655,360 | Host-visible | 0.245984 | 0.246112 | 0.239808 |
| 655,360 | Device-local | 0.015200 | 0.017760 | 0.026496 |
| 2,621,440 | Host-visible | 0.940768 | 0.940864 | 0.934624 |
| 2,621,440 | Device-local | 0.055168 | 0.055328 | 0.091968 |

![GPU time per dispatch for the direct and staged buffer paths at both element counts](/assets/blog/gpu-memory-experiments-2026-12-12/charts/occupancy_modeling_gpu_ms.png)

At the larger size, the 32 KiB declaration took **66.7% longer** than 1 KiB with device-local buffers. The direct timings differed by less than 1%. The GPU timestamp interval covers one dispatch and the dependency for the next reader, either the host or a transfer. It excludes uploads and readback copies, which can still change cache state going into the kernel.

The host timer tells me something different about staging. For the larger 1 KiB case, including output initialization, transfers and waits brought the staged median to **3.9542 ms**, against **2.2138 ms** for direct access. Both timers stop before CPU validation. In a renderer I would first ask whether I can keep that data on the GPU between passes.

This gives me a reason to inspect the compiled resource usage. How much of the unused array survived compilation? How many groups could run together? I need the compiler output and residency counters to answer those questions. The timings alone leave occupancy unresolved.

[Experiment 35 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/35_occupancy_modeling.json)

## 36. What a node checksum tells me

I pack the same eight active words into two representations of a bounding volume hierarchy (BVH) node. The compact record stores them consecutively in 32 bytes. The padded record places them in alternate word slots across 64 bytes. One invocation reads the eight words and writes a checksum, which I compare with a CPU reference for that mapping.

At **174,592 logical nodes per dispatch**, sequential access took **0.434848 ms** for compact records and **1.331456 ms** for padded records. The same 36 bytes of useful payload per invocation, including the checksum, gave a **3.06×** difference in median time. The larger stride and the spacing of the fields changed together.

Hashing the compact source index gave a **0.520288 ms** median, with individual samples from **0.518496 to 0.945952 ms**. Hashing adds arithmetic and can revisit a node. Each invocation still calculates its own address independently. For a traversal test I would fix the tree and rays, then let each node determine the next address. That dependency is missing here.

[Experiment 36 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/36_bvh_node_layout.json)

## 37. Eight frames need eight outputs

If I reuse one output array for eight frames and read it back at the end, I can only check the last frame. Here I reserve a separate output range for each frame and seed every entry with the complement of its expected result. The CPU checks all eight ranges after each timed sequence.

With **931,840 elements per frame**, the source occupies 3,727,360 bytes and the outputs occupy 29,818,880 bytes. That leaves just **8,192 bytes** of the 32 MiB budget. Both buffers used host-visible, coherent memory. Each sample covers eight dispatches and the seven barriers between them.

| Source mapping | Median GPU ms per eight frames |
|---|---:|
| Shift by 17 elements per frame | 3.126784 |
| Rotate within 32-element blocks | 2.723584 |
| Hash the index and frame | 3.763904 |

![Median GPU time for each complete eight-frame sequence](/assets/blog/gpu-memory-experiments-2026-12-12/charts/frame_to_frame_coherence_ms.png)

The block rotation has the lowest median. The shift and rotation sample ranges overlap, so I would repeat the run before choosing between them. The hashed mapping also changes which addresses neighboring lanes read and how often two lanes pick the same source. I cannot isolate temporal reuse from those effects. A cleaner test would keep each frame’s spatial access pattern fixed and vary the ordering across frames.

[Experiment 37 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/37_frame_to_frame_coherence.json)

## 38. How much do depth counts add to visibility?

Each workgroup tests 256 positions and compacts its visible IDs locally. One invocation reserves a span in the global list with a single atomic add. The `clustered_culling` path also bins visible entities by depth in shared memory and issues 16 additional global counter updates per workgroup. Every entity still gets a visibility test.

I reuse one ordered scene for both paths. The analysis checks the input digest, visible count and digest of the sorted visible IDs before comparing timings. On the CPU I sort the returned IDs to allow for atomic append order, check every ID and counter, and check that the unused tail stays untouched.

| Scene | Entities | Visible in both | Direct, ms | With 16 bins, ms |
|---|---:|---:|---:|---:|
| Wide | 262,144 | 150,734 | 0.342496 | 0.821472 |
| Center | 262,144 | 262,144 | 0.348256 | 0.814304 |
| Wide | 524,288 | 301,923 | 0.663488 | 1.788928 |
| Center | 524,288 | 524,288 | 0.672096 | 1.577216 |
| Wide | 698,880 | 402,678 | 0.875936 | 2.374624 |
| Center | 698,880 | 698,880 | 0.880320 | 2.215904 |

At the largest size the binned dispatch took **2.71×** the direct time for the wide scene and **2.52×** for the center scene. Every center-scene entity passed. In a renderer I would ask how much work the bins save later in the frame. This experiment ends as soon as the list and counts are available.

[Experiment 38 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/38_frustum_vs_clustered_culling.json)

## 39. Move the lights and keep the overlap count fixed

I expected concentrating lights on fewer tiles to hurt the atomic path. To test that, I kept each light’s radius and position within its tile, then moved its center by whole tiles. On a 16×16 grid the wider distribution uses the interior 10×10 tiles and the concentrated one uses the central 4×4. The margin keeps the grid edge from clipping the candidate rectangles. The `uniform_lights` label in the export refers to that interior region.

Each strategy returns 256 tile counts in one dispatch. The light-centric shader tests a candidate rectangle per light and atomically increments each overlapping tile. The serial scan gives each tile one invocation to scan every light. The parallel scan gives each tile a 256-lane workgroup and reduces its partial counts in shared memory. I check every tile on the CPU and sum its hits after timing, keeping global statistics atomics out of the shaders.

| Lights | Center region | Light atomics, ms | Serial scan, ms | Parallel scan, ms |
|---:|---|---:|---:|---:|
| 262,144 | 10×10 | 26.536160 | 57.306848 | 0.590144 |
| 262,144 | 4×4 | 20.124864 | 57.073536 | 0.583104 |
| 524,288 | 10×10 | 53.418208 | 113.832768 | 1.346400 |
| 524,288 | 4×4 | 42.866208 | 114.178752 | 1.368960 |
| 698,880 | 10×10 | 69.950496 | 151.635936 | 1.785888 |
| 698,880 | 4×4 | 55.813792 | 151.636992 | 1.788736 |

![Median GPU time for light atomics and serial and parallel tile scans in both scenes](/assets/blog/gpu-memory-experiments-2026-12-12/charts/tiled_light_assignment_ms.png)

At 698,880 lights, both scenes had **6,359,254 overlaps**. The light-centric path tested **18,505,429** candidates in each scene. Its median dropped by **20.2%** when I concentrated the centers. Locality can change along with counter contention, so this result leaves the mechanism open.

Both tile scans tested **178,913,280** light and tile pairs. The parallel scan was fastest at every size. Its modeled **1,603 GB/s** in the largest wide scene counts the 16-byte light record again for every tile. Actual DRAM traffic remains unmeasured. To choose a strategy for a renderer I would next vary the grid and build complete light lists. Here the last operation is a count.

[Experiment 39 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/39_tiled_light_assignment.json)

The [summary table](/assets/blog/gpu-memory-experiments-2026-12-12/data/summary.csv) and [provenance manifest](/assets/blog/gpu-memory-experiments-2026-12-12/data/manifest.json) accompany the December evidence set. I use these five-sample medians to decide what to profile next on this device.

[Next: queues, fusion, and reproducibility](/blog/gpu-memory-experiments-40-45-queues-fusion-and-reproducibility/)
