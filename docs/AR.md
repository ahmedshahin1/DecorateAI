# 3-D and AR ("View in your room")

What a customer gets: a real SFD product, in 3-D on any device, and standing in their own room at its real size on a phone that supports AR.
No model is made on request: every file is prepared by us, checked, and shipped (`public/view3d/`). Customers install nothing.

## How a model is made (`pnpm ar:build`)

1. `scripts/ar/items.ts` names the exact product and variant. Name, SKU, size and photos come from the shop export and the approved price list; nothing is typed in by hand except the camera tilt read from the photo and the notes about what the photo cannot show.
2. The shape comes from the product's own photo. Round pieces are *turned from their outline* (`scripts/ar/turned.ts`); three pieces were reconstructed with TripoSR. SFD's shop has no CAD or 3-D files and rarely a second angle; if SFD can supply them, geometry can be measured instead of derived.
3. The model is brought to the exact catalog size in metres (`fitGlb`). A model that would need more than 12% stretching is **refused**, because then the photo does not show that size.
4. An independent check photographs the model with a virtual camera and compares its silhouette with the photo (`scripts/ar/silhouette.ts`). Under 93% overlap: **refused**.
5. A GLB (web, Android) and a USDZ (iPhone, iPad) are written. `scripts/ar/check-usdz.py` opens each USDZ with Pixar's own library, runs its validators and compares the size with the record.
6. Six views of the model are looked at next to the photo (`scripts/ar/sheet.mjs`) before the files are committed.

One refused item stops the whole build, so nothing unapproved can slip into `products.json`.

## Approved now (12 products, 14 sizes)

| Product | SKU | Variant | W × D × H cm | Stands on | Method | Outline match | Stretch needed | GLB / USDZ | Not known from the photo |
|---|---|---|---|---|---|---|---|---|---|
| Nero Side Table | TB410019 | 38858 | 38 × 38 × 40 | floor | photo → 3-D (TripoSR) | 96.4% | +1.0% | 1.21 / 2.66 MB | back |
| Pilon Coffee Table | TB410065 | 43555 | 90 × 90 × 45 | floor | photo → 3-D (TripoSR) | 96.2% | -0.3% | 0.40 / 0.73 MB | back, tiles |
| Capri Botanical Pot | — | 45902 | 40 × 40 × 60 | floor | photo → 3-D (TripoSR) | 98.4% | -6.6% | 1.40 / 3.04 MB | back |
| Tiba Side Table | TB410007 | 38841 | 38 × 38 × 70 | floor | turned from the outline | 95.5% | -7.5% | 0.44 / 0.61 MB | back |
| Atlas Coffee Table | TB410054 | 43554 | 110 × 110 × 45 | floor | turned from the outline | 94.4% | +4.3% | 0.48 / 0.78 MB | back, balls |
| Nova Lamp | 710006 | 43525 | 33 × 33 × 55 | table | turned from the outline | 97.8% | +1.4% | 0.36 / 0.61 MB | back, shade_light |
| Terrazo Wall Light | 510006 | 43534 | 20 × 10 × 30 | wall | turned from the outline | 98.8% | +1.2% | 0.37 / 0.49 MB | wall_depth |
| Fresco Planter Pot | — | 45412 | 45 × 45 × 80 | floor | turned from the outline | 99.3% | +2.1% | 0.62 / 0.85 MB | back, inside |
| Bolya Planter Pot | P1365 | 11505 | 40 × 40 × 50 | floor | turned from the outline | 96.8% | +5.8% | 0.79 / 1.08 MB | back, inside |
| Bolya Planter Pot | P1365 | 11572 | 60 × 60 × 70 | floor | turned from the outline | 97.6% | -1.3% | 0.77 / 1.04 MB | back, inside |
| Bolya Planter Pot | P1365 | 11506 | 77 × 77 × 93 | floor | turned from the outline | 97.6% | +2.2% | 0.76 / 1.02 MB | back, inside |
| Ribora Sink | S112 | 43546 | 55 × 55 × 83 | floor | turned from the outline | 94.9% | +6.0% | 0.77 / 1.12 MB | back, inside |
| Conno Planter Pot | P1322 | 43387 | 70 × 70 × 60 | floor | turned from the outline | 94.3% | +10.2% | 0.17 / 0.23 MB | back, inside |
| Trio Pendant | P410027 | 43463 | 18 × 18 × 30 | ceiling | turned from the outline | 98.3% | -1.6% | 0.20 / 0.38 MB | back |

