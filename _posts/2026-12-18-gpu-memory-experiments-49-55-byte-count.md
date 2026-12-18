---
title: "GPU memory experiments, part 11 — from vector addition to neural network inference"
date: 2026-12-18
category: "GPU performance"
tags: [gpu, memory, vulkan, experiments]
og_image: /assets/blog/gpu-memory-experiments-2026-12-18/charts/52_convolution_reads_and_time.png
og_image_alt: "Staging the full image tile reduces estimated input reads from 2,304 to 324 per group while GPU time rises from 414 to 662 microseconds."
excerpt: "In experiments 49–55 I trace one output through each shader to see which loads I can share, which data I should move and how to check the result."
---

**Part 11 of 11.** [Series overview](/blog/gpu-memory-experiments-series/) · [Previous article on pointer chains, block order, and image fetches](/blog/gpu-memory-experiments-46-48-pointer-chains-and-memory-locality/)

If I give each GPU thread four pairs of numbers to add, I can launch a quarter as many threads. Will my shader finish any sooner? What happens if I go the other way and ask each thread to do sixteen multiply-adds with the same two inputs?

I started with two arrays because I can account for every byte in that example. I used the same approach for the other six experiments. Pick one output, trace the inputs that produce it, then look at what the thread next door needs. In Vulkan, one execution of the compute shader is an **invocation**. A **workgroup** is a set of invocations that can share memory and wait for one another.

I ran these tests on 18 December 2026 on an NVIDIA GeForce RTX 2080 SUPER with driver 610.88 and Vulkan 1.4.341. The tables show **median GPU time** over 20 measured iterations after three warmups per case. The total scratch budget was 256 MiB each for 49–52, 128 MiB each for 53 and 55, and 64 MiB for 54. Vulkan validation layers were off during collection.

The timestamps cover the dispatches and the dependencies between them. I kept uploads, output preparation, readback and CPU checks outside that interval. Before every run I filled each output word with the bitwise complement of its expected value. If an invocation skipped its write, the check would fail even if the previous run was correct. All **2,200 timed samples across 110 cases** matched the CPU reference bit for bit.

## 49. Vector addition — how many sums should one invocation compute?

I want to add two arrays of single-precision floats and write a third. The entire calculation for element `i` is `z[i] = x[i] + y[i]`. Each sum needs two four-byte inputs and one four-byte output.

In the scalar shader, invocation 3 handles element 3. In the `vec4` shader, invocation 3 handles elements 12 through 15. The workgroup still has 256 invocations, so a full group now produces 1,024 sums. For the same array length I need a quarter as many active invocations. I still have to read and write **12 bytes per sum**.

| Sums | Scalar, µs | Four per invocation, µs |
|---:|---:|---:|
| 65,536 | 3.808 | 3.808 |
| 1,048,576 | 30.592 | 31.200 |
| 8,388,604 | 233.072 | 248.800 |
| 16,776,960 | 468.688 | 494.320 |

The last count comes from the scalar dispatch limit I used, 65,535 groups of 256. At that size the useful payload is 201,323,520 bytes. Dividing by 468.688 µs gives **429.55 GB/s** for the scalar path. That rate counts the bytes the calculation needs. Measuring traffic at the memory chips would require hardware counters.

The wider version didn't finish sooner at any of these sizes. Changing the GLSL type also changes how much parallel work is available. I'd inspect the compiled instructions before drawing any conclusion about the width of the loads the GPU executed.

