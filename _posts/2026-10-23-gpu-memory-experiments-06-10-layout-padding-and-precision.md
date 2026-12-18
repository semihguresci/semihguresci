---
title: "GPU memory experiments, part 2: layout, padding, and precision"
date: 2026-10-23
last_modified_at: 2026-12-12
og_image: /assets/blog/gpu-memory-experiments-2026-12-12/charts/aos_vs_soa_gpu_ms_vs_size.png
og_image_alt: "AoS and SoA GPU times across the measured particle counts"
tags: [gpu, memory, vulkan, experiments]
excerpt: "Experiments 06–10 compare particle layouts, padding and packed scalar storage. The corrected half-float run shows why I check the input encoding as well as the shader output."
---

**Part 2 of 11.** [Series overview](/blog/gpu-memory-experiments-series/) · [Previous: dispatch and measurement](/blog/gpu-memory-experiments-01-05-dispatch-and-measurement/) · [Next: access patterns and reuse](/blog/gpu-memory-experiments-11-15-access-patterns-and-reuse/)

I can save two MiB in experiment 08 by packing a particle record myself. The catch is that the GPU then takes about 1.66 ms longer to update the same particles. That is a useful trade to have in front of me when deciding how much work to put into a custom format.

I reran these five experiments on **12 December 2026** on a GeForce RTX 2080 SUPER, NVIDIA driver 610.88 and Vulkan 1.4.341. Each had a **32 MiB total scratch budget**, two warmups and five timed samples per case. The medians cover one dispatch and the dependency that makes its results visible to the host. Input preparation and CPU validation happen outside that interval.

All 290 timed rows passed their output checks with Vulkan validation layers off. The number of particles that fits in memory changes with the experiment, so I compare layouts at a shared count within each test.

## 06. What does the next invocation read?

A particle has eight floats. I use velocity and the time step to advance its position, then add `0.000001` to its mass. An array of structures (AoS) keeps those eight floats together. A structure of arrays (SoA) keeps the x positions together, then does the same for each other field.

Consider just the x load. For adjacent particles the addresses are 32 bytes apart in AoS and four bytes apart in SoA. Both shaders request eight scalar reads and four scalar writes per particle, giving me the same **48 useful bytes** to count in each case.

| Particles | AoS median GPU ms | SoA median GPU ms |
|---:|---:|---:|
| 131,072 | 4.433600 | 0.369280 |
| 262,144 | 8.807360 | 0.693728 |
| 524,288 | 18.333056 | 1.336672 |

At the largest count the AoS median was **13.72 times** the SoA median. The useful rates were 1.373 and 18.827 GB/s respectively. Before using that ratio elsewhere, I would check the allocation. The first storage buffer in each case reports memory type 3, heap 1 and flags 6, meaning host-visible and host-coherent. The export only describes that first buffer. I would rerun with deliberately device-local allocations before budgeting for that speedup in a renderer.

The small mass update matters to the comparison. A loose tolerance can let an omitted store pass. I now check every updated mass within one representable fp32 step of its reference and check the other fields, including those that should remain unchanged.

![AoS and SoA GPU times across the measured particle counts](/assets/blog/gpu-memory-experiments-2026-12-12/charts/aos_vs_soa_gpu_ms_vs_size.png)

[Download experiment 06 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/06_aos_vs_soa.json).

## 07. How close can a block get to separate arrays?

Suppose another part of the application needs particles in small groups. I can put the x positions for a block together, follow them with the y positions and continue field by field before starting the next block. This is an array of structures of arrays, usually shortened to AoSoA.

I added four auxiliary fields to the update and four cold fields that should stay untouched. Each variant reads 12 floats and writes eight, or **80 useful bytes per particle**. I validate all fields and use the same one-step mass check for every layout.

| Layout | Median GPU ms at 174,752 particles |
|---|---:|
| AoS | 5.776416 |
| AoSoA, 4 per block | 1.964192 |
| AoSoA, 8 per block | 1.443104 |
| AoSoA, 16 per block | 0.866944 |
| AoSoA, 32 per block | 0.836416 |
| SoA | 0.804416 |

The 32-particle block came within **4%** of SoA. It also had the lowest blocked median at the other count I tested, 131,072 particles. If keeping particles together helps another consumer, I would take that block size into an end-to-end test. Two counts on one device leave the choice open for other workloads.

[Download experiment 07 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/07_aosoa_blocked_layout.json).

## 08. What do I get for two MiB?

This record contains 64 bytes of logical fields, including an array of three float coefficients. Array alignment and the placement of the following fields give the record different strides under `std140` and `std430`. The third implementation packs the fields by hand. I check the host layout and validate the logical update after each measured run.

At **131,072 records**, every 16 bytes of stride costs exactly two MiB in one buffer.

