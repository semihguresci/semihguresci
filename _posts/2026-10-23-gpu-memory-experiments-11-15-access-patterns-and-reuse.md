---
title: "GPU memory experiments, part 3: addresses matter as much as bytes"
date: 2026-10-23
last_modified_at: 2026-12-12
og_image: /assets/blog/gpu-memory-experiments-2026-12-12/charts/coalesced_vs_strided_median_gpu_ms.png
og_image_alt: "Median GPU time as source stride increases with contiguous output"
tags: [gpu, memory, vulkan, experiments]
excerpt: "Experiments 11–15 follow the addresses behind a bandwidth figure, from a source-only stride sweep to shuffled reads, atomic collisions, reuse and streaming copies."
---

**Part 3 of 10.** [Series overview](/blog/gpu-memory-experiments-series/) · [Previous: layouts and precision](/blog/gpu-memory-experiments-06-10-layout-padding-and-precision/) · [Next: tiling, registers, and barriers](/blog/gpu-memory-experiments-16-20-tiling-registers-and-barriers/)

My first stride sweep had a problem. When I moved the reads farther apart I moved the writes farther apart too. If the question is what happens when neighboring invocations read widely separated values, I can give the experiment a much simpler destination. Every invocation writes its answer to the next slot.

That change is the starting point for this part. I then replace the stride with a table of indices, turn the reads into atomic updates, and try bringing the same source value back at different points in an index stream.

The December evidence set uses the **12 December 2026** run for 11 and the **8 November 2026** runs for 12–15. All ran on a GeForce RTX 2080 SUPER, NVIDIA driver 610.88 and Vulkan 1.4.341, with a **32 MiB total scratch budget**. I took the median of five timed samples after two warmups for each case. All 170 timed rows passed their output checks with Vulkan validation layers off.

Each sample covers one dispatch. In 11–14 the GPU timing includes the dependency that makes the output visible to the host. Experiment 15 uses device-local buffers with a dependency for readback. The transfers and CPU checks are outside the quoted GPU times.

## 11. Move the reads and keep the writes together

Here is the whole mapping for **65,536 logical elements**, with stride measured in 32-bit words.

```glsl
destination[i] = source[i * stride] + 1u;
```

I put the same logical input at each selected address for every stride. Each dispatch reads one word and writes one word per output, or **524,288 useful bytes** in total. I check every contiguous output and verify the source values and the padding between them.

| Source stride | Source buffer span | Median GPU ms | Useful GB/s |
|---:|---:|---:|---:|
| 1 | 256 KiB | 0.037376 | 14.027 |
| 2 | 512 KiB | 0.054528 | 9.615 |
| 4 | 1 MiB | 0.093344 | 5.617 |
| 8 | 2 MiB | 0.171168 | 3.063 |
| 16 | 4 MiB | 0.257152 | 2.039 |
| 32 | 8 MiB | 0.337408 | 1.554 |
| 64 | 16 MiB | 0.339648 | 1.544 |

I reserve half the scratch budget for each buffer and choose a count that fits the widest source spacing. The destination stays at **256 KiB** throughout. That also explains why so much of the budget is unused at the smaller strides.

The median increases at every step. At stride 64 it is **9.09 times** the contiguous median. The last doubling adds just **0.002240 ms**. I would hesitate to put a cache-line size on that bend. The source span grows along with the spacing, and I have no transaction counts or cache counters here. The earlier sweep with strided writes answers a different question, so I keep its timings separate.

![Median GPU time by source stride with a fixed contiguous destination](/assets/blog/gpu-memory-experiments-2026-12-12/charts/coalesced_vs_strided_median_gpu_ms.png)

[Download experiment 11 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/11_coalesced_vs_strided.json).

## 12. How much order does a gather need?

Now each invocation loads an index, reads the source at that index and writes the value plus one to a contiguous destination. Even the identity case pays for the index load. I count **12 useful bytes per output** and check the index, source and destination against a CPU reference.

All four index streams visit each of the **2,796,202 source elements** once. In the block case I shuffle blocks and preserve order within each block of 32. In the cluster case I shuffle the clusters and also shuffle the indices inside each group of 256.

| Gather pattern | Median GPU ms | Useful GB/s |
|---|---:|---:|
| Identity | 1.731040 | 19.384 |
| Shuffled blocks of 32 | 1.740128 | 19.283 |
| Shuffled clusters of 256 | 1.749216 | 19.183 |
| Random permutation | 10.147232 | 3.307 |

The first three medians fit within **0.018176 ms**. The unrestricted permutation takes **5.86 times** as long as identity. If I were trying to speed up an irregular gather, I would first see whether I could keep requests in small neighborhoods. Sorting every request into perfect order might buy very little beyond that. I would still have to time the reordering itself, since the CPU prepared these indices before the dispatch.

The index buffer also matters for capacity. The three buffers together hold 33,554,424 bytes of data, just eight bytes short of the requested 33,554,432 bytes.

