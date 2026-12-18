---
title: "GPU memory experiments, part 6: alignment, heaps, and shared memory"
date: 2026-10-23
last_modified_at: 2026-12-12
og_image: /assets/blog/gpu-memory-experiments-2026-12-12/charts/warp_level_coalescing_alignment_median_gpu_ms.png
og_image_alt: "Contiguous shifted-source timings for six offsets"
tags: [gpu, memory, vulkan, experiments]
excerpt: "Four Vulkan studies separate contiguous offsets, access permutations, staging costs, and shared-memory stride from the hardware mechanisms their names suggest."
---

**Part 6 of 11.** [Series overview](/blog/gpu-memory-experiments-series/) · [Previous: reduction, scan, and compaction](/blog/gpu-memory-experiments-21-25-reduction-scan-and-compaction/) · [Next: subgroups, transpose, and radix sort](/blog/gpu-memory-experiments-30-34-subgroups-transpose-and-radix-sort/)

A device-local kernel took 0.028576 ms. I could have stopped there and recommended staging. By the time I included the copies, the direct path was faster. Running the kernel just twice on the same buffers changed the answer again.

That result sits alongside three other ways to change memory access. I shift a contiguous source, permute a gather and change the spacing between words in shared memory. The controls matter because each of those experiments can produce a number called GB/s.

For this part of the December evidence set, experiments 26 and 28 ran on **12 December 2026** and 27 and 29 on **8 November 2026**. Both collections used a GeForce RTX 2080 SUPER, NVIDIA driver 610.88 and Vulkan 1.4.341. Each experiment had a **32 MiB total scratch budget**.

I recomputed each median from five timed samples after two warmups. All 130 timed rows passed their output checks. Vulkan validation layers were off. Experiments 26, 27 and 29 time a single dispatch and the dependency for host visibility. Experiment 28 separates the GPU stages from the wall clock.

## 26. Move the base and keep the lanes contiguous

Every invocation reads one unsigned 32-bit word, applies the same integer transform and writes one word to a contiguous destination. I move the starting source address by up to 64 bytes. Sixteen extra words at the end of the source keep every shifted range valid.

The workgroup size stays at 256 and each case processes 4,194,048 elements. The offset selects a different slice of the deterministic source. After every iteration I check the input and each expected output for that offset.

| Source offset | Median GPU ms | Useful GB/s | Bandwidth change |
|---:|---:|---:|---:|
| 0 bytes | 1.499296 | 22.378759 | 0.000% |
| 4 bytes | 1.504192 | 22.305918 | −0.325% |
| 8 bytes | 1.503424 | 22.317313 | −0.275% |
| 16 bytes | 1.504960 | 22.294535 | −0.376% |
| 32 bytes | 1.503296 | 22.319213 | −0.266% |
| 64 bytes | 1.503040 | 22.323015 | −0.249% |

The numerator stays at eight useful bytes per output. I divide each median rate by the unshifted rate, subtract one and multiply by 100. A negative change means lower bandwidth. Even the largest drop here was below 0.4%, and the sample ranges overlap the unshifted case.

All six offsets preserve four-byte alignment. This tests where a contiguous run of words starts. It leaves access width and destination alignment fixed. A 32-lane grouping in the notes helps describe the pattern, but Vulkan devices can use other subgroup sizes. I would need transaction counters to connect a small change in time to additional memory requests.

![Contiguous shifted-source timings for six offsets](/assets/blog/gpu-memory-experiments-2026-12-12/charts/warp_level_coalescing_alignment_median_gpu_ms.png)

[Experiment 26 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/26_warp_level_coalescing_alignment.json).

## 27. Visit the same words in a different order

Even the sequential shader reads an index buffer. I fill it with the identity permutation, a shuffle of whole 32-element blocks or a shuffle of individual elements. Each permutation visits the same 2,796,032 source words once. Each invocation loads an index, reads the selected source value and stores a transformed output at its own position.

That makes the requested payload twelve bytes per invocation. The source alone occupies **11,184,128 bytes**. The index and output buffers account for another two spans of that size. The CPU checks all three buffers against the selected permutation and transform.

| Source order | Median GPU ms |
|---|---:|
| Sequential | 1.731520 |
| Shuffled blocks, consecutive within each block | 1.725664 |
| Fully shuffled | 10.061312 |

The fully shuffled gather took **5.81×** as long as the sequential one. Keeping each block intact brought the median back within 0.006 ms of sequential, even with the blocks out of order.

If I could cheaply group nearby accesses without putting the entire stream in order, I'd try that first. This run still mixes several effects, including how neighboring requests combine and how the cache serves them. The index for the next invocation is independent, so there's no dependent pointer chase here. Experiment 47 in this series takes the block ordering and within-block ordering apart.

