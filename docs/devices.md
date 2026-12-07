# What works where

Every device and browser the measuring page has been tried on, including the ones that failed. Each row is a real run by a named person (the maintainer, or a friend in the first private test, with their permission). The figures themselves are in the record; this page is about whether the page *works*.

Last updated 7 December 2026.

## The small browser test (`measure.html`, SmolLM2-135M, 182 MB)

| Device | System | Browser | Ran on | What happened |
| --- | --- | --- | --- | --- |
| Apple M4 Mac (the reference) | macOS | Chrome | graphics chip | Agrees. About 3 seconds after the download. |
| Apple M4 Mac | macOS | Chrome | processor | Agrees. About 32 seconds. |
| Apple M4 Mac | macOS | Safari | processor | Agrees. Safari offered the page no graphics chip (WebGPU), so it used the processor. |
| iPad Air 11-inch (M2) | iPadOS 18.7 | Safari | processor | Agrees. A few minutes, on battery. |
| A Windows computer with built-in AMD Radeon Graphics and a separate graphics card | Windows | Chrome | built-in AMD graphics | Agrees. The separate card was never offered to the page: asking for the high-performance chip, and setting Chrome to High performance in Windows, both left it on the built-in chip. Not yet known whether it is a desktop with the screen plugged into the motherboard. |
| A laptop with an AMD Ryzen 5 3550H | Windows | Brave 158 | processor | Agrees. About 90 seconds. Sent in by a tester through "Add it to the record". |
| The same laptop's built-in AMD Radeon Vega 8 graphics | Windows | Brave 158 | graphics chip | Agrees, about 15 times faster than its processor (1.7 s to check, 5 s to write). Brave hides the chip's name (it reports just "Brave", to resist fingerprinting), but it does let the page use the chip. The first AMD graphics on the record. Sent in by the same tester. |
| The same laptop's built-in AMD Radeon Vega 8 graphics | Windows | Firefox 161 | graphics chip | Agrees: the first Firefox run. Firefox reported the chip as "Radeon R9 200 Series", a generic name it gives many AMD chips, so the reviewer named the row from the tester's description. Checking took 11.4 s, against 1.7 s in Brave on the same chip. |
| An iPhone (model not recorded) | iOS | Safari | processor | **Failed.** Safari closed the page twice while it was scoring ("A problem repeatedly occurred"): it ran out of memory. Since then iPhones are told before anything downloads that the test does not fit yet. |

Not tried yet: any separate AMD or NVIDIA graphics card in a browser, Intel graphics, Edge, Linux desktops, ChromeOS, Android.

## The swarm's model in a browser (`measure.html?test=qwen3.5-2b-q4-web-1`, Qwen3.5-2B, 1.5 GB)

The model the live swarm will run. It needs a graphics chip: its compact word table has no processor version in the browser's runtime (onnxruntime-web has no CPU kernel for `GatherBlockQuantized`), so the page says so instead of trying.

| Device | System | Browser | Ran on | What happened |
| --- | --- | --- | --- | --- |
| Apple M4 Mac (the reference) | macOS | Chrome | graphics chip | Writes about 25 to 38 word pieces a second, and scores an answer in under a second. Honest answers re-scored on the same chip at most 0.15 from the model's first choice. |
| Apple M4 Mac | macOS | Chrome | processor | **Cannot run**, as above. |

Whether graphics chips from different makers agree on this model is the open question this test answers. AMD, NVIDIA and Intel runs are wanted most.

## The command-line test (`native/crosscheck.mjs`, Qwen3 4B, 2.5 GB)

| Device | System | Ran on | What happened |
| --- | --- | --- | --- |
| Apple M4 Mac (the reference) | macOS | graphics chip and processor | Agrees. |
| GitHub's own machines: AMD EPYC (three kinds), ARM, Apple M1 and M2 Pro (virtual) | Linux, Windows, macOS | processor or graphics chip | Agree, on every pull request that touches the native app. |
| NVIDIA Tesla T4 (Google Colab) | Linux | graphics card | Agrees, after building the CUDA library on the machine: the ready-made one crashed on its driver (580.82.07). The app now checks the card first and explains such a crash instead of dying. |

If you try it on something not listed here, whatever happens, please [open an issue](https://github.com/honestweights/honest-weights/issues/new/choose): a failure is as useful as a success.
