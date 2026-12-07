# What works where

Every device and browser the measuring page has been tried on, including the ones that failed. Each row is a real run by a named person (the maintainer, or a friend in the first private test, with their permission). The figures themselves are in the record; this page is about whether the page *works*.

Last updated 7 December 2026.

## The browser test (`measure.html`, SmolLM2-135M, 182 MB)

| Device | System | Browser | Ran on | What happened |
| --- | --- | --- | --- | --- |
| Apple M4 Mac (the reference) | macOS | Chrome | graphics chip | Agrees. About 3 seconds after the download. |
| Apple M4 Mac | macOS | Chrome | processor | Agrees. About 32 seconds. |
| Apple M4 Mac | macOS | Safari | processor | Agrees. Safari offered the page no graphics chip (WebGPU), so it used the processor. |
| iPad Air 11-inch (M2) | iPadOS 18.7 | Safari | processor | Agrees. A few minutes, on battery. |
| A Windows computer with built-in AMD Radeon Graphics and a separate graphics card | Windows | Chrome | built-in AMD graphics | Agrees. The separate card was never offered to the page: asking for the high-performance chip, and setting Chrome to High performance in Windows, both left it on the built-in chip. Not yet known whether it is a desktop with the screen plugged into the motherboard. |
| A laptop with an AMD Ryzen 5 3550H (built-in Radeon Vega graphics) | Windows | Brave 158 | processor | Agrees. About 90 seconds. Brave hides the graphics chip's name (it reports just "Brave", to resist fingerprinting) and offered the page no graphics chip. Sent in by a tester through "Add it to the record". |
| An iPhone (model not recorded) | iOS | Safari | processor | **Failed.** Safari closed the page twice while it was scoring ("A problem repeatedly occurred"): it ran out of memory. Since then iPhones are told before anything downloads that the test does not fit yet. |

Not tried yet: any separate AMD or NVIDIA graphics card in a browser, Intel graphics, Firefox, Edge, Brave on a machine where it does offer a graphics chip, Linux desktops, ChromeOS, Android.

## The command-line test (`native/crosscheck.mjs`, Qwen3 4B, 2.5 GB)

| Device | System | Ran on | What happened |
| --- | --- | --- | --- |
| Apple M4 Mac (the reference) | macOS | graphics chip and processor | Agrees. |
| GitHub's own machines: AMD EPYC (three kinds), ARM, Apple M1 and M2 Pro (virtual) | Linux, Windows, macOS | processor or graphics chip | Agree, on every pull request that touches the native app. |
| NVIDIA Tesla T4 (Google Colab) | Linux | graphics card | Agrees, after building the CUDA library on the machine: the ready-made one crashed on its driver (580.82.07). The app now checks the card first and explains such a crash instead of dying. |

If you try it on something not listed here, whatever happens, please [open an issue](https://github.com/patrickballard/gpu-swarm/issues/new/choose): a failure is as useful as a success.
