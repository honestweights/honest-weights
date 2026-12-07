# Fonts

Three typefaces, each under the SIL Open Font License 1.1 with no reserved font name, so they may be cut down and converted. Each licence is beside its font.

| File here | Typeface | Used for | Kept |
| --- | --- | --- | --- |
| `newsreader.woff2` | Newsreader, by Production Type | Headlines and the one large figure on a result | Weights 400 to 500, optical sizes 16 to 72 |
| `hanken-grotesk.woff2` | Hanken Grotesk, by Hanken Design Co. | All text, navigation, buttons and labels | Weights 400 to 700 |
| `martian-mono.woff2` | Martian Mono, by Evil Martians | Numbers in tables, on the chart's axis, and commands | Width 87.5%, weights 400 to 500 |

Together they are 109,360 bytes.

## Where they came from

The variable fonts in `google/fonts` at commit `4662aa0`: `ofl/newsreader/Newsreader[opsz,wght].ttf`, `ofl/hankengrotesk/HankenGrotesk[wght].ttf` and `ofl/martianmono/MartianMono[wdth,wght].ttf`.

## How they were cut down

With `fonttools` 4.69 (and `brotli`), which are tools for making the files and not something the project depends on:

```bash
fonttools varLib.instancer Newsreader.ttf wght=400:500 opsz=16:72 -o n.ttf
fonttools varLib.instancer HankenGrotesk.ttf wght=400:700 -o h.ttf
fonttools varLib.instancer MartianMono.ttf wdth=87.5 wght=400:500 -o m.ttf
```

then, for each, kept to Basic Latin, Latin-1 and a few marks of punctuation:

```bash
pyftsubset n.ttf --flavor=woff2 --no-hinting --desubroutinize \
  --unicodes="U+0020-007E,U+00A0-00FF,U+2013,U+2014,U+2018,U+2019,U+201C,U+201D,U+2022,U+2026,U+2212,U+2192" \
  --layout-features="kern,liga,calt,ccmp,locl,mark,mkmk,tnum,lnum,pnum,onum,zero,case" \
  --output-file=newsreader.woff2
```

There is no italic. Nothing in the pages is set in italic.
