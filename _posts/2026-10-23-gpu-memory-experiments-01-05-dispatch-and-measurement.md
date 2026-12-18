---
title: "GPU memory experiments, part 1: dispatch is part of the measurement"
date: 2026-10-23
last_modified_at: 2026-12-12
og_image: /assets/blog/gpu-memory-experiments-2026-12-12/charts/dispatch_basics_time_throughput.png
og_image_alt: "Dispatch time and useful throughput across sizes and repetition counts"
tags: [gpu, memory, vulkan, experiments]
excerpt: "An empty shader took longer than a contiguous write in one of my tests. Experiments 01–05 show why I keep dispatch counts, dependencies and useful bytes beside every timing."
---

**Part 1 of 11.** [Series overview](/blog/gpu-memory-experiments-series/) · [Previous: introduction](/blog/gpu-memory-experiments-series/) · [Next: layouts and precision](/blog/gpu-memory-experiments-06-10-layout-padding-and-precision/)

I wanted to know how much time a buffer write adds to an empty dispatch. Running both shaders and subtracting the medians seemed like a reasonable place to start. At the largest size in experiment 01, that calculation gave me a **negative** cost for writing almost eleven MiB.

That is a useful result for a benchmark to give me early. Before comparing layouts, I want to know which commands fall between the timestamps, which bytes count toward throughput and what the readback can prove.

For this December evidence set, I reran 01 and 05 on **12 December 2026** and used the **8 November 2026** runs for 02–04. All five used an NVIDIA GeForce RTX 2080 SUPER, driver 610.88, Vulkan 1.4.341 and a **32 MiB total scratch budget**. Each case had two warmups and five timed samples with Vulkan validation layers off. The output checks passed in all 3,735 timed rows.

I took medians within each variant, element count and dispatch count. Every table below uses **2,796,202 elements**, the largest count shared by these five experiments. The GPU interval covers the dispatch sequence and its recorded dependencies. Upload and readback have separate timings. GB/s counts useful bytes in decimal gigabytes per second.

## 01. What does an empty dispatch measure?

The write kernel stores `float(i)` at output index `i`. Both shaders launch groups of 64 invocations. The write checks the logical count before touching the rounded-up tail. After readback I check every logical output for the write and verify that the empty shader left the initial pattern intact.

| Shader | Dispatches per sample | Median GPU ms | Useful GB/s |
|---|---:|---:|---:|
| Contiguous write | 1 | 0.028672 | 390.095 |
| No-op | 1 | 0.047072 | 0 |
| Contiguous write | 4 | 0.185056 | 241.761 |
| No-op | 4 | 0.181696 | 0 |

Subtracting the single-dispatch medians gives **−0.018400 ms**. Look at the five write samples in collection order and the problem becomes clearer. They took 0.030528, 0.027776, 0.028672, 0.027616 and **0.047776 ms**. The last write alone took about as long as each of the five no-ops. These are separate runs, and the timestamps give me no explanation for the change.

The two paths bind the same resources and issue the same barriers. Four dispatches include three write-after-write dependencies, followed by a dependency for the readback. Only the write shader actually produces data those dependencies have to protect. I use the empty path to see how launch geometry and repetition affect a minimal kernel. Subtracting it cannot isolate the cost of a store.

![Dispatch time and useful throughput across sizes and repetition counts](/assets/blog/gpu-memory-experiments-2026-12-12/charts/dispatch_basics_time_throughput.png)

[Download experiment 01 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/01_dispatch_basics.json).

## 02. Sweep the workgroup size before changing the layout

I kept the same contiguous write, used a single dispatch and varied the number of invocations per workgroup. The no-op column is worth keeping alongside the writes here.

| Local size | Write median GPU ms | No-op median GPU ms |
|---:|---:|---:|
| 32 | 0.091200 | 0.090272 |
| 64 | 0.047776 | 0.046784 |
| 128 | 0.031424 | 0.025248 |
| 256 | 0.032320 | 0.015648 |
| 512 | 0.032160 | 0.015136 |
| 1,024 | 0.032064 | 0.016128 |

At 32 and 64 the two columns track closely. Going from 128 to 256 cuts the no-op time by almost ten microseconds while the write moves by less than one microsecond in the other direction. The four write medians from 128 through 1,024 all sit within a microsecond of each other.

