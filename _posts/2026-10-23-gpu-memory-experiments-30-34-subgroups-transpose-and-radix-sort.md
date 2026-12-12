---
title: "GPU memory experiments, part 7: subgroups, transpose, and radix sort"
date: 2026-10-23
last_modified_at: 2026-12-12
og_image: /assets/blog/gpu-memory-experiments-2026-12-12/charts/subgroup_scan_gpu_ms.png
og_image_alt: "Block-local scan time by items per invocation"
tags: [gpu, memory, vulkan, experiments]
excerpt: "Portable subgroup indexing, block-local primitives, tiled transpose, and the cost of a complete GPU radix sort."
---

**Part 7 of 10.** [Series overview](/blog/gpu-memory-experiments-series/) · [Previous: alignment, heaps, and shared memory](/blog/gpu-memory-experiments-26-29-alignment-heaps-and-shared-memory/) · [Next: occupancy and rendering data](/blog/gpu-memory-experiments-35-39-occupancy-and-rendering-data/)

A prefix sum can pass every check inside a workgroup and still be the wrong primitive for a global draw list. The first element of the next block needs to know what happened in all the preceding blocks. That distinction is easy to lose when two charts both say “scan.”

I came back to the reduction, scan and compaction experiments to see what subgroup operations could do inside a workgroup. Then I used transpose and radix sort to look at the costs of rearranging an entire data set.

These results in the December evidence set come from **8 November 2026**, on a GeForce RTX 2080 SUPER with NVIDIA driver 610.88 and Vulkan 1.4.341. The total scratch budget was **32 MiB for experiments 30–33 and 128 MiB for experiment 34**. Each case had two warmups and five timed samples. All 170 timed rows passed their output checks with Vulkan validation layers off.

I report median GPU time including the dependency for host visibility. CPU reference checks are outside the timestamps. Each sample in experiments 30–33 covers one dispatch. In experiment 34 it covers a complete sort.

## 30. How much does a subgroup save in a reduction?

The shared tree combines 256 inputs in a workgroup array with barriers between levels. The hybrid shader calls `subgroupAdd` and elects one invocation to write each subgroup's partial sum. After a barrier, one invocation adds the partials. Both shaders finish with one global atomic add per workgroup. The CPU checks the final sum after each sample.

The hybrid uses `gl_NumSubgroups` and reserves space for up to 256 partials. The device reported a subgroup size of 32. Using the actual count keeps the loop valid when a device uses another subgroup width or has a partial subgroup.

| Input elements | Shared tree GPU ms | Subgroup hybrid GPU ms |
|---:|---:|---:|
| 655,360 | 0.254336 | 0.257088 |
| 2,621,440 | 0.857184 | 0.874016 |

The shared tree had the lower median at both sizes, with a gap of about 2% at the larger one. The hybrid samples at that size ranged from **0.845760 to 2.456896 ms**. I wouldn't choose between them from those five samples alone.

The hybrid still pays for writing partials, combining them serially and updating the global result. The reported bandwidth credits the input words alone. It doesn't tell me how much time any one of those steps consumed.

[Experiment 30 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/30_subgroup_reduction_variants.json).

## 31. Whose order does the scan follow?

For a sum, I can combine integer partials in any order. For an inclusive scan, the prefix at position 17 must include exactly the inputs at positions 0 through 17 of that block.

I don't assume the order of local invocation IDs matches the order of lanes within subgroups. The subgroup shader counts active lanes, computes each subgroup's starting offset and adds a lane's rank among active lanes. It uses that dense position to fetch inputs and write outputs. This also handles partial subgroups. The setup and its barriers are timed.

Both shaders start a new inclusive scan at every block boundary, and the CPU resets its reference sum there too. Increasing the items per invocation changes those boundaries. At 4,194,304 elements and 256 invocations per workgroup I measured the following medians.

| Items per invocation | Elements per block | Shared scan GPU ms | Subgroup scan GPU ms |
|---:|---:|---:|---:|
| 1 | 256 | 1.501568 | 1.501152 |
| 4 | 1,024 | 109.249824 | 109.099584 |
| 8 | 2,048 | 36.124576 | 36.118208 |

![Block-local scan time by items per invocation](/assets/blog/gpu-memory-experiments-2026-12-12/charts/subgroup_scan_gpu_ms.png)

The two implementations track each other closely at every matched block size. The surprising result is the jump to four items. Even the quickest four-item subgroup sample took 108.770912 ms. The slowest eight-item sample took 37.571648 ms.

Each invocation gets a consecutive run of elements, so changing that run length also changes the distance between neighboring invocations' first accesses. I would inspect the generated loads and stores alongside the per-invocation state. The timings alone can't separate those effects. A full-array scan like [experiment 22](/blog/gpu-memory-experiments-21-25-reduction-scan-and-compaction/) also has to carry block totals forward.

[Experiment 31 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/31_subgroup_scan_variants.json).

## 32. What order does the next pass need?

Each block of 256 inputs owns a fixed segment of 256 output slots and writes one survivor count. Unused slots at the end of each segment must stay untouched. To turn those segments into one contiguous stream I would still need to compute global offsets and move the survivors.

