---
title: "Digital twins and physical AI with Vulkan"
date: 2026-12-12
description: "How I use Vulkan Scene Renderer to replay robot missions in an IFC building model, capture labeled sensor data and test navigation policies."
excerpt: "Two simulated robots share a building. Closing one door lets me trace a failed inspection back to a single element in the model."
tags: [robotics, digital-twins, vulkan]
featured: true
renderer_project: true
category: "Robotics"
og_image: /assets/images/renderer/robot-sensors-docked.webp
og_image_alt: "Simulated color and depth images beside a path-traced inspection room in Vulkan Scene Renderer"
---

One robot inspects a doorway downstairs. Another surveys the floor above.
With the door open, both finish their routes. If I close it and leave every
waypoint in place, the upstairs robot still finishes. The inspector reaches
its first waypoint and times out.

I built this [two-robot test](https://github.com/semihguresci/VulkanSceneRenderer/blob/main/docs/bim-fleet-missions.md)
around a small building model in Industry Foundation Classes (IFC) format.
The simulator preserves the building model’s element IDs, so the mission
report tells me exactly which door blocked the inspector.

## Digital twins

I open the recording alongside the original IFC file in Vulkan Scene Renderer.
Both robots share a 60 Hz simulation clock. In **BIM Twin Replay**, I can
scrub back to the moment the inspector stops, compare its planned route
with its recorded path and see the contact point on the door.

The same model can also display readings from equipment. In a separate
[doorway example](https://github.com/semihguresci/VulkanSceneRenderer/blob/main/docs/bim-twin-ingest.md#bind-equipment-channels),
I bind a pressure reading and a door contact to that IFC element. Optional
[MQTT](https://github.com/semihguresci/VulkanSceneRenderer/blob/main/docs/bim-twin-mqtt.md)
and [OPC UA](https://github.com/semihguresci/VulkanSceneRenderer/blob/main/docs/bim-twin-opcua.md)
adapters can feed the viewer. If a reading arrives out of order but is still
fresh, I keep it in the history at its source time. The live view continues
to show the newer value.

## Physical AI

For perception experiments, I replay a simulated drive through a calibrated
camera. Vulkan renders color, depth in meters and per-pixel class and instance
IDs. The [dataset recorder](https://github.com/semihguresci/VulkanSceneRenderer/blob/main/docs/bim-robotics-datasets.md)
keeps those frames on the same timeline as robot poses, LiDAR scans, inertial
measurements and wheel encoder samples. I can follow an instance ID from a
pixel back to the door in the building model.

![The Robot Sensors panel shows simulated RGB, depth, LiDAR and motion readings beside a path-traced room](/assets/images/renderer/robot-sensors-docked.webp)

In this separate [inspection-room demo](https://github.com/semihguresci/VulkanSceneRenderer/blob/main/docs/bim-live-robot-sensors.md),
the simulator supplies the live sensor images on the right. The path-traced
view on the left shows the robot’s position and its camera’s field of view.

### Can the robot reach its goal?

I also tested navigation on four routes in buildings held out of training.
I kept the floor maps, door states, starting positions and goals the same
for ROS 2 Nav2 and a Q-learning policy that uses LiDAR and odometry.

| Navigation method | Goals reached | Collisions |
| --- | ---: | ---: |
| Nav2 | 12 of 12 | 0 |
| Q-learning before training | 6 of 12 | 6 |
| Q-learning after 24,000 steps per seed | 4 of 12 | 1 |

The trained policy hit fewer obstacles but also reached fewer goals. Counting
collisions alone would have hidden that trade-off. These results cover a
[small simulation benchmark](https://github.com/semihguresci/VulkanSceneRenderer/blob/main/docs/bim-navigation-policy-benchmark.md)
with three building families. Performance on a physical robot remains an open
question.

The [renderer walkthrough](/blog/announcing-vulkan-scene-renderer/#capture-api)
shows how to capture a labeled frame and inspect individual pixels with the
current source build.
