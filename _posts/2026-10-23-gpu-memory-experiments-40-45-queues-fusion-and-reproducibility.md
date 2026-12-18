---
title: "GPU memory experiments, part 9: queues, fusion, and reproducibility"
date: 2026-10-23
last_modified_at: 2026-12-12
og_image: /assets/blog/gpu-memory-experiments-2026-12-12/charts/persistent_threads_work_queues_ms.png
og_image_alt: "Static task dispatch and a persistent queue claiming 256 tasks per workgroup"
tags: [gpu, memory, vulkan, experiments]
excerpt: "I replay the same task lists under two schedulers, time a whole workgroup aggregate and try dispatch fusion on two very different pipelines."
---

**Part 9 of 11.** [Series overview](/blog/gpu-memory-experiments-series/) · [Previous: occupancy and rendering data](/blog/gpu-memory-experiments-35-39-occupancy-and-rendering-data/) · [Next: pointer chains, block order, and image fetches](/blog/gpu-memory-experiments-46-48-pointer-chains-and-memory-locality/)

I tried folding several dispatches into one twice. For two independent transforms the difference at 2,097,152 elements was about **1.25 microseconds**. For a visibility pass followed by bucketing and token generation, the fused version took **13.25 milliseconds longer** at the same element count. Counting the dispatches would have told me very little about either result.

This part of the **December evidence set** combines December 12 runs for 40 and 44 with November 8 runs for 41–43 and 45. I used an NVIDIA GeForce RTX 2080 SUPER, driver 610.88 and Vulkan 1.4.341, with a **32 MiB total scratch budget** per experiment. Each case had two warmups and five timed samples. Times are GPU medians for the complete operation, including the dependency that makes the output visible to the host. I ran CPU checks outside that interval. All 170 timed rows passed. Vulkan validation layers were off during collection.

## 40. How much work should a queue hand out at once?

The static shader gives one invocation one task. The persistent shader launches **128 workgroups of 256 invocations**. One lane claims a contiguous chunk of 256 tasks with a global atomic add. The group shares the starting index, each lane runs its task and the group synchronizes before claiming again. Every group makes a final claim to find out that the queue is empty.

I generate one ordered array of task costs for each size and distribution and replay it under both schedulers. The analysis checks the input digest and total loop iterations for each pair. The CPU also checks each task’s output against a checksum computed from its index and loop count.

| Tasks | Cost distribution | Loop iterations | Static, ms | Queue, ms |
|---:|---|---:|---:|---:|
| 262,144 | Uniform | 33,419,460 | 0.106272 | 0.128352 |
| 262,144 | Skewed | 13,780,518 | 0.106944 | 0.121728 |
| 1,048,576 | Uniform | 133,687,311 | 0.383808 | 0.470880 |
| 1,048,576 | Skewed | 55,024,889 | 0.386912 | 0.468000 |
| 2,796,032 | Uniform | 356,494,295 | 1.000928 | 1.236864 |
| 2,796,032 | Skewed | 146,908,415 | 1.003232 | 1.126048 |

![One-dispatch GPU times for the two schedulers on matched task lists](/assets/blog/gpu-memory-experiments-2026-12-12/charts/persistent_threads_work_queues_ms.png)

At the largest size the queue made 10,922 useful claims and 128 terminating claims in one dispatch. The queue took **23.6% longer** on the uniform list and **12.2% longer** on the skewed list. Each comparison across a row holds the work fixed. Reading down the table needs more care. The uniform tasks run 96–159 iterations each. In the skewed distribution about 85% run just 8–31 iterations, with the rest running 96–383.

I would keep static dispatch for these lists. The queue changes the launch geometry and adds group barriers as well as atomic operations. To find out where scheduling starts to pay for itself, I would sweep the claim size and vary the long tasks while keeping total work fixed.

[Experiment 40 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/40_persistent_threads_work_queues.json)

## 41. What does the caller get from a subgroup reduction?

Every invocation receives the same result as the rest of its 256-lane workgroup. The shader adds the inputs and adds 17 for each odd input, with unsigned 32-bit wraparound. The CPU computes the aggregate independently for each group and checks every output. I initialize each destination to the complement of the expected result before dispatch.

The shared baseline reduces two 256-entry arrays. The subgroup version uses `subgroupAdd` and a ballot to form partial sums and odd counts. One invocation combines the partials in shared memory and the group reads back the result. The reported subgroup size was 32. The shader uses the actual subgroup count and makes no assumption about the mapping from local IDs to subgroup lanes.

| Elements per dispatch | Shared tree, ms | Subgroup-assisted, ms |
|---:|---:|---:|
| 1,048,576 | 0.384960 | 0.384864 |
| 4,194,304 | 1.498752 | 1.500768 |

At the larger size the medians are **2.016 microseconds** apart. The five shared-tree samples range from 1.493568 to 2.364288 ms. I would keep both implementations in consideration. The measured operation includes combining the partials, synchronizing and broadcasting the answer. It tells me little about the cost of a single subgroup instruction.

[Experiment 41 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/41_subgroup_operations_study.json)

## 42. Two independent transforms on one queue

The name `async_compute_overlap` needs some explanation. I submit the work on a single compute queue. The serial version runs transform A, inserts a compute barrier and runs transform B on a separate input. The fused version does both transforms in one invocation. Both write two complete output arrays, which I check on the CPU.

