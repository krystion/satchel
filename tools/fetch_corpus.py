#!/usr/bin/env python3
"""Download the Satchel library text from Wikipedia and Wikivoyage.

Writes raw/wikipedia.jsonl and raw/wikivoyage.jsonl, one article per line:
{"title", "pageid", "revid", "text"} where text is the plain-text extract with
"== Section ==" headings. Standard library only.

usage: python3 tools/fetch_corpus.py [--limit N] [--workers 6]
"""
import argparse
import json
import os
import sys
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

UA = 'satchel-library-build/1.0 (https://github.com/krystion/satchel)'
WP = 'https://en.wikipedia.org/w/api.php'
WV = 'https://en.wikivoyage.org/w/api.php'
HERE = os.path.dirname(os.path.abspath(__file__))

VITAL_SKIP = ('Article alerts', 'Draft', 'draft', 'Removed', 'Candidates')
VOYAGE_CATS = ['Category:Country articles', 'Category:Star articles', 'Category:Guide articles',
               'Category:Guide phrasebooks', 'Category:Usable phrasebooks', 'Category:Travel topics']


def api(base, **params):
    params.setdefault('format', 'json')
    params.setdefault('formatversion', '2')
    params.setdefault('maxlag', '5')
    url = base + '?' + urllib.parse.urlencode(params)
    for attempt in range(8):
        try:
            req = urllib.request.Request(url, headers={'user-agent': UA})
            with urllib.request.urlopen(req, timeout=60) as r:
                d = json.load(r)
            if 'error' in d:
                if d['error'].get('code') == 'maxlag':
                    time.sleep(5 + attempt * 3)
                    continue
                raise RuntimeError(d['error'])
            return d
        except Exception as e:  # network hiccups, 429, 5xx
            if attempt == 7:
                raise
            time.sleep(2 + attempt * 3)
            last = e
    raise RuntimeError(last)


def vital_titles():
    pages = []
    cont = {}
    while True:
        d = api(WP, action='query', list='allpages', apnamespace='4',
                apprefix='Vital articles/Level/4', aplimit='max', **cont)
        pages += [p['title'] for p in d['query']['allpages']]
        if 'continue' not in d:
            break
        cont = d['continue']
    pages = [p for p in pages if not any(s in p for s in VITAL_SKIP)]
    titles = set()
    for i in range(0, len(pages), 20):
        batch = pages[i:i + 20]
        cont = {}
        while True:
            d = api(WP, action='query', generator='links', titles='|'.join(batch),
                    gplnamespace='0', gpllimit='max', redirects='1', **cont)
            for p in d.get('query', {}).get('pages', []):
                if not p.get('missing') and p.get('ns') == 0:
                    titles.add(p['title'])
            if 'continue' not in d:
                break
            cont = d['continue']
    return titles


def category_titles(cat):
    out = []
    cont = {}
    while True:
        d = api(WV, action='query', list='categorymembers', cmtitle=cat, cmnamespace='0',
                cmlimit='max', **cont)
        out += [m['title'] for m in d['query']['categorymembers']]
        if 'continue' not in d:
            break
        cont = d['continue']
    return out


def extract(base, title):
    d = api(base, action='query', prop='extracts|info', explaintext='1',
            exsectionformat='wiki', redirects='1', titles=title)
    pages = d.get('query', {}).get('pages', [])
    if not pages or pages[0].get('missing'):
        return None
    p = pages[0]
    text = p.get('extract') or ''
    if len(text) < 200:
        return None
    return {'title': p['title'], 'pageid': p['pageid'], 'revid': p.get('lastrevid'), 'text': text}


def fetch_all(base, titles, path, workers):
    done = set()
    if os.path.exists(path):
        for line in open(path, encoding='utf-8'):
            try:
                done.add(json.loads(line)['request'])
            except Exception:
                pass
    todo = [t for t in titles if t not in done]
    print(f'{path}: {len(done)} cached, {len(todo)} to fetch', flush=True)
    with open(path, 'a', encoding='utf-8') as f, ThreadPoolExecutor(workers) as ex:
        for n, (t, art) in enumerate(zip(todo, ex.map(lambda t: safe_extract(base, t), todo))):
            rec = art or {'title': t, 'missing': True}
            rec['request'] = t
            f.write(json.dumps(rec, ensure_ascii=False) + '\n')
            if n % 500 == 0:
                print(f'  {n}/{len(todo)}', flush=True)
                f.flush()


def safe_extract(base, t):
    try:
        return extract(base, t)
    except Exception as e:
        print('  failed', t, e, file=sys.stderr)
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--workers', type=int, default=6)
    ap.add_argument('--out', default='raw')
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)

    extra = [l.strip() for l in open(os.path.join(HERE, 'extra_titles.txt'), encoding='utf-8')
             if l.strip() and not l.startswith('#')]
    wp = sorted(vital_titles() | set(extra))
    print('wikipedia titles', len(wp), flush=True)
    wv = []
    for c in VOYAGE_CATS:
        got = category_titles(c)
        print(c, len(got), flush=True)
        wv += got
    wv = sorted(set(wv))
    print('wikivoyage titles', len(wv), flush=True)
    if a.limit:
        wp, wv = wp[:a.limit], wv[:max(1, a.limit // 5)]
    json.dump({'wikipedia': wp, 'wikivoyage': wv}, open(os.path.join(a.out, 'titles.json'), 'w'))
    fetch_all(WP, wp, os.path.join(a.out, 'wikipedia.jsonl'), a.workers)
    fetch_all(WV, wv, os.path.join(a.out, 'wikivoyage.jsonl'), a.workers)


if __name__ == '__main__':
    main()
