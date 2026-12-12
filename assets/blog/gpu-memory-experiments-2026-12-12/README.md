# Evidence for the GPU memory experiment series

The [December edition](https://semihguresci.com/blog/gpu-memory-experiments-series/) covers 48 experiments. Each experiment has one raw JSON export. The [manifest](data/manifest.json) records the source revision, file size and SHA-256 digest for each export and identifies the figures used in the articles. File paths in the manifest are relative to this directory.

## Collections

| Run date | Measurement revision | Studies | Cases | Timed rows |
|---|---|---:|---:|---:|
| 8 November 2026 | `2026-11-08-remaining-review-fixes` | 27 | 374 | 1,870 |
| 12 December 2026 | `2026-12-12-benchmark-integrity` | 21 | 853 | 4,265 |

Both collections used the same GeForce RTX 2080 SUPER, driver 610.88 and Vulkan 1.4.341. Each case had two warmups and five timed samples with validation layers disabled. The total scratch budget was 32 MiB except for 35 at 64 MiB and 34, 47 and 48 at 128 MiB. This budget covers buffer payloads and excludes allocation padding.

The raw files match the exports used in the [benchmark reports](https://github.com/semihguresci/gpu-memory-access-benchmark/tree/f67a3f397a03eead062d2748bfc684ecca78b74e/experiments) byte for byte. The December build used [commit ae3621e](https://github.com/semihguresci/gpu-memory-access-benchmark/tree/ae3621eacc55bb1da92d7bd515a30bba34032962). The November checkout included local changes. Each export records the hashes of the executable, source tree and shader bundle. The original command line can include a temporary output directory because the collector verifies a run before replacing the current export.

## Reading the files

The [summary CSV](data/summary.csv) groups raw rows by experiment ID, variant, logical problem size and dispatch count. Each of the 1,227 rows reports the median of each measured field across the five samples. GPU and end-to-end times are in milliseconds. Throughput is logical elements per second. GB/s follows the individual byte formula recorded in the raw notes. Useful payload and modeled shader requests answer different questions. Neither establishes physical DRAM traffic.

The output checks passed for all 6,135 rows. Their scope varies by experiment. The [validation notes](https://github.com/semihguresci/gpu-memory-access-benchmark/blob/f67a3f397a03eead062d2748bfc684ecca78b74e/docs/experiment_integrity_fixes.md) cover negative controls, synchronization checks and the independent binary16 comparison. The article charts match the verified analysis outputs. The home page also uses a smaller WebP copy of the experiment 06 chart.

The [October files](../gpu-memory-experiments-2026-10-23/README.md) remain available for historical references, including the original binary16 conversion defect. No October rows enter these medians.