![Gather timing for four permutations of the same source elements](/assets/blog/gpu-memory-experiments-2026-12-12/charts/gather_access_pattern_median_gpu_ms.png)

[Download experiment 12 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/12_gather_access_pattern.json).

## 13. Where do the atomic updates meet?

For scatter I give each invocation one target index and one atomic increment. The GPU executes **4,194,304 updates** in each case. I build the expected histogram on the CPU and check the whole counter buffer, including the zeros.

| Target distribution | Active counters | Updates per active counter | Median GPU ms |
|---|---:|---:|---:|
| Unique permutation | 4,194,304 | 1 | 23.374880 |
| Random collisions | 1,048,576 | 4 | 23.493760 |
| Clustered windows | 524,288 | 8 | 53.086816 |

For the first two distributions the sample ranges overlap. The third concentrates each group of 256 consecutive invocations on a window of 32 counters, with a shuffled order inside the group. Across the dispatch, **524,288 distinct counters** receive updates. The number 32 describes a local window.

The clustered case changes both the number of updates per active counter and how close those updates are in invocation order. To separate the two effects I would add a globally shuffled case with eight updates per counter. Even the unique permutation uses an atomic instruction. The reported model of 12 bytes per increment allows four for the index and eight for a read-modify-write. Actual bus traffic remains unknown.

[Download experiment 13 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/13_scatter_access_pattern.json).

## 14. Put a second read in the index stream

I split a source of **1,677,721 elements** into blocks and list the indices of each block twice before moving on. For a block of three that gives `0, 1, 2, 0, 1, 2, 3, 4, 5, 3, 4, 5`. Each source value appears twice, giving **3,355,442 reads and outputs**. A short final block repeats at its own length.

The kernel still reads an index and a source value, adds one and writes a contiguous output. I check the full integer result. The distance in the table counts positions in the logical index stream.

| Nominal separation in reads | Median GPU ms | Useful GB/s |
|---|---:|---:|
| 1 | 1.570720 | 25.635 |
| 32 | 1.575328 | 25.560 |
| 256 | 1.574944 | 25.566 |
| 4,096 | 1.573152 | 25.595 |
| Full span, 1,677,721 | 2.080288 | 19.356 |

The first four medians span less than five microseconds. The full-span median is about **32% higher** than the distance-one median. There is also a 2.082400 ms sample in the 4,096 group, close to the full-span median. With five samples I would keep that variation visible.

Two adjacent entries can be read by invocations executing together. Entries farther apart can be scheduled in an order I cannot see from their logical IDs. That makes this a useful test of reference order, with too little evidence to infer a cache capacity or the elapsed time between a pair of loads.

![GPU time by logical separation between repeated references](/assets/blog/gpu-memory-experiments-2026-12-12/charts/read_reuse_cache_locality_median_gpu_ms.png)

[Download experiment 14 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/14_read_reuse_cache_locality.json).

## 15. Has the bandwidth curve levelled off?

I returned to the device-local read, write and copy controls from [part 1](/blog/gpu-memory-experiments-01-05-dispatch-and-measurement/). Here are all five buffer sizes. A read or write counts four useful bytes per element and a copy counts eight.

| Size per buffer | Read GB/s | Write GB/s | Copy GB/s |
|---:|---:|---:|---:|
| 1 MiB | 207.392 | 230.761 | 378.821 |
| 2 MiB | 295.207 | 339.565 | 359.101 |
| 4 MiB | 331.828 | 302.009 | 378.821 |
| 8 MiB | 305.529 | 387.214 | 382.134 |
| 10.67 MiB | 271.160 | 346.065 | 396.737 |

The last row uses **2,796,202 elements**, or 11,184,808 bytes per buffer. The median GPU times were **0.041248 ms** for read, **0.032320 ms** for write and **0.056384 ms** for copy. Writes and copies have complete output checks. The volatile read kernel returns four probes for validation.

The highest read rate appears at four MiB and the highest write rate at eight. Copy reaches its highest rate at the last point. I would want to extend the sweep well beyond that point and control residency before calling any of these rates a sustained DRAM limit.

[Download experiment 15 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/15_bandwidth_saturation_sweep.json).

## The next question

Of these results, the gather is the one I would take back to application code first. Keeping requests within a small neighborhood looks promising even when the order inside it is irregular. The next step is to measure what it costs to build and share that neighborhood.

The [summary CSV](/assets/blog/gpu-memory-experiments-2026-12-12/data/summary.csv) and [evidence manifest with hashes and provenance](/assets/blog/gpu-memory-experiments-2026-12-12/data/manifest.json) accompany the raw downloads. The November runs include local source changes, so I use those exact exports for the numbers. The [benchmark repository](https://github.com/semihguresci/gpu-memory-access-benchmark) provides implementation context.

[Part 4 examines tiling, live temporary state, divergence and barriers](/blog/gpu-memory-experiments-16-20-tiling-registers-and-barriers/).