| Logical elements | Serial, two dispatches, ms | Fused, one dispatch, ms |
|---:|---:|---:|
| 1,048,576 | 0.764160 | 0.767104 |
| 2,097,152 | 1.509696 | 1.508448 |

![GPU time for two independent transforms executed serially or fused on one queue](/assets/blog/gpu-memory-experiments-2026-12-12/charts/async_compute_overlap_ms.png)

The slightly lower median changes sides between the two sizes. At the larger size one fused sample took 2.366208 ms, enough variation to make a microsecond-scale preference hard to defend. One logical element includes both transforms, with two four-byte reads and two four-byte writes. I count `N` such elements for either path.

This comparison leaves asynchronous overlap untested. For that I would run the independent passes concurrently on separate queues, measure the time until both finish and inspect a trace to see where they overlap.

[Experiment 42 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/42_async_compute_overlap.json)

## 43. The access stream changes my layout choice

Each invocation reads eight words for one primitive and writes a checksum. The array of structures (AoS) packs the active words together at the start of a 64-byte record. The structure of arrays (SoA) has eight dense field arrays totaling 32 bytes per primitive. I check every checksum against the CPU mapping for the chosen access pattern.

For **174,592 primitives and one dispatch**, the two columns reverse order.

| Source indices | AoS, ms | SoA, ms |
|---|---:|---:|
| Sequential | 0.678368 | 0.433376 |
| Hashed | 0.921376 | 2.606496 |

For sequential indices, adjacent lanes reading one field see consecutive words in SoA. For hashed indices, the eight words a single lane needs still sit together in AoS. I would investigate those address patterns first. The layouts differ in storage footprint too, and hashing permits repeated source indices.

The shader stops at a checksum. A ray traversal would introduce data-dependent addresses, intersections and different path lengths. To carry this result into a renderer I would replay the same rays against fixed geometry and include the cost of repacking the records.

[Experiment 43 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/43_ray_friendly_memory_layouts.json)

## 44. Fewer reads and a slower pipeline

This time each stage uses a result from the previous one. The first classifies visibility, the second assigns a bucket and the third emits a token. The staged version issues three dispatches with barriers. The fused version issues one. Both write visibility flags, buckets and tokens.

Before every run I fill the bucket array with **64**. Visible records must get a value from 0 to 63. Invisible records must get `0xffffffff`. If a shader skips the invisible store, the CPU can now distinguish the untouched entry from a correct result. I check all three arrays after timing.

| Records | Visible | Staged, ms | Fused, ms |
|---:|---:|---:|---:|
| 1,048,576 | 681,389 | 14.924768 | 22.258816 |
| 2,097,152 | 1,363,386 | 29.308672 | 42.556064 |

At the larger size fusion took **45.2% longer**. I find it useful to account for the bytes two ways here. Useful payload counts one input word and one final token per record, or `8N` bytes. The shader code also accesses intermediate arrays. For `N` records and `V` visible records I estimate `32N + 4V` bytes of storage-buffer requests for staging and `16N` for fusion. The last staged pass reads a bucket only for a visible record.

| Path at 2,097,152 records | Useful GB/s | Estimated request bytes | Estimated request GB/s |
|---|---:|---:|---:|
| Staged | 0.572 | 72,562,408 | 2.476 |
| Fused | 0.394 | 33,554,432 | 0.788 |

Neither rate measures physical DRAM traffic. The model predicts fewer requested bytes for fusion, yet staging finished sooner at both sizes. I would inspect compiled code, branches and resource usage before assigning a cause. This pipeline ends at token generation. Compaction, indirect draws and shading remain outside the test.

[Experiment 44 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/44_gpu_driven_pipeline_blocks.json)

## 45. A reference run for a second GPU

I want a second device to reproduce the same inputs and index mappings before I compare performance. Each invocation loads one source word, transforms it and writes one result. In addition to comparing every output with the CPU reference I record a checksum over the returned array. Each of the six cases produced one stable checksum across all five samples.

| Elements per dispatch | Contiguous, ms | Stride eight, ms | Hashed, ms |
|---:|---:|---:|---:|
| 1,048,576 | 0.384832 | 1.744256 | 2.126304 |
| 4,194,304 | 1.502240 | 10.180480 | 15.285312 |

![Median GPU time for contiguous, stride-eight and hashed indexing at both sizes](/assets/blog/gpu-memory-experiments-2026-12-12/charts/cross_gpu_reproducibility_ms.png)

The stride mapping is `(8 * index) % N`. At 4,194,304 elements it reads **524,288 distinct positions** eight times each. The hash can collide as well and adds address arithmetic. The same number of requested words can therefore cover different amounts of source data.

The [raw rows for experiment 45](/assets/blog/gpu-memory-experiments-2026-12-12/data/45_cross_gpu_reproducibility.json) include the seed and checksums. For example, the larger hashed case returned `1449648733007028410` each time. That gives me a concrete value to check on a second GPU. So far this evidence covers one GPU and one driver.

The [summary table](/assets/blog/gpu-memory-experiments-2026-12-12/data/summary.csv) and [provenance manifest](/assets/blog/gpu-memory-experiments-2026-12-12/data/manifest.json) cover the December evidence set. The layout reversal in 43 is the result I want to follow up. How much can I change the timing just by changing which lane reads which address, while still visiting every word exactly once?

[Next: pointer chains, block order, and image fetches](/blog/gpu-memory-experiments-46-48-pointer-chains-and-memory-locality/)
