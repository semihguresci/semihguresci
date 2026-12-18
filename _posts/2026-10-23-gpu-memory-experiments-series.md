---
title: "GPU memory experiments: a guide to 55 Vulkan studies"
date: 2026-10-23
last_modified_at: 2026-12-18
tags: [gpu, memory, vulkan, experiments]
excerpt: "Eleven articles on GPU memory access, from the cost of a dispatch to particle simulation and neural network inference. Includes raw measurements for all 55 experiments."
featured: true
category: "GPU performance"
---

When a particle update runs faster after I split a structure into arrays, I want to know what else changed. Did both kernels still read and write the same fields? Where did the buffers live? Would the next pass need to put the record back together?

I built a [Vulkan compute benchmark](https://github.com/semihguresci/gpu-memory-access-benchmark) to make those questions testable. Each article starts with a choice I might make in a renderer, shows the GPU timings and explains which assumptions survived the comparison.

**Updated 12 December 2026.** I revisited the first 45 studies and added [three experiments on pointer chains, block order and image fetches](/blog/gpu-memory-experiments-46-48-pointer-chains-and-memory-locality/). I also corrected several comparisons. If you have an older copy of the results, the [original October manifest](/assets/blog/gpu-memory-experiments-2026-10-23/data/manifest.json) still identifies that collection.

**18 December 2026.** [Part 11](/blog/gpu-memory-experiments-49-55-byte-count/) walks through the shaders and CPU checks for experiments 49–55. The separate [dataset scaling study](/blog/gpu-memory-experiments-49-55-dataset-scaling/) compares twelve workloads and includes the cost of rearranging and transferring data.

## Where to start

If you're deciding how to lay out particle data, start with [part 2](/blog/gpu-memory-experiments-06-10-layout-padding-and-precision/). If the question is whether a copy to device-local memory pays for itself, [part 6](/blog/gpu-memory-experiments-26-29-alignment-heaps-and-shared-memory/) measures that crossover. For a shader with scattered reads, [part 10](/blog/gpu-memory-experiments-46-48-pointer-chains-and-memory-locality/) shows how to change the grouping of requests while visiting the same words.

| Part | Experiments | Main question |
| --- | --- | --- |
| [1. Dispatch and measurement](/blog/gpu-memory-experiments-01-05-dispatch-and-measurement/) | 01–05 | What does a timing interval include, and how does indexing affect it? |
| [2. Layout, padding, and precision](/blog/gpu-memory-experiments-06-10-layout-padding-and-precision/) | 06–10 | How do field organization, record stride, and representation change access? |
| [3. Access patterns and reuse](/blog/gpu-memory-experiments-11-15-access-patterns-and-reuse/) | 11–15 | What changes when accesses become strided, indirect, scattered, or repetitive? |
| [4. Tiling, registers, and barriers](/blog/gpu-memory-experiments-16-20-tiling-registers-and-barriers/) | 16–20 | When does local cooperation repay its work and synchronization costs? |
| [5. Reduction, scan, and compaction](/blog/gpu-memory-experiments-21-25-reduction-scan-and-compaction/) | 21–25 | How do communication patterns and ordering requirements shape a GPU primitive? |
| [6. Alignment, heaps, and shared memory](/blog/gpu-memory-experiments-26-29-alignment-heaps-and-shared-memory/) | 26–29 | How much does the placement and spacing of the same useful data matter? |
| [7. Subgroups, transpose, and radix sort](/blog/gpu-memory-experiments-30-34-subgroups-transpose-and-radix-sort/) | 30–34 | How do local primitives become portable building blocks for larger algorithms? |
| [8. Occupancy and rendering data](/blog/gpu-memory-experiments-35-39-occupancy-and-rendering-data/) | 35–39 | What do resource and rendering proxies actually establish? |
| [9. Queues, fusion, and reproducibility](/blog/gpu-memory-experiments-40-45-queues-fusion-and-reproducibility/) | 40–45 | Where do scheduling, stage boundaries, and repeated measurements enter the result? |
| [10. Pointer chains, block order, and image fetches](/blog/gpu-memory-experiments-46-48-pointer-chains-and-memory-locality/) | 46–48 | What changes when I vary dependencies, the addresses grouped into a subgroup, or the storage representation? |
| [11. From vector addition to neural network inference](/blog/gpu-memory-experiments-49-55-byte-count/) | 49–55 | Which inputs can neighboring invocations share, and when does it pay to rearrange them? |

## Three results I had to revisit

**A passing check can share the bug.** In experiment 10 the CPU packer turned small finite inputs into infinity, and the reference used the same packer. At the largest size the maximum absolute error against FP32 was 0.981464 in October. With corrected rounding it was **0.000728**. I checked the encoded bits of all 2,581,110 input values against an independent binary16 conversion. [Part 2 explains the two error measures](/blog/gpu-memory-experiments-06-10-layout-padding-and-precision/).

**A copy has a break-even point.** At 1,398,016 elements, staging data through device-local buffers took **1.741 times** the direct GPU time for one dispatch. With two dispatches per transfer pair the ratio was **0.908**. Both timings include the work each path needs on the GPU. Measuring only the kernel would have answered a different question.

![Median GPU time per kernel for direct access and staged access including upload and readback. The lines cross between one and two kernels.](/assets/blog/gpu-memory-experiments-2026-12-12/charts/heap_placement_reuse_amortization.png)

**Two strategies need the same work.** For the visibility test I now give both strategies the same entities and check the same visible IDs. For the work queue I preserve the cost of every task in order. Even a matching average can hide an expensive group of tasks that lands on adjacent lanes. [Part 8](/blog/gpu-memory-experiments-35-39-occupancy-and-rendering-data/) and [part 9](/blog/gpu-memory-experiments-40-45-queues-fusion-and-reproducibility/) show those controls.

## Read the measurements

**Experiments 49–55.** The [case medians](/assets/blog/gpu-memory-experiments-2026-12-18/data/summary.csv) cover 110 cases with three warmups and 20 timed samples each. All 2,200 timed samples passed the full output check. [Part 11](/blog/gpu-memory-experiments-49-55-byte-count/) links to the seven raw files.

### Experiments 01–48

The [summary CSV](/assets/blog/gpu-memory-experiments-2026-12-12/data/summary.csv) contains **1,227 cases**. Each groups five timed rows by experiment, variant, problem size and dispatch count. The [manifest](/assets/blog/gpu-memory-experiments-2026-12-12/data/manifest.json) lists the 48 raw JSON downloads, their measurement revisions and the SHA-256 hashes of the files and figures. Each experiment also has a direct download in its article.

| Setting | Value |
|---|---|
| GPU and driver | NVIDIA GeForce RTX 2080 SUPER, 610.88 |
| Vulkan device API | 1.4.341 |
| Samples | Two warmups, then five timed iterations per case |
| Scratch budget | 32 MiB by default in this collection, 64 MiB for 35, 128 MiB for 34, 47 and 48 |
| Output checks | 6,135 of 6,135 timed rows passed their configured checks |
| Validation layers | Disabled for timing. A separate synchronization-validation run covered all 48 experiments. |

The first 48 experiments combine two collections on the same GPU. Each experiment uses a single revision. I kept the original run dates and build information in the downloads.

| Measurement revision | Experiments | Timed rows |
|---|---|---:|
| `2026-12-12-benchmark-integrity` | 01, 05–11, 23–26, 28, 35, 38–40, 44, 46–48 | 4,265 |
| `2026-11-08-remaining-review-fixes` | 02–04, 12–22, 27, 29–34, 36–37, 41–43, 45 | 1,870 |

The 12 December runs used [commit ae3621e](https://github.com/semihguresci/gpu-memory-access-benchmark/tree/ae3621eacc55bb1da92d7bd515a30bba34032962) from a clean checkout. The November runs included uncommitted changes. Their raw exports record the binary, source-tree and shader hashes. The [validation record](https://github.com/semihguresci/gpu-memory-access-benchmark/blob/f67a3f397a03eead062d2748bfc684ecca78b74e/docs/experiment_integrity_fixes.md) explains the changes between revisions.

## What to compare

I read the **GPU interval** first. A dispatch time excludes CPU setup. A chain can include dependencies between dispatches. Experiment 28 adds the upload and readback times for the staged path, while experiment 35 times the compute work after staging. Those measurements serve different decisions.

Then I check **what was counted**. A radix sort processes one logical stream of keys even when it takes 24 dispatches. A storage layout can hold 64 useful bytes in a 112-byte record. Some GB/s columns count useful payload and others estimate shader requests, including eight bytes for a 32-bit atomic read-modify-write where specified. Physical traffic needs its own measurement.

Finally, I check the **working set**. The scratch setting covers the total live buffer payload. Different layouts and auxiliary buffers leave different amounts for useful data. I compare medians at matching logical counts, then look for the result to hold at other sizes.

Each case has five samples for experiments 01–48 or twenty for 49–55, all within a run on one GPU. For a shipping decision I would repeat the runs in different orders, measure the target device and include the pass that consumes the result.

[Start with dispatch and measurement](/blog/gpu-memory-experiments-01-05-dispatch-and-measurement/)
