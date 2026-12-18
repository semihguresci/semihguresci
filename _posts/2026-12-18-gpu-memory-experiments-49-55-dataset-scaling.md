---
title: "When a 9.9× GPU speedup takes nine uses to pay off"
date: 2026-12-18
category: "GPU performance"
tags: [gpu, memory, vulkan, experiments]
featured: true
og_image: /assets/blog/gpu-memory-experiments-2026-12-18/charts/particle_blocks.png
og_image_alt: "As the particle count grows, spatial order speeds up GPU updates by 2.55, 6.88 and 9.90 times compared with scattered storage."
excerpt: "On an RTX 2080 SUPER, reordering four million particles saved 13 ms per update but cost 110 ms up front. I tested how data size changed twelve Vulkan workloads."
---

At 4,194,304 particles, my RTX 2080 SUPER needed 14.62 milliseconds to update a scattered array. Putting neighboring particles next to one another in memory brought the same calculation down to 1.45 milliseconds. If you already have the data in that order, the choice looks easy.

I started with a scattered array. The CPU spent **110.30 milliseconds** rearranging it, even with the destination buffers already allocated. That single conversion cost more time than seven complete GPU updates of the original array.

Could I recover the cost by reusing the layout? I measured the saving within each of twelve launches. The median was 13.114 ms per step. Eight uses would leave me 5.39 ms behind. **The ninth would put me 7.73 ms ahead.** That estimate assumes the layout remains useful for all nine steps.

![The GPU cost per scattered particle climbs from 0.89 to 3.49 ns across three sizes. Spatial order stays near 0.35 ns. The median speedup rises from 2.55 to 6.88 to 9.90 times.](/assets/blog/gpu-memory-experiments-2026-12-18/charts/particle_blocks.png)

**Figure 1.** Each dot represents one process. Bars mark medians across twelve processes per size. The left panel divides step time by particle count. The right panel divides scattered time by ordered time within each process, then takes the median. This is why the 9.90× speedup differs from dividing the two opening times.

## Seven new experiments and five I revisited

