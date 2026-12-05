# PCB assembly preview and GLB

In the browser editor, open a project with a physical board, then select
**View PCB assembly**. The preview uses a snapshot of the live board. Close and
reopen the preview to refresh it after editing the board. Draw a closed Board
Outline to enable export. Open paths with matching endpoints are assembled into
one closed contour. Cutouts use nested outlines. Boards without a stackup
thickness display a nominal 1.6 mm thickness.

Orange bodies approximate packages using the pad extents. The preview lists their
designators and the export marks them as approximate in the matching node extras.
Load the documented CodePawl engine GLB to resolve the compatible 1×02 pin header.
The model's digest, footprint pad pitch, drill and land size are verified before
the mesh is used.

**Save GLB in Files** opens the owning WebOS window’s folder and name picker.
Standalone PCBCraft instead offers **Download GLB**. Both serialize the same
assembly geometry shown in the browser. The GLB uses metres and right-handed Y-up
coordinates. PCB X and PCB Y-down map to glTF X and Z. The front mounting plane
is at the stackup thickness and the back at zero. Component nodes carry the
designator. A mapped connector emits a sibling feature within that component
named by designator followed by `.target`.

## Pin-header model

The original PCBCraft `header-1x02-254` has two centered 1.70 mm lands on a
2.54 mm pitch, with 1.00 mm drills. The compatible vertical KiCad header has
identical column spacing. Its shaft centers are on GLB Z = ±1.27 mm. The
CodePawl mesh centers the component and grounds the solder pin ends, so the
model rotates +90° about local Y and translates −3.00 mm along Y to place the
lower housing face on the footprint. The join target sits midway between the
pin ends at 8.54 mm above that face. The two-pin model is mechanically symmetric
and its mating direction is local +Y. Back placement mirrors the footprint’s
local X and reverses the mounting normal before board rotation.

The unmodified GLB is available separately from
[CodePawl’s pinned engine tier](https://huggingface.co/datasets/codepawl/kicad-3d-glb/resolve/a0781948aa2016bf76cd04011dc1f7f6950d7b6a/engine/Connector_PinHeader_2.54mm__PinHeader_1x02_P2.54mm_Vertical/Connector_PinHeader_2.54mm__PinHeader_1x02_P2.54mm_Vertical.glb).
SHA-256 `87e63423516b56c795b3a03c58f981094ac69b9f3ca396e41949f6ec21a9ee6e`.
KiCad Librarians and contributors, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
When the model is in an export, the source and license are recorded in the
assembly node. The source dataset distributes the model as
`Connector_PinHeader_2.54mm.3dshapes/PinHeader_1x02_P2.54mm_Vertical.step`.

## Building

Run `trunk build --release --locked` from `apps/pcbcraft-web` with Node 24/npm
on PATH. Trunk builds the pinned browser assembly bundle before packaging.
The independent transform test runs with `npm test` under
`apps/pcbcraft-web/assembly`.
