# Satchel

Offline research on an iPhone. Satchel keeps about 12,000 articles from Wikipedia and Wikivoyage on the phone, searches them, and has a small language model write a short answer that cites the passages it used. Once it is set up it makes no network requests at all, so it works in airplane mode, on a mountain, or abroad without a SIM.

Live app: https://krystion.github.io/satchel/
Test runs (timings, transcripts, request counts with the network off): https://krystion.github.io/satchel/proof.html

## Installing on iPhone

1. Open https://krystion.github.io/satchel/ in Safari.
2. Share, then Add to Home Screen. Open Satchel from the icon. Home Screen apps get their own storage on iOS, so the next steps have to happen inside the installed app, not in a Safari tab.
3. Setup, Save library (about 150 MB, Wi-Fi recommended).
4. Setup, pick a writer and tap Download:
   - Qwen3.5 0.8B, 533 MB, any iPhone on iOS 17 or later.
   - Qwen3.5 2B, 1.28 GB, iPhones with 8 GB of memory (15 Pro and later).
5. Turn on airplane mode and ask something.

It is a web app because that is the one way to put code on an iPhone without the App Store or a Mac. It also means anyone can check it in a browser, with any phone or none.

## What is in the library

- Wikipedia: the 10,000 Level 4 vital articles, plus about 240 practical ones (first aid, water purification, navigation, weather, travel health, repairs). Lead and first sections, up to about 9,000 characters each.
- Wikivoyage: every country article, all Star and Guide destination articles, travel topics, and the Guide and Usable phrasebooks.
- Text as of the build date, with the revision id of every article shown in the reader and a link to the original. Article text is CC BY-SA 4.0 by the Wikipedia and Wikivoyage contributors.

## How an answer is made

1. The question is split into words, plurals and simple endings folded, stop words dropped. Comparisons ("X vs Y", "difference between X and Y", "compare X and Y") are searched as two questions and the results interleaved, so both sides show up.
2. BM25 over 300,000-odd passages, with the article title counted into each passage and a boost when the question names an article. The index is packed (varint postings, about 30 MB) and loaded into a Web Worker.
3. Sources only mode picks the sentences that carry the question's rarest words and cites them. This is instant and needs no model.
4. With a writer, the top 5 or 6 passages go to Qwen3.5 through llama.cpp compiled to WebAssembly ([wllama](https://github.com/ngxson/wllama) 3.13, MIT). WebGPU is used when Safari has it (iOS 26), otherwise the CPU. Prompts tell the model to answer only from the numbered sources, cite them as [n], say when the library does not cover the question, and repeat only first-aid steps that are in the text.
5. Numbers in the answer become links to the passage, which opens in the reader with the passage highlighted.

A service worker serves every file from Cache Storage and adds the cross-origin isolation headers that let llama.cpp use several threads. Model files are stored in the Origin Private File System. Storage is marked persistent where the browser allows it.

## Limits

- A 0.8B or 2B model is not a frontier model. It is good at restating and combining what the passages say, and weak at multi-step reasoning. Search quality matters more than the model, which is why the sources are always listed under the answer.
- The library is the lead and early sections of each article, not full text.
- iOS can evict web app storage when the phone is very short on space. Setup shows whether the system has agreed to keep it.
- The test runs are from WebKit and Chromium on Linux at iPhone screen size, CPU only. They are not from a physical iPhone.

## Building it yourself

```
python3 tools/fetch_corpus.py --out raw        # about 12,000 API requests, 20 to 40 minutes
node tools/build-index.mjs raw data            # passages, index, document list
node tools/eval.mjs data                       # retrieval check on 50 questions
sh tools/fetch_vendor.sh vendor                # llama.cpp WebAssembly runtime
python3 -m http.server                         # then open http://localhost:8000
```

`npm run build` (tools/ci-build.sh) does all of this, assembles `dist/`, and runs `tests/e2e.mjs` (Playwright, iPhone 15 viewport, network off after setup). The Pages workflow runs it on every push and publishes the site with the test results.

## Licence

Code: MIT. Library text: CC BY-SA 4.0, Wikipedia and Wikivoyage contributors. Models: Apache 2.0 (Qwen3.5, quantised by Unsloth).