I added experiments **49 through 55** to my [Vulkan compute benchmark](https://github.com/semihguresci/gpu-memory-access-benchmark). They cover vector addition, SAXPY, dense matrix multiplication, convolution, sparse matrix multiplication, particle simulation and neural network inference.

I also reran five workloads from my [first 48 experiments](/blog/gpu-memory-experiments-series/). Reduction, prefix sum, histogram, transpose and radix sort gave me a way to compare new results with familiar workloads. Together the twelve experiments cover 43 implementations. The numbers in the algorithm headings match the experiment IDs in the repository.

If a GPU processes four times as much data, will it need four times as long? Most implementations came close to proportional scaling in my first comparison. Particle simulation stood out. With scattered storage, four times the particles took nearly ten times as long to update.

I repeated the comparison with the order of the implementations reversed on alternate runs. Then I quadrupled the particle count again in a separate randomized study. The advantage of spatial order grew in every block, even as the ordered kernel itself lost throughput on the largest input. A speedup can grow simply because the baseline gets slower.

## A larger grid put the result to the test

### 54. Particle simulation

Each particle visits its own grid cell and up to eight neighbors. I kept the average density at four particles per cell. At a given size, every layout checked the same candidates in the same logical order. I changed where the position and velocity of each particle lived in memory.

The scattered layout shuffled individual particles. Grouping kept each cell together but shuffled the cells. Spatial order placed the cells in grid order, so a walk across a row also moved through nearby addresses.

| Particles | Scattered ms | Grouped ms | Spatial ms | Speedup | First saving |
|---:|---:|---:|---:|---:|---:|
| 262,144 | 0.234 | 0.154 | 0.092 | 2.55× | 15 uses |
| 1,048,576 | 2.320 | 0.697 | 0.338 | 6.88× | 10 uses |
| 4,194,304 | 14.617 | 2.461 | 1.452 | 9.90× | 9 uses |

**Table 1.** Randomized study. Speedup compares scattered and spatial storage. The last column estimates when cumulative GPU savings first exceed the CPU conversion cost. At the largest size, estimates for individual launches ranged from 8 to 11 uses.

The number of candidates per particle went from 35.06 to 34.66 to 35.20. The last increase was only 1.6%. Meanwhile, time per scattered particle went from 2.21 to 3.49 ns. The extra neighbor checks alone look unlikely to explain that gap. Without hardware counters I cannot say how much came from cache misses or other costs of gathering data.

### Was the change statistically significant?

I specified six comparisons before collecting fresh data. Each of twelve blocks ran all three sizes in random order, one process per size. I reversed layout order in alternate blocks. Four timings after one warmup gave one median per layout in each process. **Twelve blocks** supplied the paired observations for each test.

| What changed | 262,144 to 1,048,576 | Adjusted p | 1,048,576 to 4,194,304 | Adjusted p |
|---|---:|---:|---:|---:|
| Scattered throughput | -59.9% | 0.00293 | -36.2% | 0.00293 |
| Spatial throughput | +8.4% | 0.00293 | -8.1% | 0.00635 |
| Spatial speedup | +170.7% | 0.00293 | +44.0% | 0.00293 |

**Table 2.** Each change uses the geometric mean of the twelve paired ratios. The tests compare sizes. A p-value here says nothing about the significance of a ranking between layouts at one size.

All six changes met the 0.05 threshold after adjustment. On the last increase, spatial throughput fell in nine blocks and rose in three. Scattered throughput fell in all twelve. The advantage of spatial order grew by 17.8% to 65.8% across those blocks. At 4,194,304 particles, the median speedup fell from **9.90×** for GPU work to **1.66×** including transfers and **1.06×** after checking the output. All three ratios exclude the one-time conversion.

## How the twelve algorithms scaled

To compare work of different sizes, I divide the number of items by elapsed GPU time. If a job grows fourfold and time grows fivefold, throughput falls by 20%. **Speedup** answers another question. At one fixed size, how long did the baseline take relative to the alternative?

The survey below covers the two original sizes for each algorithm. The third particle size belongs only to the randomized study. I show one implementation per experiment here and all 43 in the appendices.

| ID and implementation | Small items | Large items | Old µs | New µs | Matched | Profiled |
|---|---:|---:|---:|---:|---:|---:|
| 49 Vector add, scalar | 8,388,604 | 16,776,960 | 223.15 | 468.69 | -0.54% | +0.65% |
| 50 SAXPY, scalar | 8,388,604 | 16,776,960 | 223.18 | 473.58 | +0.77% | +1.40% |
| 33 Transpose, tiled | 4,194,304 | 16,777,216 | 1,847.81 | 7,348.11 | +1.23% | -9.22% |
| 51 Matmul, both | 1,048,575 | 16,777,216 | 224.34 | 3,484.80 | +3.09% | +5.23% |
| 21 Reduction, tree | 4,194,303 | 16,777,215 | 142.34 | 551.55 | +3.97% | -1.34% |
| 22 Scan, 8 per lane | 786,432 | 8,355,840 | 607.90 | 6,026.10 | +7.46% | +7.37% |
| 23 Hot bin, shared | 8,388,352 | 16,776,960 | 9,622.27 | 18,990.24 | +0.54% | +6.57% |
| 52 Filter, halo | 2,074,439 | 16,777,216 | 76.85 | 661.81 | +7.54% | +0.65% |
| 34 Radix, 4 bits | 4,194,304 | 8,388,608 | 91,081.22 | 161,334.75 | -0.66% | +0.25% |
| 53 Sparse, local | 1,048,576 | 4,194,304 | 87.15 | 378.43 | -7.29% | +5.84% |
| 54 Particles, ordered | 262,144 | 1,048,576 | 91.38 | 370.99 | -1.17% | +8.26% |
| 55 Inference, fused | 74,884 | 299,579 | 812.90 | 3,321.81 | -1.24% | +1.18% |

**Table 3.** Old and new times are medians from the archived and expanded runs. The last two columns give percentage changes in throughput from small to large, first with a matched build and then with a separate profiling run. Positive values mean more work per second.

### What I counted

An item is a sum, matrix output, transposed entry, reduction input, prefix, histogram sample, pixel, key, particle or inference example. I count each SAXPY output once. Its row uses one multiply-add. The histogram sends 90% of the samples to one bin. Inference uses packed FP16 weights and a fused activation.

### Why there are two rate columns

For the **matched** column, I repeated the smaller jobs with the same build that ran the larger jobs. For the **profiled** column, I launched a fresh process for each size, reversed variant order on alternate runs and timed transfers and checks separately. The profiled rate still uses GPU time. Repeated uploads and a different execution history can affect that time.

In the matched comparison, **36 of 43** rates changed by less than 5%. In the profiled comparison, **27 of 43** did. Five percent summarizes the spread. Only the six particle comparisons in Table 2 underwent a statistical test.

At 1,048,576 particles, the advantage of ordering was 6.23× in the original sweep, 6.86× under profiling and 6.88× in the randomized study. I keep the three estimates separate. All three show why placement deserves attention at this size.

## A different baseline can reverse the result

### 34. Radix sort

The first time I compared the two endpoints, 4-bit radix sort looked like a success story. Sorting 4,194,304 keys took 91.08 ms. Sorting twice as many took 161.33 ms. The GPU appeared to handle **12.91% more keys per second** at the larger size.

I repeated the smaller job with the newer build. It finished in 80.13 ms. Keeping the same large result and substituting that single measurement turned the gain into a **0.66% loss**. The difference between the two runs at the same size was larger than the apparent benefit of doubling the input.

![Open circles show the historical throughput change and diamonds show the matched change for each implementation in Table 3. Radix sort and convolution move across zero.](/assets/blog/gpu-memory-experiments-2026-12-18/charts/rates.png)

**Figure 2.** Both markers follow the same implementation as its dataset grows. The historical comparison uses the archived and expanded endpoints. Matching the build removes one source of variation. The separate profiling runs are shown in Table 3.

There was a much clearer result at a fixed size. With 8,388,608 keys, four bits per digit took eight passes and 161.33 ms. Eight bits took only four passes but needed 460.66 ms.

Each pass counts digits, scans the counts and scatters keys. The wider digit gives the scan 256 possible values instead of 16. Even with half the passes it visits eight times as many block counts across the sort. I timed the whole sort, so I cannot assign the full slowdown to that stage. The check covered the sorted unsigned keys. Equal keys had no associated values with which to test stability.

## What neighboring threads can share

### 49. Vector addition

Adding two FP32 vectors requires two four-byte reads and one four-byte write per sum. At the two matched sizes, the scalar kernel processed 431.9 and 429.5 GB/s of useful payload. Doubling the length nearly doubled the time. The cost per sum barely moved.

Giving each invocation four consecutive sums took 494.32 µs at the larger size, compared with 468.69 µs for one sum. The profiled runs put the two variants within 1% of each other. Neither comparison gives a reason to expect wider loads alone to speed up this workload.

### 50. SAXPY

SAXPY scales one vector and adds another. I kept the array traffic fixed and changed how many dependent multiply-adds each output required. One, four and sixteen updates took 473.58, 471.73 and 472.18 µs at the larger size in the expanded sweep. Only one update computes ordinary SAXPY.

That near tie is consistent with the GPU fitting additional arithmetic into time already spent moving data. It leaves the limiting resource uncertain. The four-update scalar rate rose 1.40% in the matched sweep and fell 5.93% under profiling.

### 33. Matrix transpose

Adjacent threads in a simple transpose read consecutive entries but write a row apart. Doubling the matrix width to 4,096 widened the gap between stores from 8 to 16 KiB. A 16 × 16 shared tile lets threads exchange entries and issue adjacent writes.

At the larger size, that exchange cut the expanded time from 13.52 to 7.35 ms. A plain row copy took 7.34 ms. The tiled transpose also beat the simple version in the profiled runs, by 1.78×, even though its own throughput fell 9.2% as the matrix grew. A kernel can scale poorly and still be the better implementation.

### 51. Dense matrix multiplication

The output grew from 1,023 × 1,025 to 4,096 × 4,096. Every dot product kept its 128 terms. The work grew about sixteenfold. Increasing all three matrix dimensions would give a different result.

| Operand in shared memory | Neither | A only | B only | Both |
|---|---:|---:|---:|---:|
| Estimated bytes per output | 1,028 | 548 | 548 | 68 |
| Large GPU time in ms | 5.407 | 3.404 | 5.862 | 3.485 |

**Table 4.** Expanded sweep. These are storage-buffer requests. Shared-memory accesses are excluded.

Loading A alone was fastest. The two single-operand tiles use equal shared storage and barrier counts. Neighboring columns need the same A value but consecutive B values. Equal byte counts conceal that difference in access patterns.

## Where the timing changed during a run

### 52. Convolution

A 3 × 3 filter needs pixels outside each output tile. Loading this border, or halo, into shared memory cut the estimated requests from 40 to 9.06 bytes per output pixel on a 4,096 × 4,096 image. Yet the direct filter finished in 414.43 µs and the full halo took 661.81 µs. The direct version won at all six sizes in the expanded sweep.

The smaller rectangular image created a puzzle. At 1,919 × 1,081 pixels, the halo took 76.85 µs in the archive and 88.00 µs on repetition. Using the latter reference changed the estimated throughput effect from a 6.09% loss to a 7.54% gain. I looked at the order of the samples for clues.

![On the rectangular image the first eleven timed interior-tile dispatches cluster near 69 microseconds. The last nine cluster near 80 microseconds.](/assets/blog/gpu-memory-experiments-2026-12-18/charts/convolution.png)

**Figure 3.** This trace is for the variant that stages only the tile interior. It shows a shift within a run. It cannot explain the separate full-halo timings.

The interior-tile median was 69.20 µs, a good description of the first eleven samples and a poor one for the last nine. For the halo, comparing square images whose widths were both multiples of 16 gave a much smaller rate change. At 1,024 and 4,096 pixels per side, throughput was 25.50 and 25.35 billion pixels per second.

### 21. Parallel reduction

Order mattered in another way for reduction. Combining 256 inputs locally cut the global additions from 16,777,215 to 65,536. In the profiled large runs, the tree's speedup was **0.56× when global atomics ran first** and **1.08× when the tree ran first**.

Each direction had only two launches. One tree sample reached 1.057 ms. The global-atomic path itself took about 0.37 ms when first and 0.57 ms when second. Both implementations read the entire input, and the tree adds synchronization. The data give no stable winner across the two orders.

## What happens when threads compete

### 22. Inclusive prefix sum

Each output in a prefix sum includes all preceding inputs. The earlier implementation handled up to 3,072 block totals at once. The expanded version carries a prefix from one chunk of totals to the next, keeping its 24 KiB of shared memory. Comparing the archived endpoints would change both the code and the array length.

With eight items per thread, the array grew from 786,432 to 8,355,840 elements. Throughput rose **7.46%** in the matched comparison and **7.37%** in the profiled runs. Processing more items in each thread gives the next stage fewer block totals to combine, at the price of a longer local scan.

The fastest setting at one size was less clear. In the expanded sweep four items per thread took 6.009 ms and eight took 6.026 ms. The profiled medians favored eight, at 6.050 ms against 6.287 ms. The repeatable result concerned how the eight-item version scaled.

### 23. Histogram

For a histogram with 256 counters, the important question was how often threads wanted the same counter. I compared direct global updates with a workgroup histogram that combines repeated values locally before updating the global bins.

| Input distribution | Old speedup | New speedup | Profiled GPU | Checked loop |
|---|---:|---:|---:|---:|
| Uniform | 1.83× | 1.80× | 1.74× | 1.06× |
| 75% in eight bins | 4.33× | 4.35× | 4.22× | 1.12× |
| 90% in one bin | 24.70× | 25.11× | 25.51× | 1.34× |

**Table 5.** Each entry divides direct time by shared-histogram time at the same size. Old and new refer to the archived and expanded endpoints. The two right columns use the large profiled workload. The last includes preparation and CPU checks.

Doubling the input barely changed the advantage in the original comparison. Redirecting samples into one bin transformed it. With 90% of samples going to one bin, the shared version issued about 1.66 million global updates at the larger size, compared with 10.61 million for uniform data.

Why did a 25.51× GPU advantage shrink to 1.34× in the checked loop? The CPU spent about 1.4 seconds reading and checking the large input and output in either case. An application that consumes the histogram on the GPU would pay a different cost.

Across the survey, three large comparisons switched winners when I reversed variant order. They were reduction, the four-item scan against one item per thread, and activation fusion with FP32 weights. The other 23 comparisons kept the same winner across the two order summaries.

## Which layouts earn back their cost?

Suppose a conversion takes C milliseconds and saves D milliseconds on each use. After k uses, the estimated saving is **k × D − C**. The first profitable use is the smallest integer k for which that expression is positive. I used the median conversion cost and the median paired GPU saving. This estimate assumes that conversion and execution happen in sequence. Each measured step started from the same snapshot.

![The estimated number of uses needed to recover layout conversion ranges from one for FP16 weight packing to 246 for sparse rows in blocks of sixteen.](/assets/blog/gpu-memory-experiments-2026-12-18/charts/layout_payback.png)

**Figure 4.** The two-size profiling study. Markers show the first profitable use and lines span the eight individual launch estimates. The larger particle input here is 1,048,576 particles. The horizontal axis is logarithmic.

The size of the conversion matters as much as the speedup. Here is what I measured on the larger input of each two-size comparison. I charged a single conversion against the GPU time saved on repeated uses.

| Conversion | CPU cost | GPU saving per use | First saving | Range across runs |
|---|---:|---:|---:|---:|
| Sparse product, 16-row blocks | 27.849 ms | 0.1133 ms | 246 | 205 to 265 |
| Sparse product, local rows | 25.805 ms | 0.1214 ms | 213 | 197 to 233 |
| Particles, grouped cells | 28.717 ms | 1.6250 ms | 18 | 17 to 23 |
| Particles, spatial order | 18.284 ms | 1.9831 ms | 10 | 9 to 15 |
| Inference, packed weights | 0.00625 ms | 3.3576 ms | 1 | 1 |

I started from scattered rows, scattered particles or FP32 weights. For particles, I copied the cell offsets, built the new slot map and moved the positions and velocities. The grid already existed. Both the particle and sparse conversions used preallocated destinations. Both inference paths in this table kept the activation separate.

### 53. Sparse matrix multiplication

The sparse matrix grew from 131,072 to 524,288 rows, with eight nonzeros per row on average and eight scalar outputs per row. I moved rows of the dense input into logical order and remapped the sparse column indices. Each dot product still read the same values in the same order.

That rearrangement took **25.805 ms** at the larger size. It saved **0.12136 ms** per GPU multiplication. The first saving came at an estimated **213 uses**, with individual estimates from 197 to 233. Grouping rows into blocks of sixteen needed 246 uses. An application that replaces the dense input frequently has little room to recover either cost.

### 55. Neural network inference

The synthetic network had 32 inputs, 32 hidden units and 16 outputs. The batch grew from 74,884 to 299,579 examples, but the network still had only 1,536 weights. Packing them into FP16 took **0.00625 ms**. At the larger batch it saved **3.358 ms** on the GPU with the activation kept separate. The first batch paid for packing.

Fusing the activation removed a dispatch and a read and write of the hidden buffer. That added a further 1.054× speedup with packed weights. As the batch grew, this fused version's throughput fell 1.24% in the matched sweep and rose 1.18% under profiling. Both paths accumulated in FP32. The synthetic weights fit both formats exactly, so the benchmark cannot predict the accuracy of a trained model after conversion.

## Which part of the job did I time?

At 1,048,576 particles in the profiling study, spatial order was **6.86× faster** on the GPU. The advantage fell to **1.39×** when I included the upload and return trip. It fell to **1.04×** when the benchmark also prepared and checked the output. None of those ratios charges the one-time conversion.

| Large input and candidate | GPU ms | With I/O ms | Checked ms | GPU gain | With I/O | Checked |
|---|---:|---:|---:|---:|---:|---:|
| 49 Vector add, four-wide | 0.446 | 23.995 | 219.63 | 0.997× | 1.007× | 0.997× |
| 50 SAXPY, four-wide | 0.471 | 24.369 | 217.83 | 0.969× | 1.001× | 1.005× |
| 33 Transpose, tiled | 8.161 | 8.450 | 2,892.92 | 1.779× | 1.718× | 0.994× |
| 51 Matrix product, both | 3.443 | 10.209 | 204.04 | 1.587× | 1.221× | 1.032× |
| 21 Reduction, tree | 0.545 | 6.089 | 737.02 | 0.864× | 1.025× | 0.994× |
| 22 Scan, eight per lane | 6.050 | 6.324 | 715.25 | 1.048× | 1.051× | 1.010× |
| 23 Hot bin, shared | 19.765 | 20.057 | 1,442.69 | 25.515× | 25.167× | 1.336× |
| 52 Filter, halo | 0.623 | 15.630 | 213.24 | 0.610× | 0.975× | 1.007× |
| 34 Radix, eight bits | 459.869 | 460.116 | 1,180.82 | 0.367× | 0.367× | 0.755× |
| 53 Sparse, local | 0.331 | 9.015 | 57.78 | 1.366× | 1.022× | 1.016× |
| 54 Particles, ordered | 0.339 | 5.097 | 53.95 | 6.858× | 1.392× | 1.044× |
| 55 Inference, fused | 3.228 | 10.546 | 66.73 | 1.054× | 1.035× | 1.012× |

**Table 6.** Each row tracks a candidate at the larger of the two survey sizes. The first three numbers are median times. The last three divide baseline time by candidate time within a launch, then take the median. A ratio below one favors the baseline.

The baselines in row order are scalar addition, scalar SAXPY, simple transpose, direct multiplication, global additions, one item per lane, global histogram, direct convolution, four-bit radix, scattered rows, scattered particles and separate FP16 activation. Table 6 deliberately includes slower alternatives.

### A transfer can dwarf the kernel

The large scalar addition uploaded 134,215,680 bytes and returned 67,107,840. The GPU spent 10.46 ms and 5.09 ms on those copies. On the host, staging, submission and waiting brought the corresponding phases to 18.74 and 5.19 ms. The addition took just 0.445 ms. Even eliminating the arithmetic entirely would leave most of this round trip intact.

The three timing columns overlap. Adding them would count the dispatch three times. The **GPU** column uses [Vulkan timestamp queries](https://docs.vulkan.org/samples/latest/samples/api/timestamp_queries/README.html). **With I/O** measures dispatch and any explicit transfers on the host. **Checked** includes initialization, any per-iteration reference calculation and validation. Setup, warmups and one-time layout conversion sit outside all three.

Reduction includes its counter reset. Transpose, scan, histogram and radix sort use host-visible buffers, so there is no separate copy phase. Their GPU time includes the dependency that makes the result visible to the host. Compare implementations within a row. A production workload might keep its data on the GPU and skip readback entirely.

## What the hardware could tell me

During the 120 profiling launches, I collected 13,654 board readings at a target interval of 50 ms. Graphics clocks ranged from 1,605 to 2,010 MHz. The reported memory clock stayed at 7,750 MHz. GPU temperature ranged from 40 to 46 °C. These readings describe the board while each process ran, including time spent waiting for the CPU.

The highest memory-activity sample was only 4%. How could that fit with an ordered particle kernel requesting an estimated 1,622 GB/s? The two numbers count different things.

[NVML memory utilization](https://docs.nvidia.com/deploy/nvml-api/620/api/structnvmlUtilization__t.html) measures how often memory was active during a sampling window. A 0.339 ms kernel can finish between polls. The request rate divides 549,145,448 estimated shader bytes by that kernel's median time. It counts repeated requests, including ones a cache might satisfy. Neither reading tells me how many bytes reached DRAM.

The Vulkan device exposed no performance-query extension. Both Nsight tools reported [restricted counter access](https://developer.nvidia.com/ERR_NVGPUCTRPERM). Physical traffic, cache hits and stalls remain unmeasured. I also withheld energy-efficiency comparisons. Over 674.8 seconds of observation, the board energy counter advanced by 35.72 kJ while integrating the sampled power gave 45.38 kJ, a discrepancy of 27%.

### What I would change in an application

For a particle solver, the first question is whether it can produce spatially ordered data as it builds the grid. In that case the relevant cost is any extra work during construction. My conversion started with an existing scattered state and an existing grid. A moving simulation might have to rebuild the order every step. Paying the full conversion cost every step would erase the gain.

The sparse product makes a different case. Its local layout saved a fraction of a millisecond on each use, making it a candidate for a matrix reused hundreds of times. Inference had a smaller relative speedup than the particle kernel, but weight packing was cheap enough to pay for itself immediately.

**A larger input can expose a real performance difference.** On this board, moving from one million to four million particles made both layouts slower per particle. Scattering lost more, so spatial order's advantage grew by 44%. Whether to reorganize a real workload depends on how long it can keep that order and where its next operation will run.

## Methods and reproducibility

All measurements used an NVIDIA GeForce RTX 2080 SUPER, driver 610.88 and Vulkan 1.4.341. All recorded correctness checks passed. Vulkan validation layers ran separately from timed collection. I used the [benchmark workload definitions](https://github.com/semihguresci/gpu-memory-access-benchmark/blob/3dc4184e6e8a8eb4446d9905912cb0dae4cf1644/docs/algorithm_experiments.md) for the original two sizes.

### Historical and matched measurements

The archives from 8 November, 12 December and 18 December 2026 contain 920 timings across 110 cases. IDs 49 to 55 used three warmups and ten timings per case. The others used two warmups and five timings. The expanded run on 18 December used three warmups and twenty timings, giving 2,960 observations across 148 cases. A case combines a size, implementation and any input or arithmetic setting.

Nine expanded sweeps included both endpoints. For transpose, prefix scan and histogram I added four launches each in small, large, large, small order. Two warmups and five timings per variant gave 280 additional observations. I pooled ten per size for these three matched comparisons. The earlier transpose, reduction, scan and sort used the November measurement revision. The [comparison CSV](/assets/blog/gpu-memory-experiments-2026-12-18/data/comparison.csv) records the historical and matched timings separately, along with sample counts and 95th percentiles.

### Two-size profiling

I collected 1,408 checked timings in 120 fresh processes. Each size had four launches for IDs 21 to 23, 33, 34 and 49 to 52, and eight for IDs 53 to 55. In each group of four pairs, I ran the smaller size first in pairs one and four and the larger size first in pairs two and three. Each pair used the same variant order at both sizes. Even pairs reversed the order. The middle variant in a list of three kept its position.

After one warmup, I recorded two iterations per variant for the five earlier algorithms and four for IDs 49 to 55. These seven uploaded inputs on every iteration, whereas the expanded sweep uploaded once per case. Each launch contributed one median per implementation. I calculated ratios and savings within each pair before summarizing. The [launch medians](/assets/blog/gpu-memory-experiments-2026-12-18/data/profile_runs.csv) separate CPU preparation, transfer, dispatch and validation times. The [board readings](/assets/blog/gpu-memory-experiments-2026-12-18/data/profile_telemetry.csv) cover the entire process, including idle time.

### Randomized particle study

I specified the test plan before running 36 additional processes and checking all 432 steps. I shuffled sizes independently in each block, using seed `8263561168063901050`. The three grids had 256, 512 and 1,024 cells per side, with scratch budgets of 32, 64 and 256 MiB. For each of six contrasts, the null hypothesis was that switching two sizes within any block would leave the outcome unchanged. I held the third size's position fixed and enumerated [all 4,096 paired assignments](https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.permutation_test.html). I compared absolute mean log ratios and applied the [Holm correction](https://stat.ethz.ch/R-manual/R-devel/library/stats/html/p.adjust.html) to the six two-sided tests.

Five contrasts had two assignments at least as extreme as observed. The final spatial throughput comparison had 26. The tests assume one launch does not affect a later outcome. Device state may persist across processes. These tests apply to the fixed inputs on this GPU. Results for the other eleven algorithms remain descriptive.


## Appendix A. Vectors, matrices and sums

Each time is a median in microseconds. Old and new follow the archived and expanded endpoints. Small and large repeat those sizes with a common build. The last two columns report the throughput change in the matched comparison and the independent two-size profile.

| ID and variant | Old µs | New µs | Small µs | Large µs | Matched | Profiled |
|---|---:|---:|---:|---:|---:|---:|
| 49 Scalar | 223.15 | 468.69 | 233.07 | 468.69 | -0.54% | +0.65% |
| 49 Four-wide | 247.78 | 494.32 | 248.80 | 494.32 | +0.66% | +0.36% |
| 50 Scalar, R = 1 | 223.18 | 473.58 | 238.61 | 473.58 | +0.77% | +1.40% |
| 50 Four-wide, R = 1 | 248.91 | 495.63 | 250.06 | 495.63 | +0.91% | +0.51% |
| 50 Scalar, R = 4 | 237.07 | 471.73 | 239.17 | 471.73 | +1.40% | -5.93% |
| 50 Four-wide, R = 4 | 250.16 | 494.46 | 249.71 | 494.46 | +1.00% | -9.30% |
| 50 Scalar, R = 16 | 237.15 | 472.18 | 237.41 | 472.18 | +0.56% | +0.54% |
| 50 Four-wide, R = 16 | 248.62 | 494.88 | 248.74 | 494.88 | +0.52% | +1.20% |
| 33 Row copy | 1,867.78 | 7,341.18 | 1,871.07 | 7,336.42 | +2.02% | -0.12% |
| 33 Naïve transpose | 3,182.14 | 13,517.38 | 3,197.23 | 13,052.06 | -2.02% | -7.12% |
| 33 Tiled transpose | 1,847.81 | 7,348.11 | 1,852.64 | 7,320.83 | +1.23% | -9.22% |
| 33 Tiled, padded | 1,849.82 | 7,348.22 | 1,853.12 | 7,322.67 | +1.23% | -2.59% |
| 51 Direct | 351.12 | 5,407.01 | 351.07 | 5,407.01 | +3.89% | +3.77% |
| 51 Stage A | 222.29 | 3,403.66 | 222.19 | 3,403.66 | +4.45% | +5.68% |
| 51 Stage B | 373.18 | 5,861.79 | 373.33 | 5,861.79 | +1.90% | +0.64% |
| 51 Stage both | 224.34 | 3,484.80 | 224.53 | 3,484.80 | +3.09% | +5.23% |
| 21 Global atomic | 146.85 | 570.67 | 147.02 | 570.67 | +3.05% | -15.60% |
| 21 Shared tree | 142.34 | 551.55 | 143.36 | 551.55 | +3.97% | -1.34% |
| 22 1 per lane | 586.43 | 6,158.40 | 587.20 | 6,162.74 | +1.24% | -1.57% |
| 22 2 per lane | 582.75 | 6,048.80 | 582.18 | 6,052.21 | +2.20% | -1.58% |
| 22 4 per lane | 584.22 | 6,008.83 | 588.61 | 6,008.29 | +4.09% | -1.06% |
| 22 8 per lane | 607.90 | 6,026.10 | 609.47 | 6,025.89 | +7.46% | +7.37% |

**Table A1.** R counts dependent multiply-adds. The row copy serves as a timing reference for transpose. The scan comparison uses the expanded implementation at both matched sizes.

## Appendix B. Histograms through inference

Times are medians in microseconds. The matched and profiled columns give separate changes in throughput as the dataset grows. The two-size particle rows end at 1,048,576 particles. Table 1 covers the three-size study.

| ID and variant | Old µs | New µs | Small µs | Large µs | Matched | Profiled |
|---|---:|---:|---:|---:|---:|---:|
| 23 Global, uniform | 106,233.73 | 204,766.77 | 98,849.39 | 197,489.17 | +0.11% | +1.96% |
| 23 Shared, uniform | 58,059.42 | 113,593.73 | 55,514.34 | 111,092.26 | -0.06% | -2.90% |
| 23 Global, hot bin | 237,686.43 | 476,756.62 | 230,281.17 | 459,801.90 | +0.17% | -2.53% |
| 23 Shared, hot bin | 9,622.27 | 18,990.24 | 9,536.54 | 18,970.46 | +0.54% | +6.57% |
| 23 Global, hot set | 121,512.03 | 239,906.48 | 119,844.70 | 239,662.53 | +0.01% | +0.78% |
| 23 Shared, hot set | 28,069.18 | 55,097.46 | 27,520.53 | 55,166.37 | -0.23% | -8.21% |
| 52 Direct | 49.25 | 414.43 | 49.28 | 414.43 | -3.83% | +6.44% |
| 52 Tile interior | 68.94 | 640.19 | 69.20 | 640.19 | -12.58% | -0.30% |
| 52 Tile and halo | 76.85 | 661.81 | 88.00 | 661.81 | +7.54% | +0.65% |
| 34 8 bits, 4 passes | 240,314.72 | 460,662.43 | 231,265.82 | 460,662.43 | +0.41% | +1.26% |
| 34 4 bits, 8 passes | 91,081.22 | 161,334.75 | 80,131.14 | 161,334.75 | -0.66% | +0.25% |
| 53 Scattered rows | 109.42 | 453.58 | 109.68 | 453.58 | -3.28% | -2.87% |
| 53 16-row blocks | 89.20 | 390.26 | 89.76 | 390.26 | -8.00% | +5.40% |
| 53 Local rows | 87.15 | 378.43 | 87.71 | 378.43 | -7.29% | +5.84% |
| 54 Scattered particles | 233.76 | 2,309.73 | 233.30 | 2,309.73 | -59.60% | -59.70% |
| 54 Grouped cells | 154.00 | 726.86 | 153.95 | 726.86 | -15.28% | -11.48% |
| 54 Spatial order | 91.38 | 370.99 | 91.66 | 370.99 | -1.17% | +8.26% |
| 55 FP32 separate | 1,714.72 | 6,962.99 | 1,713.25 | 6,962.99 | -1.57% | +0.61% |
| 55 FP32 fused | 1,656.40 | 6,781.04 | 1,669.17 | 6,781.04 | -1.52% | -1.54% |
| 55 FP16 separate | 857.39 | 3,503.73 | 864.14 | 3,503.73 | -1.33% | +0.83% |
| 55 FP16 fused | 812.90 | 3,321.81 | 820.03 | 3,321.81 | -1.24% | +1.18% |

**Table B1.** The hot set directs 75% of samples to eight bins. The hot bin attracts 90% of samples. Inference times cover an entire batch.

## Download the measurements

The [two-size comparison](/assets/blog/gpu-memory-experiments-2026-12-18/data/comparison.csv) and [complete profile summary](/assets/blog/gpu-memory-experiments-2026-12-18/data/profile_summary.csv) include rates, ranges and one-use estimates. The [per-launch timings](/assets/blog/gpu-memory-experiments-2026-12-18/data/profile_runs.csv) and [telemetry](/assets/blog/gpu-memory-experiments-2026-12-18/data/profile_telemetry.csv) let you inspect individual runs. The [particle measurements](/assets/blog/gpu-memory-experiments-2026-12-18/data/particle_blocks.csv) and [adjusted test results](/assets/blog/gpu-memory-experiments-2026-12-18/data/particle_tests.csv) cover the separate three-size study.
