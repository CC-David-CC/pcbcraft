# PCBCraft WebOS qualification

In WebOS open **Electronics → PCBCraft**. The browser entry is `apps/pcbcraft-web`. Build with the `wasm32-unknown-unknown` Rust target and the wasm-bindgen version in Cargo.lock.

```sh
cd apps/pcbcraft-web
trunk build --release --locked --filehash=false
```

Package the JavaScript, WASM and generated helper modules together. The viewer keeps those files under a path keyed to the source pin and uses an external startup module for the site’s content policy. The viewer source pin, installed digest and rollback are recorded in WebOS.

## Use PCBCraft on the Galaxy S10+

1. In a new schematic, tap **Symbol** in Capture, choose Battery, turn off repeat placement and tap **Place**. Tap the schematic to place it.
2. Tap the Save icon, choose a folder in My Files and give the project a name. Save suggests `Untitled.pc` and adds `.pc` to a bare name. Close PCBCraft, select the file in My Files and tap **Open**. The battery remains editable.
3. Open `examples/dual-led.pc` from My Files. Choose **PCB Layout** from the workspace switcher. The whole board is visible on first open. Tap a footprint and open **Properties** to inspect its reference, connections, X, Y, rotation and side. To reach **Move**, drag the horizontal ribbon scrollbar. Tap **Move**, tap the new position, then save.

The physical Chrome 158.0.8127.92 test ran at 411 CSS pixels wide. Guest files reopened in temporary My Files on the hosted site. In a fresh signed-in session on the isolated copy of the same viewer, the battery project reopened from the server. The phone also moved C1 and reopened that exact board revision. C1 moved from (−3,000,000, 6,000,000) nm to (−2,794,000, 5,588,000) nm. All 82 tracks remained in the saved board. The signed-in Save dialog worked with the Android keyboard visible.

![Battery schematic reopened from My Files on the Galaxy S10+](s10-battery-reopen.png)

![Routed PCB and its outline framed on first open](s10-board-fit.png)

![Footprint Properties expanded to show the position and side fields](s10-board-properties.png)

## Desktop and tablet checks

| Workflow | Result |
| --- | --- |
| Open an existing `.pc` through My Files | Passed with the routed Dual LED example. |
| Save As an independent native project | Passed with an explicit `.pc` suffix. The original server revision stayed the same. |
| Edit schematic geometry and save | Passed. Repositioned R1 and verified the saved symbol position. |
| Switch to PCB Layout and inspect the fitted board | Passed. The board has 14 footprints, 82 tracks and 11 vias. |
| Reposition a footprint and save | Passed. A short C1 move produced the same board record as the phone. |
| Undo and redo an edit | Passed. Saved revisions restored the original board and then the edited board. |
| Run board rules | Passed. DRC reported no problems for this example under its current rules. |
| Export fabrication files | Passed. The ZIP contained nine Gerber files and an Excellon drill file. Every member matched the manifest hash. |
| Browse the Parts Library | Passed. WebOS displays project-pinned and built-in collections in the library workspace. |
| Create a new routed copper connection | Unverified in this qualification. |
| Author a new native part or footprint definition | Unverified in this qualification. |

Desktop Chromium 158.0.8127.36 passed nine of eleven representative workflows. A Chromium touch tablet emulation at 820 × 1050 opened the same schematic and board and kept the WebOS app bar accessible. Phone landscape is part of the later inventory pass.

## Release

The tested app source is `407944c8cc33b063cde24fcf48cc9ade8cfe5621` and the live viewer is `7b60d3f1cbf85dd49e5e5c2420e7a1c3319ef905de2de811d24cbde31ade9570`. The hosted S10+ replay used the schematic and temporary Files workflow. The hosted desktop replay opened the board and verified the fabrication archive. The exact local viewer also passed the signed-in board edit and fresh reopen. The release verifier matched 13 updated HTTPS paths. Find the rollback in the WebOS release record.
