---
title: "GPU memory experiments, part 4: tiling, live state, and barriers"
date: 2026-10-23
last_modified_at: 2026-12-12
og_image: /assets/blog/gpu-memory-experiments-2026-12-12/charts/shared_memory_tiling_median_gpu_ms.png
og_image_alt: "Direct and tiled stencil times by radius"
tags: [gpu, memory, vulkan, experiments]
excerpt: "Five Vulkan experiments connect shared-memory reuse, tile size, temporary-state scheduling, branch patterns, and synchronization to measured work."
---

**Part 4 of 10.** [Series overview](/blog/gpu-memory-experiments-series/) · [Previous: access patterns and reuse](/blog/gpu-memory-experiments-11-15-access-patterns-and-reuse/) · [Next: reduction, scan, and compaction](/blog/gpu-memory-experiments-21-25-reduction-scan-and-compaction/)

The biggest saving I can show for the tiled stencil is on paper. At radius sixteen, each thread asks for 33 source words in the direct version. A workgroup of 256 can share just 288 words between them. Yet the two median GPU times are less than six microseconds apart. I wanted to know how much of that gap between the model and the timings survives when I change the workgroup itself.

This part of the December evidence set uses the **8 November 2026** runs on a GeForce RTX 2080 SUPER, NVIDIA driver 610.88 and Vulkan 1.4.341. Each experiment had a **32 MiB total scratch budget**. I took the median of five timed samples per case after two warmups. Each sample covers one dispatch and the dependency that makes its results visible to the host. The CPU check is outside that interval.

All 180 timed rows passed their output checks. Vulkan validation layers were off during collection. With five samples on one device, I pay particular attention to the spread whenever a few microseconds would change my choice.

## 16. How much does a smaller load count buy?

Each output is the sum of a one-dimensional neighborhood of unsigned integers. The direct shader reads that neighborhood from the source buffer. In the tiled shader a workgroup loads a central region and the extra values on either side, called the halo. One barrier lets every invocation use the shared copy.

Both paths compute the same additions for a given radius. The CPU recomputes every output. I compare paths **within a radius** because widening the neighborhood also increases the useful work.

For 4,194,048 outputs at 256 invocations per workgroup I measured the following medians.

| Radius | Direct GPU ms | Shared-tiled GPU ms |
|---|---:|---:|
| 1 | 1.508256 | 1.557408 |
| 4 | 1.505920 | 1.557920 |
| 8 | 1.506848 | 1.557088 |
| 16 | 1.506592 | 1.500608 |

At the first three radii the direct path led by about 0.05 ms. At radius sixteen the tiled path had a small median lead, but its five samples ranged from **1.495488 to 2.359808 ms**. I would repeat that case before selecting it.

The bandwidth column is easy to misread here. The direct numerator counts repeated neighborhood reads and the tiled numerator counts cooperative source loads. A cache can serve more than one of those requests. Neither estimate tells me how many bytes reached DRAM.

![Direct and tiled stencil times by radius](/assets/blog/gpu-memory-experiments-2026-12-12/charts/shared_memory_tiling_median_gpu_ms.png)

[Experiment 16 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/16_shared_memory_tiling.json).

## 17. A tile-size sweep also changes the workgroup

I held the radius at sixteen and tried four workgroup widths. Each tile still needs 32 halo elements. At width eight that means loading 40 words for eight outputs. At width 64 it means 96 words for 64 outputs.

Each width gets its own direct control. A common problem size of 4,194,240 outputs fits the dispatch limit even at width eight, where it takes 524,280 workgroups. The same integer reference checks all eight paths.

| Width | Direct GPU ms | Shared-tiled GPU ms |
|---|---:|---:|
| 8 | 3.122176 | 2.732928 |
| 16 | 1.806656 | 2.007552 |
| 32 | 1.505248 | 1.489568 |
| 64 | 1.505024 | 1.501920 |

The biggest saving from tiling at a matched width came at **eight**, where the halo is most expensive per output. Both versions still took longer there than either version at width 32. That distinction changes the tuning decision. I would try a larger workgroup on the simple direct shader before taking on a shared-memory implementation.

The lowest median belongs to the width-32 tile. One of its five samples took 2.309952 ms. The direct control at that width stayed between 1.500128 and 1.511936 ms. For a renderer with a tight frame budget I would collect a much longer run of those two candidates.

