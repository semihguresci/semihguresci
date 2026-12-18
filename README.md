# Semih Güreşçi

**GPU rendering and performance engineer · Luxembourg**

I build real-time rendering systems in C++ and Vulkan for mobile XR and simulation. I use GPU profiling and controlled benchmarks to measure how changes affect frame time and memory bandwidth.

[Portfolio](https://semihguresci.com/) · [Writing](https://semihguresci.com/blog/) · [CV (PDF)](https://semihguresci.com/assets/cv/SemihGuresciCV.pdf) · [LinkedIn](https://www.linkedin.com/in/semihguresci/) · [Email](mailto:semih.guresci@gmail.com)

## Selected projects

### [Vulkan Scene Renderer](https://github.com/semihguresci/VulkanSceneRenderer)

A C++23 and Vulkan 1.4 renderer with forward and deferred rasterization, progressive path tracing and GPU culling. I use it to inspect digital twins of buildings and run physical AI experiments. In one simulation, closing a single IFC door stops one robot while another completes its survey upstairs.

[Digital twins and physical AI case study](https://semihguresci.com/blog/digital-twins-and-physical-ai/) · [Renderer walkthrough](https://semihguresci.com/blog/announcing-vulkan-scene-renderer/) · [Capture API](https://semihguresci.com/blog/announcing-vulkan-scene-renderer/#capture-api)

![The Sponza courtyard rendered with progressive path tracing in Vulkan Scene Renderer](https://semihguresci.com/assets/blog/vulkan-scene-renderer/current/sponza-daylight.webp)

### [GPU memory experiments](https://github.com/semihguresci/gpu-memory-access-benchmark)

55 Vulkan compute experiments on memory layout, coalescing, cache locality, bandwidth, and synchronization.

[Eleven-part series on experiments 1–55](https://semihguresci.com/blog/gpu-memory-experiments-series/) · [Dataset scaling and experiments 49–55](https://semihguresci.com/blog/gpu-memory-experiments-49-55-dataset-scaling/)

### [Vulkan Profiling Benchmark](https://github.com/semihguresci/vk-profiling-benchmark)

Controlled raster and compute workloads with separate CPU and GPU timings, JSON output, and Nsight capture scripts.

[Benchmark walkthrough](https://semihguresci.com/blog/vk-bench-first-look/)

## About this repository

This repository contains the source for [semihguresci.com](https://semihguresci.com/). Its WebGPU background simulates flow past a cylinder. You can also switch to northern lights or spotlights in a dust volume. See the [build and technical notes](docs/site.md) or subscribe to the [RSS feed](https://semihguresci.com/feed.xml).

## Accessibility

The website has a skip link, visible keyboard focus, text alternatives for images, and reduced-motion support. Text colors are checked against WCAG contrast guidance. Browsers without WebGPU see a static image instead of the live background, and the animation starts paused when reduced motion is requested.

If any part of the website or this page is hard to use, please tell me by email.