`back`: the back repeats the front. `inside`: wall thickness and inner depth are estimates. `wall_depth`: the catalog gives no depth, 10 cm is assumed. `balls`: position and size of the balls measured from the photo. `tiles`: the surface is a sample of the real material. `shade_light`: the lamp does not light the room. The viewer tells the customer the same things in plain words.
Overall sizes are the merchant's. The surface colour comes from one photo, so real light can make it look different.

## Refused, and why

- Rovano Sink: the photo needs 17% stretching to reach the catalog size. Soluna Lamp: 14%, and an irregular foot.
- Kora, Strata, Axis, Rustica, Grainy, Nova Modern, Montara, Sandora, Tuscan Mirror: the photo does not match the size, or shows too little of the shape.
- Tiba 60 cm wide and Nero D55 H70: the shop has no photo of that size, and its shape differs.
- Lirra: its flutes would only be painted on, not real depth.

## What works on which device

| Device | What happens | State |
|---|---|---|
| iPhone, iPad (Safari) | Apple's own AR viewer opens our checked USDZ; resizing is switched off | file and link checked; **a real phone test is still needed** |
| Android with Google Play Services for AR (Chrome) | WebXR, or Google's Scene Viewer with resizing switched off. Scene Viewer needs a public https address | simulated only |
| Computer, other phones | turn the piece in 3-D; a QR code leads to the phone page once an address is set in `public/view3d/config.json` | verified in Chromium |

- Floor and table pieces are placed on level surfaces. Phones cannot tell a table from a floor for us; the text says where to point.
- The wall light asks Android for a wall. Apple's viewer decides by itself which surface it uses when a file names none, so on iPhone wall placement is unverified.
- Ceiling pieces have no AR button at all: no phone viewer supports ceilings.
- The camera picture stays on the phone; neither our page nor any server receives it. The page loads nothing from other servers.
- The QR code holds only the public product address: no project, account or key.
- A USDZ opened straight from the Files app has the right size, but there the viewer still lets people resize it with two fingers. From the page it does not.

## Checklist for the first test on a real iPhone (10 minutes)

Quickest look without a computer: open a `.usdz` file from `public/view3d/models/` in the iPhone's Files app and choose AR (points 1, 2, 4; here Apple lets
you resize the piece, so point 3 does not apply; 100 % is the true size).

Start: double-click `Test on my phone.cmd` on the Windows computer, type your e-mail address, scan the code, enter the PIN from the e-mail. Needed: a
tape measure and a well-lit floor with some pattern (a plain shiny floor is hard for every phone).

| # | Do | Right when |
|---|---|---|
| 1 | Open **Pilon Coffee Table**, press the AR button | the camera opens, the table stands on the floor, not in the air |
| 2 | Measure the table on the screen against the tape on the floor | about 90 cm wide, 45 cm high (a few cm off is the phone, not the model) |
| 3 | Try to make it larger with two fingers | the size does not change |
| 4 | Walk around it | it stays in place; the back repeats the front (we say so) |
| 5 | **Bolya Planter Pot**: compare 50, 70 and 93 cm height | each size is clearly different and matches the tape |
| 6 | **Nova Lamp** on a real table | stands on the table top, 55 cm high |
| 7 | **Terrazo Wall Light** | does it hang on the wall, or lie on the floor? Please tell us: unknown on iPhone |
| 8 | **Trio Pendant** | there is no AR button, only the 3-D view and a sentence why |
| 9 | Compare the colours with the shop photo | looks like the product |

Please note: iPhone model, iOS version, the numbers of the points that failed, one screen photo of each.

## Later

- **Several products at once, in the arrangement of the design**: Quick Look and Scene Viewer show one file. Possible path without an app: one combined file per design, made on our server from approved models only. Moving pieces separately needs a native ARKit/ARCore app.
- **Room scanning**: iPhone Pro (LiDAR, Apple RoomPlan) needs a native app; the room-measurement record already has a `device` source for it.
