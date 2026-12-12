---
title: "GPU memory experiments, part 5: reduction, scan, and compaction"
date: 2026-10-23
last_modified_at: 2026-12-12
og_image: /assets/blog/gpu-memory-experiments-2026-12-12/charts/parallel_reduction_median_gpu_ms.png
og_image_alt: "Global-atomic and shared-tree reduction timings"
tags: [gpu, memory, vulkan, experiments]
excerpt: "Reduction, prefix sums, histograms, compaction, and spatial binning show why ordering contracts and auxiliary traffic belong beside GPU timings."
---

**Part 5 of 10.** [Series overview](/blog/gpu-memory-experiments-series/) · [Previous: tiling, live state, and barriers](/blog/gpu-memory-experiments-16-20-tiling-registers-and-barriers/) · [Next: alignment, heaps, and shared memory](/blog/gpu-memory-experiments-26-29-alignment-heaps-and-shared-memory/)

If a visibility pass hands me the right number of objects in the wrong order, can I use the result? For a counter, yes. For a draw list that depends on a previous sort, I may have lost the very property I needed. That question shaped how I read these five Vulkan experiments.

I recomputed the medians from the December evidence set. Experiments 21 and 22 ran on **8 November 2026** and 23–25 on **12 December 2026**. Both collections used a GeForce RTX 2080 SUPER, NVIDIA driver 610.88, Vulkan 1.4.341 and a **32 MiB total scratch budget** per experiment.

Each case had two warmups and five timed samples. All 190 timed rows passed their output checks with Vulkan validation layers off. The tables give GPU milliseconds per complete operation. Experiment 21 times the reduction and its reset separately from the copies. Experiments 22–25 include the dependency that makes the output visible to the host. I compare implementations within each study.

## 21. When does a reduction tree pay for itself?

The simplest shader adds each input to one global word. In the other shader, 256 invocations accumulate local contributions, fill a shared array and combine pairs through eight levels of a tree. Only one invocation per workgroup issues the final global atomic add.

Both paths return the same unsigned 32-bit sum. The timed commands clear the output and run one compute dispatch. A separate readback lets the harness check each result against the CPU sum.

| Inputs | Global atomic GPU ms | Shared tree GPU ms |
|---:|---:|---:|
| 262,143 | 0.009376 | 0.011744 |
| 524,287 | 0.014624 | 0.020032 |
| 1,048,575 | 0.026048 | 0.036000 |
| 2,097,151 | 0.049184 | 0.069344 |
| 3,145,727 | 0.111744 | 0.108608 |
| 4,194,303 | 0.146848 | 0.142336 |

The direct atomic path led through 2,097,151 inputs. The tree led at the two largest sizes. At the final point it reduced the number of global adds in the source from **4,194,303 to 16,384**, yet the difference in median time was just 4.512 microseconds. The tree also has shared reads, writes and barriers to pay for.

Both versions use the same logical payload for GB/s, one word per input plus one final output word. That leaves their different communication costs out of the numerator. The jump in the direct time between the fourth and fifth points makes me want a denser sweep there before choosing a cutoff.

![Global-atomic and shared-tree reduction timings](/assets/blog/gpu-memory-experiments-2026-12-12/charts/parallel_reduction_median_gpu_ms.png)

[Experiment 21 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/21_parallel_reduction.json).

## 22. Carrying a prefix across workgroups

For an inclusive scan, the first output of block two needs the entire sum of block one. The first dispatch scans each block and writes a total. A second scans those totals and a third adds the preceding blocks' contributions to the local results. Separate shared arrays keep a scan step from reading its own partial updates.

Each row below represents **one complete scan of 786,432 elements**. The workgroup has 256 invocations. The CPU checks every prefix with wrapping unsigned 32-bit arithmetic.

| Items per invocation | Blocks | Median GPU ms |
|---:|---:|---:|
| 1 | 3,072 | 0.586432 |
| 2 | 1,536 | 0.582752 |
| 4 | 768 | 0.584224 |
| 8 | 384 | 0.607904 |

Two items per invocation gave the lowest median, about **1.35 billion input elements per second**. I divide the input length once by the time for all three dispatches. Multiplying by the dispatch count would credit the pipeline with three complete scans.

The first three medians span less than four microseconds. Eight items reduced the number of block totals again but took longer. The middle pass handles at most 3,072 totals, a limit the one-item case reaches exactly. A larger input would require a different configuration or another level of scanning.

[Experiment 22 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/22_prefix_sum_scan.json).

## 23. The distribution is part of the histogram workload

I feed 8,388,352 values into 256 bins. One shader increments the final counters directly. The other maintains a histogram in each workgroup, synchronizes twice and flushes only nonempty bins. I use the same data for both shaders at each distribution and check all 256 counts against a CPU histogram after each dispatch.