[Experiment 17 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/17_tile_size_sweep.json).

## 18. Keeping the work fixed while changing live state

I wanted a register-pressure experiment where doubling the number of temporaries preserves the answer and the amount of arithmetic. Every invocation evaluates **32 independent integer chains**. It initializes each chain once, updates it for eight rounds and folds it into the result in chain order. That gives 256 updates per element, one input word and one output word.

The four source schedules keep 4, 8, 16 or 32 chain states live together. A CPU implementation evaluates chains individually and supplies one expected output for all four schedules. This experiment and the next two each process 4,194,304 elements.

| Live-state batch | Median GPU ms |
|---|---:|
| `temp_4` | 1.523680 |
| `temp_8` | 1.532768 |
| `temp_16` | 1.498240 |
| `temp_32` | 1.793632 |

The widest batch took **19.7% longer** than the batch of sixteen. Their sample ranges were separate, which gives me a reason to compare the generated code. The ordering across all four batches gives me little reason to assume that every extra temporary hurts.

The compiler can scalarize arrays, reorder updates or spill state. I would need resource reports and profiling to connect this timing difference to allocated registers or occupancy.

![Fixed-work chain timings for four live-state batches](/assets/blog/gpu-memory-experiments-2026-12-12/charts/register_pressure_proxy_median_gpu_ms.png)

[Experiment 18 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/18_register_pressure_proxy.json).

## 19. What did the branch actually cost?

Two six-round integer mixing paths use the same operation structure and different salts. The predicate is always true, always false, alternating by index or drawn from a deterministic hash. The CPU evaluates the predicate and the exact transform for every output.

| Predicate | Median GPU ms |
|---|---:|
| Always true | 1.498400 |
| Always false | 1.499328 |
| Alternating | 1.497696 |
| Random, about 25% true | 1.499968 |
| Random, about 50% true | 1.498912 |
| Random, about 75% true | 1.498272 |

The six medians fit inside **2.272 microseconds**. Even the five always-true samples span 7.648 microseconds. I can't resolve a useful penalty for alternating lanes in this run.

That still leaves two questions open. The random paths spend instructions generating a hash, and the compiler may turn the branch into a selection. I would compare masks with the same true fraction and generation cost, then inspect the instructions before attributing any difference to divergent execution.

[Experiment 19 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/19_branch_divergence.json).

## 20. Counting the barriers I added

Every workgroup publishes one immutable shared seed. The first barrier makes that seed available to all consumers. Every invocation then executes the same eight arithmetic phases and seed reads. A single CPU reference checks both loop forms at every interval.

`b0` keeps the publication barrier. The other suffixes give the number of phases between additional barriers. For example, `b2` adds four barriers for a total of five. Keeping the seed immutable also prevents a faster subgroup from overwriting data that another subgroup still needs.

| Interval | Total barriers per workgroup | Flat loop GPU ms | Tiled regions GPU ms |
|---|---:|---:|---:|
| `b0` | 1 | 1.502624 | 1.499168 |
| `b1` | 9 | 1.500096 | 1.498976 |
| `b2` | 5 | 1.500320 | 1.500544 |
| `b4` | 3 | 1.498080 | 1.501440 |
| `b8` | 2 | 1.499360 | 1.498752 |

Adding eight barriers changed the flat-loop median by about −2.5 microseconds. Even the direction gives me pause. All ten medians fall within 0.004544 ms of one another, and a compiler can hoist immutable seed reads. These redundant barriers tell me little about a kernel that exchanges new data at every phase.

![Flat and tiled loop timings with additional barrier intervals](/assets/blog/gpu-memory-experiments-2026-12-12/charts/barrier_synchronization_cost_median_gpu_ms.png)

[Experiment 20 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/20_barrier_synchronization_cost.json).

The direct stencil controls were the most useful part of this exercise for me. They showed how much a change in workgroup width could buy before I added any cooperation. In the next group, cooperation becomes part of the algorithm itself.

[Summary CSV](/assets/blog/gpu-memory-experiments-2026-12-12/data/summary.csv) · [Evidence manifest and hashes](/assets/blog/gpu-memory-experiments-2026-12-12/data/manifest.json) · [Project repository](https://github.com/semihguresci/gpu-memory-access-benchmark)

[Next: reduction, scan, and compaction](/blog/gpu-memory-experiments-21-25-reduction-scan-and-compaction/).
