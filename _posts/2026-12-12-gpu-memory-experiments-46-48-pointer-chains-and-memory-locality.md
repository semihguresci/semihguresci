---
title: "GPU memory experiments, part 10: pointer chains, block order, and image fetches"
date: 2026-12-12
category: "GPU performance"
og_image: /assets/blog/gpu-memory-experiments-2026-12-12/charts/block_reorder_factorial_effects_by_width.png
og_image_alt: "GPU time ratios for changing lane mapping and block order across five block widths"
tags: [gpu, memory, vulkan, experiments]
excerpt: "Experiments 46–48 separate three choices that often travel together in a shader. Which load depends on the last one? Which addresses do neighboring lanes request? How is the data stored?"
---

**Part 10 of 11.** [Series overview](/blog/gpu-memory-experiments-series/) · [Previous: queues, fusion, and reproducibility](/blog/gpu-memory-experiments-40-45-queues-fusion-and-reproducibility/) · [Next article on vector addition through neural network inference](/blog/gpu-memory-experiments-49-55-byte-count/)

I can make a buffer walk slower by scrambling the addresses. That leaves a surprisingly hard question for the next optimization. Should I give each invocation more independent work, rearrange the data that neighboring lanes read, or move the data into an image?

In experiments 46–48 I changed those decisions separately. The most useful result came from a block of 1,024 words. Shuffling whole blocks barely moved the median time. Spreading neighboring lanes across each block added about **43%**. Every source word was still read exactly once.

I ran these tests on an RTX 2080 SUPER with NVIDIA driver 610.88 and Vulkan 1.4.341. The tables show medians of five timed dispatches after two warmups per case, with validation layers disabled during collection. Uploads, output preparation and CPU checks sit outside the measured dispatch. The scratch budgets were 32 MiB for experiment 46 and 128 MiB each for 47 and 48. All 860 timed rows passed their output checks.

## 46. How much does an independent chain buy?

Imagine following a list of indices with `index = table[index]`. I can calculate the address of the first word immediately. Each later address depends on the previous load. With two lists I can issue a request for the second list while waiting for the first.

I kept the total at 64 table requests per invocation. Each chain starts from a permutation of the invocation IDs, so neighboring lanes start at scattered addresses even in the one-chain case. All chains contribute to the value checked by the CPU.

At **2,097,152 invocations**, each dispatch requested **134,217,728 table loads** from an 8 MiB table.

| Chains | Initial loads | Dependent loads | Median GPU ms | Aggregate ns per request |
|---:|---:|---:|---:|---:|
| 1 | 1 | 63 | 21.836864 | 0.162697 |
| 2 | 2 | 62 | 22.312704 | 0.166243 |
| 4 | 4 | 60 | 22.330656 | 0.166376 |
| 8 | 8 | 56 | 22.208160 | 0.165464 |
| 16 | 16 | 48 | 22.878752 | 0.170460 |

That fraction of a nanosecond deserves an explanation. I divided the time for the whole dispatch by the number of requests across **all** invocations. Many invocations run concurrently. A dependent load in one invocation can take much longer than the interval between completions across the GPU.

![Aggregate nanoseconds per requested table load for one to sixteen chains at four table sizes](/assets/blog/gpu-memory-experiments-2026-12-12/charts/dependent_load_latency_ns_per_load_vs_size.png)

At this size, none of the extra chains reduced the median. Chain count also changes the number of live indices, the work to initialize them and the final combination of their results. Before restructuring a traversal kernel, I would inspect its compiled register use and time the full traversal with its actual distribution of path lengths.

[Download experiment 46 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/46_dependent_load_latency.json)

## 47. Shuffle the blocks or spread the lanes?

A random gather can change both which words are read and how often the same word appears. For this test I wanted to take that ambiguity away. Each mapping visits every source word once and writes a contiguous output. Even the sequential version reads an entry from a block lookup table. Its table simply maps each block to itself.

I varied the block order and the **bits of the index inside each block**. For a 1,024-word block, reversing the ten index bits maps positions 0, 1, 2 and 3 to 0, 512, 256 and 768. A subgroup of 32 lanes now requests words spread across a much larger region. Reversing the bits only within a 32-word block would have handed the same set of words to the subgroup in a different order.