| Input distribution | Global GPU ms | Private histogram GPU ms | Global adds after privatization |
|---|---:|---:|---:|
| Uniform | 106.233728 | 58.059424 | 5,306,281 |
| 90% hot bin | 237.686432 | 9.622272 | 828,653 |
| 75% hot set across eight bins | 121.512032 | 28.069184 | 2,060,819 |

The direct version has one global add per input in every case. The hot bin is its slowest case and the private histogram's fastest. With most samples concentrated in one bin, many updates in a workgroup can share a single final add. The ratio of the two medians rises from **1.83× for uniform data to 24.70× for the hot bin**.

I estimate storage-buffer traffic as `4N + 8A` bytes for `N` inputs and `A` global adds. Each atomic read-modify-write counts as a four-byte read and a four-byte write. The private counts come from the number of nonempty bins per workgroup. The estimate excludes shared-memory operations, and only hardware counters could tell me how much traffic reached DRAM.

![Histogram implementation times across three input distributions](/assets/blog/gpu-memory-experiments-2026-12-12/charts/histogram_atomic_contention_median_gpu_ms.png)

[Experiment 23 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/23_histogram_atomic_contention.json).

## 24. Compaction has an ordering contract

Atomic append lets surviving invocations claim slots as they arrive. I can validate the length and exact membership of that output, but I can't promise its order. The three-dispatch alternative scans flags, computes block offsets and scatters survivors into input order. I check the exact sequence as well as the length for that version.

Both paths consider 786,432 input positions. The predicate uses the index, so only survivors load their source values. Here is what actually survived at each nominal keep ratio.

| Keep target | Survivors | Atomic append GPU ms | Stable pipeline GPU ms |
|---:|---:|---:|---:|
| 5% | 39,307 | 1.083136 | 0.442848 |
| 25% | 196,669 | 1.163616 | 0.675232 |
| 50% | 392,861 | 1.185600 | 0.706368 |
| 75% | 589,211 | 1.190272 | 0.713408 |
| 95% | 746,868 | 1.202336 | 0.720288 |

With `N` input positions, `V` survivors and `B` workgroups, I count `16V` storage-buffer bytes for atomic append. Each survivor reads and writes a word and updates the counter. The stable pipeline uses `4 × (N + 4V + 4B + 1)` bytes, including local prefixes, block counts and offsets, the final count and survivor scatter accesses.

At 5% that gives **628,912 bytes for append and 3,823,796 bytes for the stable path**. The path with more modeled traffic finished in less than half the time. This is why I compare complete timings and keep useful input elements per second separate from estimated GB/s.

The staged implementation also needs six compute-visible storage-buffer bindings. I check both the per-stage and descriptor-set limits before using it.

![Atomic append and stable staged compaction timings by keep ratio](/assets/blog/gpu-memory-experiments-2026-12-12/charts/stream_compaction_median_gpu_ms.png)

[Experiment 24 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/24_stream_compaction.json).

## 25. How much time can I afford to spend sorting?

This is the bin-building step I might use in a culling pipeline. A point has an x coordinate and an entity ID. The shader maps x to one of 64 bins, reserves a slot with an atomic add and writes the ID. Each bin can hold all 126,976 entities. That prevents overflow here and costs 32,505,856 bytes for the lists alone.

I run the same shader on a shuffled scene and on the same records sorted by bin and entity ID on the CPU. I compare each bin's count and sorted IDs with a reference so that arbitrary atomic append order is legal.

| Scene | Active bins | Shuffled GPU ms | CPU-sorted input GPU ms |
|---|---:|---:|---:|
| Uniform sparse | 64 | 2.589216 | 0.232000 |
| Uniform dense | 8 | 2.109376 | 0.229088 |
| Clustered | 20 | 2.352992 | 0.259776 |

Each ordering still performs 126,976 global adds. My model charges 20 bytes per entity, eight for the input, eight for the counter update and four for the ID store. The same **2,539,520 modeled bytes** cover very different timings.

For the sparse scene the difference between medians is **2.357216 ms**. That's the most extra time I could spend on a serial preprocessing step for one use at those timings. CPU sorting is outside the measurement. If the scene changes every frame, I need to include that cost. If several passes can reuse the order, I'd measure the savings across those passes together.

[Experiment 25 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/25_spatial_binning_clustered_culling_capstone.json).

[Summary CSV](/assets/blog/gpu-memory-experiments-2026-12-12/data/summary.csv) · [Evidence manifest and hashes](/assets/blog/gpu-memory-experiments-2026-12-12/data/manifest.json) · [Project repository](https://github.com/semihguresci/gpu-memory-access-benchmark)

[Next: alignment, heaps, and shared memory](/blog/gpu-memory-experiments-26-29-alignment-heaps-and-shared-memory/).