[Vector addition shader](https://github.com/semihguresci/gpu-memory-access-benchmark/blob/0afa2fdd9647695ab299c62225c61bec48f2e042/shaders/49_vector_addition/49_vector_add.glsl) · [Experiment 49 results](https://github.com/semihguresci/gpu-memory-access-benchmark/blob/0afa2fdd9647695ab299c62225c61bec48f2e042/experiments/49_vector_addition/results.md) · [Download experiment 49 raw rows](/assets/blog/gpu-memory-experiments-2026-12-18/data/49_vector_addition.json)

## 50. SAXPY — how much arithmetic fits between the loads and the store?

SAXPY scales one single-precision vector and adds another. I used `0.5 × x + y` and wrote the result to a separate buffer. That gives me the same two input reads and one output write as vector addition.

For the next test I kept both inputs in the invocation. I started with `v = x`, repeated `v = fma(0.5, v, y)`, and stored only the last value. Try it with `x = 0.75` and `y = 0.125`. The first update gives 0.5. The second gives 0.375. Each update needs the previous answer, and it reuses the original `y`.

Only one update computes ordinary SAXPY. The longer runs let me vary the number of arithmetic operations per requested byte. Counting a multiply and an add as two operations gives the following results for **16,776,960 outputs**.

| Updates | Operations per output | Scalar, µs | Four per invocation, µs |
|---:|---:|---:|---:|
| 1 | 2 | 473.584 | 495.632 |
| 4 | 8 | 471.728 | 494.464 |
| 16 | 32 | 472.176 | 494.880 |

Read across a row to compare the two ways of assigning work. Read down the scalar column and the medians are less than 2 µs apart. On these arrays, increasing the arithmetic sixteenfold barely changed elapsed time. The loop also lengthens the dependency chain, so I wouldn't use these timings to predict the cost of sixteen independent operations.

I checked the recurrence a different way on the CPU. Each step halves the distance from `v` to `2y`. After R steps the answer is `2y + (x − 2y) / 2^R`. The generated inputs make that calculation exact for all three step counts.

[SAXPY shader](https://github.com/semihguresci/gpu-memory-access-benchmark/blob/0afa2fdd9647695ab299c62225c61bec48f2e042/shaders/50_saxpy/50_saxpy.glsl) · [CPU check](https://github.com/semihguresci/gpu-memory-access-benchmark/blob/0afa2fdd9647695ab299c62225c61bec48f2e042/src/experiments/saxpy_experiment.cpp) · [Experiment 50 results](https://github.com/semihguresci/gpu-memory-access-benchmark/blob/0afa2fdd9647695ab299c62225c61bec48f2e042/experiments/50_saxpy/results.md) · [Download experiment 50 raw rows](/assets/blog/gpu-memory-experiments-2026-12-18/data/50_saxpy.json)

## 51. Matrix multiplication — which input should the group share?

To calculate one entry of `C = A × B`, I take a row of A and a column of B, multiply corresponding values and add up the products. Each invocation computes one entry. A 16 × 16 workgroup produces a square of 256 entries, called a tile. I kept the length of every dot product at 128.

Pick the first four invocations across the top row of the top-left tile. On the first multiply they all need element 0 of A. They need elements 0, 1, 2 and 3 of B. Move down one output row and the A index advances by 128, while those B indices stay the same.

![For the first multiply, indices in A repeat across each output row, while indices in B run from 0 to 3 across every row.](/assets/blog/gpu-memory-experiments-2026-12-18/charts/matmul_reuse.png)

**Figure 1.** The first 4 × 4 outputs at k = 0. Each square shows the input index used by the invocation at that output position.

In a full tile each input value has 16 consumers. I can have one invocation fetch it into shared memory and let the others read it there. The group processes eight blocks of 16 terms. It waits after loading each block and again before overwriting it, skipping the last overwrite barrier. That gives **15 workgroup barriers** for any of the tiled versions.

| Shared input | Shared bytes per group | Estimated buffer bytes per output | GPU µs for 4,096 × 4,096 outputs |
|---|---:|---:|---:|
| Neither | 0 | 1,028 | 5,407.008 |
| A only | 1,024 | 548 | 3,403.664 |
| B only | 1,024 | 548 | 5,861.792 |
| Both | 2,048 | 68 | 3,484.800 |

Sharing one operand brings its average buffer reads per output down from 128 to eight. Add 128 reads for the other operand and one write. At four bytes each that's **548 bytes** either way.

Sharing B alone took **72% longer** than sharing A alone. Look again at the diagram. Sharing A leaves consecutive B reads in the inner loop. Sharing B leaves a row of invocations asking for the same A address. Counting source-level requests loses that distinction. I can't tell from the timestamps how the hardware served those reads.

I'd test A alone and both matrices at the shapes my application uses. At 64 × 64 outputs, sharing both took 6.432 µs against 7.744 µs for A alone. At 4,096 × 4,096 the order reversed.

[Matrix multiplication shader](https://github.com/semihguresci/gpu-memory-access-benchmark/blob/0afa2fdd9647695ab299c62225c61bec48f2e042/shaders/51_matrix_multiplication/51_matmul.glsl) · [Experiment 51 results](https://github.com/semihguresci/gpu-memory-access-benchmark/blob/0afa2fdd9647695ab299c62225c61bec48f2e042/experiments/51_matrix_multiplication/results.md) · [Download experiment 51 raw rows](/assets/blog/gpu-memory-experiments-2026-12-18/data/51_matrix_multiplication.json)

## 52. Convolution — who loads the pixels outside a tile?

For a 3 × 3 convolution, I center a filter over one output pixel, multiply each of the nine input pixels by its coefficient and add the nine products. At an image edge, any sample that falls outside the image takes the nearest edge value. I chose an asymmetric filter so that reversing it by mistake changes the answer. The CPU walks the pixels in row order and reverses the coefficients. The shader walks the coefficients in order and subtracts each offset from the pixel coordinates.

Two horizontally adjacent outputs share six input pixels. I tried three ways to fetch the neighborhood for a 16 × 16 group.

- **Direct.** Each invocation reads all nine pixels. A full group makes 256 × 9 = 2,304 input reads.
- **Interior tile.** Each invocation loads one pixel into shared memory. The 56 edge positions outside the corners each need three more reads from the input buffer. The four corners need five each. That adds 56 × 3 + 4 × 5 = 188 reads to the original 256.
- **Tile with halo.** A one-pixel border around the tile covers every neighbor. The group loads an 18 × 18 square. The first 68 invocations each load a second pixel.

| Input strategy | Buffer reads per full group | Shared bytes per group | GPU µs for 4,096 × 4,096 pixels |
|---|---:|---:|---:|
| Direct | 2,304 | 0 | 414.432 |
| Interior tile | 444 | 1,024 | 640.192 |
| Tile with halo | 324 | 1,296 | 661.808 |

![Loading the full halo cuts estimated input reads per group from 2,304 to 324 while GPU time rises from 414 to 662 microseconds.](/assets/blog/gpu-memory-experiments-2026-12-18/charts/52_convolution_reads_and_time.png)

The direct filter won at all six image sizes. Both tiled versions write the tile, wait at a barrier and read it back from shared memory. Some overlapping reads in the direct version may already hit cache. I timed the complete filter, so I can't assign the slowdown to the barrier alone.

For a small filter I'd keep the direct shader as my first comparison. I'd repeat the test if I widened the filter, because a larger neighborhood changes both the opportunity for reuse and the cost of loading the border.

[Convolution shader](https://github.com/semihguresci/gpu-memory-access-benchmark/blob/0afa2fdd9647695ab299c62225c61bec48f2e042/shaders/52_convolution/52_convolution.glsl) · [Experiment 52 results](https://github.com/semihguresci/gpu-memory-access-benchmark/blob/0afa2fdd9647695ab299c62225c61bec48f2e042/experiments/52_convolution/results.md) · [Download experiment 52 raw rows](/assets/blog/gpu-memory-experiments-2026-12-18/data/52_convolution.json)

## 53. Sparse matrix multiplication — where should the rows live?

In the largest test, each row of the first matrix has 524,288 possible entries and only eight nonzero values on average. Multiplying by every zero would waste almost all the work. I store it in **compressed sparse row** format. Two offsets tell me where a row starts and ends in a list of column indices and weights. Each column index selects a row from a second, dense matrix with eight values per row.

The first row in this test has just two entries. At the largest size it takes one eighth of dense row 524,287 and seven eighths of row 0. Eight adjacent invocations compute that weighted sum, one per output column. The next sparse row has 14 entries. That difference in work stays the same in every layout.

I moved the dense rows and rewrote the sparse column indices to point to their new locations. If row 0 moves to slot 93, every reference to it becomes 93. The shader still sees the same values in the same summation order. I computed the CPU reference before moving anything.

| Placement of the dense rows | GPU µs for 131,072 rows | GPU µs for 524,288 rows |
|---|---:|---:|
| Shuffle individual rows | 109.680 | 453.584 |
| Shuffle blocks of 16 rows | 89.760 | 390.256 |
| Keep rows in logical order | 87.712 | 378.432 |

At the larger size, keeping 16 rows together saved **63.328 µs**. Putting those blocks in order saved another **11.824 µs**. Nearby rows in this synthetic matrix often request overlapping neighborhoods. My first check on a new matrix would be whether adjacent rows actually share many column indices. Repacking the data and remapping those indices cost CPU time outside this table.

[Sparse product shader](https://github.com/semihguresci/gpu-memory-access-benchmark/blob/0afa2fdd9647695ab299c62225c61bec48f2e042/shaders/53_sparse_matrix_multiplication/53_csr_spmm.comp) · [Row generator and remapping](https://github.com/semihguresci/gpu-memory-access-benchmark/blob/0afa2fdd9647695ab299c62225c61bec48f2e042/src/experiments/sparse_matrix_multiplication_experiment.cpp) · [Experiment 53 results](https://github.com/semihguresci/gpu-memory-access-benchmark/blob/0afa2fdd9647695ab299c62225c61bec48f2e042/experiments/53_sparse_matrix_multiplication/results.md) · [Download experiment 53 raw rows](/assets/blog/gpu-memory-experiments-2026-12-18/data/53_sparse_matrix_multiplication.json)

## 54. Particle simulation — is grouping by cell enough?

Imagine a particle near the right edge of a grid cell. Its closest neighbor might be just across that edge. With unit cells and an interaction radius of one, I need to search the particle's own cell and up to eight surrounding cells. I can skip the rest of the grid.

One invocation handles one particle. It skips itself, computes the squared distance to each candidate and accumulates a repulsive impulse for distances below one. It then updates velocity and position. The CPU visits each pair once and applies equal and opposite impulses. The GPU computes the two directions independently.

I used a table that maps each logical particle ID to a slot in the position and velocity arrays. Even the fully ordered version reads the table. I could now change where particles lived without changing the order in which the shader visited neighbors.

| Particles | Scattered, µs | Grouped by cell, µs | Cells in grid order, µs |
|---:|---:|---:|---:|
| 4,096 | 16.256 | 13.600 | 12.960 |
| 65,536 | 45.168 | 39.744 | 28.672 |
| 262,144 | 233.296 | 153.952 | 91.664 |
| 1,048,576 | 2,309.728 | 726.864 | 370.992 |

![GPU time per particle at four particle counts. The scattered layout becomes more expensive as the count grows from 262,144 to 1,048,576, while spatial order stays near 0.35 ns per particle.](/assets/blog/gpu-memory-experiments-2026-12-18/charts/54_particle_time_per_particle.png)

I divided the time for a complete step by the particle count to make the chart. At the largest size, the ordered version processed about 2.83 billion particles per second. That works out to 0.354 ns per particle averaged across the whole dispatch, with many updates running concurrently.

At the largest size, all three layouts checked **36,341,310 candidates** and accepted **11,672,432** directed interactions. Grouping kept each cell together but shuffled the cells. Putting those cells in grid order nearly halved the remaining time, from 726.864 to 370.992 µs.

The **6.23×** speedup over scattered storage covers a single step from a fixed snapshot. In a moving simulation I'd also time the work needed to rebuild the grid and restore that order after particles cross cell boundaries.

[Neighbor search shader](https://github.com/semihguresci/gpu-memory-access-benchmark/blob/0afa2fdd9647695ab299c62225c61bec48f2e042/shaders/54_particle_simulation/54_neighbor_step.comp) · [Experiment 54 results](https://github.com/semihguresci/gpu-memory-access-benchmark/blob/0afa2fdd9647695ab299c62225c61bec48f2e042/experiments/54_particle_simulation/results.md) · [Download experiment 54 raw rows](/assets/blog/gpu-memory-experiments-2026-12-18/data/54_particle_simulation.json)

## 55. Neural network inference — pack the weights or combine passes?

I built a small network with 32 inputs, 32 hidden neurons and 16 output scores. Each hidden neuron takes a dot product of 32 inputs and 32 weights. I replace negative results with zero, an operation called **ReLU**. Each output neuron then takes another dot product using those 32 hidden values.

That gives me two independent changes to try.

- **Weight storage.** The two layers use `32 × 32 + 32 × 16 = 1,536` weights. Storing two half-precision values in one 32-bit word cuts their footprint from 6 KiB to 3 KiB. The shader calls `unpackHalf2x16` and accumulates in FP32.
- **Activation fusion.** With a separate ReLU pass, the GPU writes the hidden values, reads and clamps them, then writes them again. I can clamp each result before the first layer stores it. That removes a dispatch and a read and write of 32 floats per example. The second layer still reads the hidden buffer.

| Weight storage | Three passes, µs | Two passes with fused ReLU, µs |
|---|---:|---:|
| FP32 | 6,962.992 | 6,781.040 |
| Packed FP16 | 3,503.728 | 3,321.808 |

For **299,579 examples**, reading across either row gives about 182 µs saved by fusion in this run. Reading down either column shows that packing the weights roughly halved GPU time. I kept CPU packing outside the timer. In [eight follow-up runs](/assets/blog/gpu-memory-experiments-2026-12-18/data/profile_runs.csv), fusion won all eight times with packed weights and five times with FP32 weights.

I chose weights that both formats represent exactly. An integer CPU calculation checked all **4,793,264 output scores** in the largest batch. For a trained network I'd also measure the accuracy change when rounding its actual weights to half precision.

[Dense layer shader](https://github.com/semihguresci/gpu-memory-access-benchmark/blob/0afa2fdd9647695ab299c62225c61bec48f2e042/shaders/55_neural_network_inference/55_dense.glsl) · [Separate ReLU shader](https://github.com/semihguresci/gpu-memory-access-benchmark/blob/0afa2fdd9647695ab299c62225c61bec48f2e042/shaders/55_neural_network_inference/55_relu.comp) · [Experiment 55 results](https://github.com/semihguresci/gpu-memory-access-benchmark/blob/0afa2fdd9647695ab299c62225c61bec48f2e042/experiments/55_neural_network_inference/results.md) · [Download experiment 55 raw rows](/assets/blog/gpu-memory-experiments-2026-12-18/data/55_neural_network_inference.json)

## What I would try in a renderer

For a screen-space filter, I'd draw the input footprint of two adjacent output pixels and time a direct implementation before building a shared tile. For a particle pass, I'd follow one neighbor lookup all the way to its physical address. If the grid builder can write particles in cell order as it goes, that could change the cost of the whole simulation.

The [dataset scaling study](/blog/gpu-memory-experiments-49-55-dataset-scaling/) follows those costs beyond the shader. It includes the time to rearrange inputs, upload them and bring the results back. The [run guide](https://github.com/semihguresci/gpu-memory-access-benchmark/blob/0afa2fdd9647695ab299c62225c61bec48f2e042/docs/algorithm_experiments.md) lists the scratch budgets and commands for repeating these experiments.

[Download all 110 case medians](/assets/blog/gpu-memory-experiments-2026-12-18/data/summary.csv) · [Back to the series overview](/blog/gpu-memory-experiments-series/)