[Experiment 27 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/27_cache_thrashing_random_vs_sequential.json).

## 28. How many uses pay for a copy?

The direct shader reads and writes host-visible buffers. The staged version uploads once, runs the same transform on device-local buffers and reads back once. I repeat the kernel `K` times on **both** paths. Each dispatch reads the same input and overwrites the same output, with a write dependency between consecutive dispatches.

I kept the single-kernel case in the comparison. It turns out to be the only measured point at which the staged GPU path took longer.

| Kernels per group | Direct GPU ms | Staged GPU ms | Staged / direct |
|---:|---:|---:|---:|
| 1 | 0.508032 | 0.884704 | 1.741 |
| 2 | 1.010912 | 0.918304 | 0.908 |
| 4 | 2.014784 | 0.976096 | 0.484 |
| 16 | 8.041312 | 1.321792 | 0.164 |
| 64 | 33.032672 | 2.708192 | 0.082 |

Those times cover the **whole group**. For one staged kernel, median upload took 0.427424 ms, dispatch 0.028576 ms and readback 0.428896 ms. I sum the three timestamp intervals within each iteration and take the median of those sums. Adding the three stage medians can give a different result.

For 64 uses, the staged path averaged about 0.0423 ms per kernel when I divided its median group time by 64. The GB/s figure credits each repetition with an input and output word. Repeated access can reuse cached data, so I wouldn't take that rate as a measurement of bus traffic.

![GPU time per kernel across matched direct and staged groups, including a single use](/assets/blog/gpu-memory-experiments-2026-12-12/charts/heap_placement_reuse_amortization.png)

### What stayed allocated

At 1,398,016 elements each buffer spans 5,592,064 bytes. The two direct buffers, two staging buffers and two device buffers stay allocated together. That's **33,552,384 bytes of live payload** against a 33,554,432-byte budget. Direct access uses two buffers during the run and staging uses four. The budget counts payload and the export records allocation size separately.

The host and staging buffers used memory type 3 on heap 1 with flags 6, host-visible and host-coherent. The device buffers used type 1 on heap 0 with flags 1, device-local. Other devices can combine host visibility and device locality. The selected properties tell me which allocations I got, while physical residency remains unmeasured.

### What the checks can prove

I change every input word with an iteration counter, including during warmup, and give matched direct and staged runs the same sequence. Before each iteration the host destination gets the complement of the expected output. That makes a skipped kernel returning the preceding iteration's result detectable. Within one group all kernels write the same values. Checking the final output alone can't prove every identical repetition ran.

CPU filling, validation and submission gaps sit outside the GPU sum. They are in the harness wall clock. At two kernels the wall-clock medians were **240.027 ms direct and 241.065 ms staged**, even though staging led on GPU time. I'd keep the GPU crossover as a reason to test reuse in a real workload and measure that workload's own CPU preparation and transfer schedule.

[Experiment 28 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/28_device_local_vs_host_visible_heap_placement.json).

## 29. One extra word of shared-memory spacing

A workgroup publishes 256 input values at a chosen stride in shared memory. Each lane then runs sixteen accumulator updates, starting with its own lane and reading successive logical neighbors with wraparound. The CPU reproduces those updates and checks all 4,194,304 outputs.

The shader declares `256 × 33` unsigned words, **33,792 bytes per workgroup**, at every stride. The active span in the row notes changes, but a smaller stride leaves the declaration intact. I check the device limit against the full declaration.

| Stride in words | Median GPU ms |
|---:|---:|
| 1 | 1.486336 |
| 2 | 1.486656 |
| 4 | 1.486880 |
| 8 | 1.487360 |
| 16 | 1.493632 |
| 32 | 1.911008 |
| 33, padded | 1.486496 |

Stride 32 took **28.6% longer** than stride one. Moving to 33 recovered almost the entire difference. That makes padding worth trying for a tile with this access pattern. The shader changes address spacing and we time the result. To attribute the difference to bank conflicts I would also inspect the generated instructions and hardware counters.

![Shared-memory stride and padded-layout timings](/assets/blog/gpu-memory-experiments-2026-12-12/charts/bank_conflict_gpu_ms.png)

[Experiment 29 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/29_shared_memory_bank_conflict_study.json).

[Summary CSV](/assets/blog/gpu-memory-experiments-2026-12-12/data/summary.csv) · [Evidence manifest and hashes](/assets/blog/gpu-memory-experiments-2026-12-12/data/manifest.json) · [Project repository](https://github.com/semihguresci/gpu-memory-access-benchmark)

[Next: subgroups, transpose, and radix sort](/blog/gpu-memory-experiments-30-34-subgroups-transpose-and-radix-sort/).