A shared atomic counter lets each survivor claim the next slot in an unspecified order. The other shader uses a subgroup ballot to rank the survivors in the logical order from experiment 31. I check every block count, survivor and untouched tail in both paths. I also check the exact sequence in the stable ballot path.

The run covered **2,796,032 input positions in 10,922 blocks**.

| Keep target | Survivors | Shared atomic GPU ms | Stable ballot GPU ms |
|---:|---:|---:|---:|
| 5% | 139,872 | 0.547392 | 0.656640 |
| 25% | 698,618 | 0.831904 | 0.861024 |
| 50% | 1,396,639 | 0.882016 | 0.930080 |
| 75% | 2,096,956 | 0.934816 | 1.004608 |
| 95% | 2,656,017 | 1.024288 | 1.104256 |

Shared atomic append had the lower median at every keep ratio. I'd consider it for a consumer that accepts any order inside a block. If the consumer relies on a previous sort, the ballot path provides a guarantee I'd otherwise have to recover.

The predicate uses the input position. Only survivors read their source values, so the shader payload is `4 × (2V + B)` bytes for `V` survivors and `B` blocks. At 5% that gives **1,162,664 bytes** for survivor loads, stores and block counts. Shared atomics and other on-chip work fall outside this estimate.

[Experiment 32 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/32_subgroup_stream_compaction_variants.json).

## 33. Reading rows and writing columns

I used a 2,048 × 2,048 matrix to compare three transpose implementations. A row-major copy with the same value transform supplies a reference for contiguous reads and writes. The CPU checks every destination against the corresponding copy or transpose result.

The naive transpose reads along one dimension and writes along the other. The tiled path loads a 16 × 16 region into shared memory, synchronizes, then exchanges the local coordinates when reading it back. That gives neighboring invocations a way to make consecutive global accesses on both sides. A padded version adds one word to every shared row.

| Operation | Shared tile bytes | Median GPU ms |
|---|---:|---:|
| Row-major copy | 0 | 1.867776 |
| Naive transpose | 0 | 3.182144 |
| Tiled transpose | 1,024 | 1.847808 |
| Padded tiled transpose | 1,088 | 1.849824 |

![Copy and transpose timings](/assets/blog/gpu-memory-experiments-2026-12-12/charts/transpose_gpu_ms.png)

The naive transpose took **1.72×** as long as the plain tiled version. Padding changed the tiled median by just 0.002016 ms. Both tiled paths landed close to the copy reference.

In [experiment 29](/blog/gpu-memory-experiments-26-29-alignment-heaps-and-shared-memory/) the interesting change was a stride of 32 words to 33. Here the shared row grows from 16 to 17. I would keep the simpler tile for this matrix and test the actual pitch and edge tiles before extending that choice to a renderer.

[Experiment 33 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/33_two_dimensional_locality_transpose_study.json).

## 34. Twelve dispatches or twenty-four for a complete sort?

Each pass of this least-significant-digit radix sort counts keys by digit, computes bucket offsets and scatters keys. The scatter must preserve the order established by earlier passes. For equal digits, it counts preceding blocks and then preceding invocations in the same block. That gives each key a stable destination.

With four-bit digits the shader has 16 buckets and needs eight passes, or **24 dispatches**. With eight-bit digits it has 256 buckets and needs four passes, or **12 dispatches**. I check every final unsigned 32-bit key against a CPU sort. There is no associated payload here to distinguish two identical keys.

| Keys | Four-bit sort GPU ms | Eight-bit sort GPU ms |
|---:|---:|---:|
| 262,144 | 3.387904 | 10.565696 |
| 524,288 | 8.912544 | 26.833216 |
| 1,048,576 | 18.427104 | 54.436960 |
| 2,097,152 | 44.908832 | 140.202432 |
| 4,194,304 | 91.081216 | 240.314720 |

![Complete radix-sort timings](/assets/blog/gpu-memory-experiments-2026-12-12/charts/radix_sort_gpu_ms.png)

The four-bit path finished first at every size. At 4,194,304 keys it sorted **46.05 million keys/s**, compared with **17.45 million keys/s** for eight-bit digits. Each key gets counted once per completed sort.

At the same size the four-bit path actually has the larger modeled global byte count, 696,254,976 versus 536,875,008 bytes. The model includes histogram and prefix accesses as well as key reads and writes. A wider digit also makes each per-block histogram larger, and the prefix stage walks the blocks for each active digit. To find out where the extra time went I would put timestamps around those stages individually.

[Experiment 34 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/34_radix_sort_gpu.json).

The choice I keep coming back to is where the result will go. A block-local prefix can be a useful intermediate, an unordered list can feed a counter and a stable scatter can preserve an earlier sort pass. Each one needs its own correctness check before the timing is useful.

[Summary CSV](/assets/blog/gpu-memory-experiments-2026-12-12/data/summary.csv) · [Evidence manifest and hashes](/assets/blog/gpu-memory-experiments-2026-12-12/data/manifest.json) · [Project repository](https://github.com/semihguresci/gpu-memory-access-benchmark)

[Next: occupancy and rendering data](/blog/gpu-memory-experiments-35-39-occupancy-and-rendering-data/).