That gives me a useful range to try on a more complicated kernel. The lowest write median here belongs to 128. Five samples and a single write per invocation give me little reason to choose it for a kernel with a different register footprint. I have no direct occupancy measurement in this sweep.

![Contiguous-write timing across local sizes](/assets/blog/gpu-memory-experiments-2026-12-12/charts/local_size_sweep_gpu_ms_vs_local_size.png)

[Download experiment 02 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/02_local_size_sweep.json).

## 03. The fastest rate and the shortest time

For the memory copy baseline I use device-local buffers, 256 invocations per workgroup and one dispatch. Here is why I keep the byte formula next to the time.

| Operation | Useful bytes per element | Median GPU ms | Useful GB/s |
|---|---:|---:|---:|
| Read | 4 | 0.041536 | 269.280 |
| Write | 4 | 0.032096 | 348.480 |
| Copy | 8 | 0.057056 | 392.064 |

Copy takes the longest and reports the highest rate. Each invocation moves a float in and a float out, so I count **22,369,616 useful bytes** for the copy. A write alone gets credit for half that amount.

I check every output for write and copy. The read shader loads through a volatile source and returns four probes from the start, roughly one third, roughly two thirds and the end. Those four small stores are outside the useful-byte count. A passing read check tells me about those positions only. None of the three rates measures physical DRAM traffic.

[Download experiment 03 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/03_memory_copy_baseline.json).

## 04. Give the copy a little work

For the sequential baseline, invocation `i` writes `source[i] + float(i & 7)` to `destination[i]`. The input and output buffers are separate. The addresses stay consecutive and the useful byte count remains eight per element per dispatch.

One dispatch took **0.055872 ms**, or **400.373 GB/s**. Four took **0.221568 ms**, or **403.842 GB/s**. The latter interval includes three dependencies between writes. It also uses the same buffers four times, which leaves open the possibility of reuse across dispatches.

There is a limit to what the full output check tells me here. Each dispatch writes the same answer to the same addresses. I can verify the final array after each timed sequence. I cannot recover four separate output histories from that array.

[Download experiment 04 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/04_sequential_indexing.json).

## 05. Change which invocation owns each element

I kept the transform from 04 and tried three ways to assign it. The direct path uses the global ID. The offset path shifts both addresses by 17 elements with wraparound. The grid-stride loop starts at the global ID and advances by the total number of launched invocations.

| Mapping | Workgroups per dispatch | 1 dispatch, median GPU ms | 4 dispatches, median GPU ms |
|---|---:|---:|---:|
| Direct | 10,923 | 0.053664 | 0.222816 |
| Offset | 10,923 | 0.054400 | 0.226688 |
| Grid-stride | 2,730 | 0.053568 | 0.224352 |

The offset has a small correctness trap. A shader that wraps by subtracting the count once needs a shift smaller than that count. I now pass `17 % count` and record both the requested and effective offsets. For 16 elements that moves each index by one. For 17 it gives the identity mapping. At the size in this table the effective shift is 17.

The direct and grid-stride medians differ by just **0.000096 ms** for one dispatch. Their five-sample ranges overlap, and direct has the lower median at four dispatches. I would be comfortable trying the loop where launching fewer groups helps. The group count and the control flow change together, so this tells me little about the cost of the loop instruction by itself.

[Download experiment 05 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/05_global_id_mapping_variants.json).

## What I carry into the layout tests

When I compare two kernels now, I first write down the work done by one invocation, how many times it runs and which result I can check. The [Vulkan synchronization chapter](https://docs.vulkan.org/spec/latest/chapters/synchronization.html) is where I check the dependencies between those operations.

The [summary CSV](/assets/blog/gpu-memory-experiments-2026-12-12/data/summary.csv) and [evidence manifest](/assets/blog/gpu-memory-experiments-2026-12-12/data/manifest.json) accompany the downloads. The manifest records hashes and run provenance. The November exports came from a working tree with local changes, so I use those snapshots for the numbers and the [benchmark repository](https://github.com/semihguresci/gpu-memory-access-benchmark) for implementation context.

[Continue to part 2 on layout, padding and precision](/blog/gpu-memory-experiments-06-10-layout-padding-and-precision/).