| Layout | Record stride | Field bytes / stride | Buffer payload | Median GPU ms |
|---|---:|---:|---:|---:|
| `std140` | 112 B | 57.14% | 14 MiB | 6.842336 |
| `std430` | 80 B | 80% | 10 MiB | 5.719968 |
| Packed | 64 B | 100% | 8 MiB | 7.375584 |

Moving from `std430` to packed saved 20% of the buffer space and added **1.655616 ms** to the median. In fact, `std430` had the lowest median at all five tested counts.

The fraction in the table answers a storage question. I divide 64 by the stride. For useful GB/s I count 64 bytes read and 64 written for each record across all three layouts. The timestamps cannot tell me how much padding travelled through the memory system. The [Vulkan Guide on shader memory layout](https://docs.vulkan.org/guide/latest/shader_memory_layout.html) explains why a different field order or a different set of enabled features could change these strides.

![Logical field bytes and storage strides for the three particle records](/assets/blog/gpu-memory-experiments-2026-12-12/charts/std430_std140_packed_layout_footprint.png)

[Download experiment 08 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/08_std430_std140_packed.json).

## 09. How much can I blame on vec3?

I used 11 floats per particle and kept the arithmetic fixed while changing how the fields fit together. Each update counts 44 logical bytes in and 44 out. One of the smaller changes is the time step. As with mass in 06 and 07, I check it within one fp32 step so leaving the seed in place fails the check.

| Representation | Storage per particle | Median GPU ms at 215,092 particles |
|---|---:|---:|
| Padded `vec3` | 64 B | 6.404000 |
| Grouped `vec4` | 48 B | 3.578528 |
| Split scalar arrays | 44 B | 1.205728 |

I find the last two rows particularly useful. Splitting the scalars saves just four more bytes per particle, yet the median drops by over two milliseconds. It also changes which fields sit next to each other across invocations. To put a number on padding alone I would need another control that preserves that field arrangement.

[Download experiment 09 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/09_vec3_vec4_padding_costs.json).

## 10. Check the encoding before checking the answer

For the scalar test I update **2,581,110 values** bounded to the interval from zero to one. The arithmetic stays in fp32. The storage formats change how many values fit into a 32-bit word and how much packing the shader has to do. The five buffers share the scratch budget, with partial words rounded up.

| Storage | Values per word | Median GPU ms | Max absolute error vs fp32 | RMS error vs fp32 |
|---|---:|---:|---:|---:|
| fp32 | 1 | 0.926016 | 0.000000 | 0.000000 |
| Float bits in u32 | 1 | 0.926272 | 0.000000 | 0.000000 |
| Packed fp16 | 2 | 0.470720 | 0.000728 | 0.000236 |
| Normalized u16 | 2 | 0.471456 | 0.000015 | 0.000006 |
| Normalized u8 | 4 | 0.243136 | 0.003879 | 0.001587 |

The last two columns compare every decoded output with the common fp32 reference. The errors are shown to the six decimal places available in the row notes. I also check each implementation against the result expected for its own representation. For u8 that check reported zero maximum error while the common reference showed a maximum difference of **0.003879**. Correctly quantizing a value can still lose more precision than an application can tolerate.

I learned why I need both checks in October. A signed exponent in my host half-float packer was compared with an unsigned limit. Some tiny inputs, including zero, became infinity. The format-specific reference shared the same conversion, so its check could pass with a bad input. The [October CPU reproduction](/assets/blog/gpu-memory-experiments-2026-10-23/data/reproduce_fp16_packing.py) and [historical output](/assets/blog/gpu-memory-experiments-2026-10-23/data/reproduce_fp16_packing.txt) document that old bug.

The December packer handles subnormals and rounds to nearest with ties to even. I reject any encoded seed outside the finite unit interval before dispatch. The corrected half-float path had a maximum difference of **0.000488** from its format-specific reference and **0.000728** from the common fp32 reference.

For this bounded workload I would try normalized u16 first if I needed two values per word. Its median is within a microsecond of fp16 and its maximum error is much smaller. That choice depends on knowing the range up front. It also says little about native half-precision arithmetic since this shader unpacks the values before doing the update.

![Maximum and RMS errors against the common fp32 reference for the December scalar sweep](/assets/blog/gpu-memory-experiments-2026-12-12/charts/scalar_type_width_sweep_error_vs_fp32.png)

[Download experiment 10 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/10_scalar_type_width_sweep.json).

## What I would measure next

Before committing to a layout I want a size in bytes, a time for the actual update and an error bound I can live with. The [summary CSV](/assets/blog/gpu-memory-experiments-2026-12-12/data/summary.csv), [evidence manifest with hashes and provenance](/assets/blog/gpu-memory-experiments-2026-12-12/data/manifest.json) and [benchmark repository](https://github.com/semihguresci/gpu-memory-access-benchmark) accompany the raw downloads.

[Part 3 follows stride, gather, scatter and reuse](/blog/gpu-memory-experiments-11-15-access-patterns-and-reuse/).