Here are the four combinations at **3,354,624 words** after an untimed priming dispatch. Each column holds the block width fixed.

| Block order | Index within block | 64 words, ms | 1,024 words, ms |
|---|---|---:|---:|
| Sequential | Ordered | 0.109504 | 0.104288 |
| Shuffled | Ordered | 0.114816 | 0.103488 |
| Sequential | Bit-reversed | 0.109920 | 0.148672 |
| Shuffled | Bit-reversed | 0.115552 | 0.146592 |

At 64 words, bit reversal with sequential blocks changed the median by **0.4%**. At 1,024 words, the same comparison gave **42.6%**. With ordered indices at that larger width, the shuffled and sequential medians were within 1% of each other.

![Effect of bit reversal, block shuffling and their combination as block width increases](/assets/blog/gpu-memory-experiments-2026-12-12/charts/block_reorder_factorial_effects_by_width.png)

I also replaced the prime with a sweep through a separate 64 MiB buffer at the smallest and largest widths. The 1,024-word sequential comparison then measured **0.103744 ms** ordered and **0.148064 ms** bit-reversed. Both preparations include an output reset before timing. A sweep changes cache state, but it cannot certify that the source is cold. Hardware counters would be needed to say how many transactions the GPU actually issued.

[Download experiment 47 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/47_block_reorder_factorial.json)

## 48. When does a two-dimensional representation matter?

For an image-space pass I often need a few neighbors of the current pixel. I stored the same unsigned integer grid four ways and asked every invocation to fetch four values, mix them and write one result. In one mode it reads a 2 × 2 neighborhood clamped at the edges. In the other, hashes generate four scattered coordinates. Within a column of the table, all representations use the same coordinates.

The two image paths use `R32_UINT` with exact integer fetches. The largest grid was **1,024 × 4,681**, or **4,793,344 values**.

| Representation | 2 × 2 neighborhood, ms | Scattered coordinates, ms |
|---|---:|---:|
| Row-major buffer | 0.156960 | 6.114592 |
| Column-major buffer | 0.986112 | 6.027936 |
| Storage image | 0.181152 | 5.934112 |
| Sampled image | 0.181760 | 6.190048 |

Consecutive invocation IDs advance along a row. In the column-major buffer a one-column step jumps 4,681 words. That path took **6.28 times** the row-major time for the neighborhood. In the scattered case all four medians fell between **5.93 and 6.20 ms**. Switching representation made a much smaller relative difference there.

![Neighborhood fetch times relative to the row-major buffer for five grid sizes](/assets/blog/gpu-memory-experiments-2026-12-12/charts/buffer_vs_image_representation_ratios_neighborhood.png)

Changing from neighborhoods to scatter adds coordinate hashing and changes reuse as well as locality. To choose a resource for a real pass, I would read **down one column** and then budget for upload and layout transitions separately. A pass that consumes an image already produced by the renderer has a different starting cost from one that must first convert a buffer.

[Download experiment 48 raw rows](/assets/blog/gpu-memory-experiments-2026-12-12/data/48_buffer_vs_image_representation.json)

## The change I would try first

For a shader with a regular grid, I would first write down the addresses requested by adjacent lanes for a single instruction. Experiment 47 shows how much that mapping can matter even when the complete set of source words stays fixed. Experiment 48 gives me a reason to check whether the dispatch follows the fast axis of the data before changing resource types. For a genuinely dependent traversal, I would keep the request count visible while testing extra chains.

The [case medians](/assets/blog/gpu-memory-experiments-2026-12-12/data/summary.csv) and [file manifest](/assets/blog/gpu-memory-experiments-2026-12-12/data/manifest.json) cover experiments 01–48. The [measured implementation](https://github.com/semihguresci/gpu-memory-access-benchmark/tree/ae3621eacc55bb1da92d7bd515a30bba34032962) includes the shaders and CPU checks for all three experiments.

[Back to the series overview](/blog/gpu-memory-experiments-series/)
