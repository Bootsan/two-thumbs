#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Build extension/words.db, the French and English word list behind the suggestions.

  python3 build_words.py candidates DIR   writes DIR/candidates_{fr,en}.txt
  python3 build_words.py check DIR        writes DIR/known_{fr,en}.txt (needs pyenchant and the
                                          fr_FR and en_US Hunspell dictionaries)
  python3 build_words.py build DIR OUT    writes the database

DIR holds:
  os_fr.txt, os_en.txt   content/2018/{fr,en}/*_full.txt from github.com/hermitdave/FrequencyWords
  big/fre-XX.tsv, big/eng-fiction-XX.tsv
                         Google Books Ngram 2012 word pairs since 1980, "a b<TAB>count"
The spelling dictionaries only decide which words to keep and where capitals go.
"""
import glob
import math
import os
import re
import sqlite3
import struct
import sys
import unicodedata
from collections import defaultdict
from multiprocessing import Pool

SIZE = {"fr": 70000, "en": 50000}
BOOKS = {"fr": "fre", "en": "eng-fiction"}
SPOKEN = 0.7  # weight of film subtitles against books: people type the way they talk
NONE = -9900
WORD = re.compile(r"[a-zà-öø-ÿœæ]+(?:['’-][a-zà-öø-ÿœæ]+)*'?")
ELISIONS = ("l'", "d'", "j'", "n'", "m'", "t'", "s'", "c'", "qu'", "jusqu'", "lorsqu'", "puisqu'")
SUFFIXES = ("'s", "'m", "'re", "'ve", "'ll", "'d")
SUBJECTS = ("i", "you", "he", "she", "it", "we", "they", "that", "what", "there", "here", "who",
            "where", "how", "let")
NEGATIONS = ("don", "didn", "doesn", "isn", "wasn", "aren", "weren", "haven", "hasn", "hadn",
             "couldn", "wouldn", "shouldn", "won", "ain")
OLD_SPELLINGS = ("to-day", "to-night", "to-morrow")
# Everyday words that books and subtitles up to 2018 barely know.
MODERN = {
    "fr": """appli applis smartphone smartphones tablette tablettes wifi bluetooth mail mails sms mms
        email emails notif notifs selfie selfies hashtag tweet story podcast podcasts streaming
        télétravail visio visioconférence covid covoiturage trottinette emoji emojis gif gifs
        navigateur onglet onglets clavier écran capture mot-de-passe identifiant connexion
        télécharger installer désinstaller redémarrer mise-à-jour tuto tutos vidéo vidéos playlist
        spoiler blog forum drive cloud serveur routeur firmware linux android github week-end
        rdv ok merci coucou bisous mdr stp svp
        dispo resto boulot ordi aprem perso info infos pro coloc""",
    "en": """app apps smartphone smartphones tablet tablets wifi bluetooth email emails selfie selfies
        hashtag tweet podcast podcasts streaming covid lockdown emoji emojis gif gifs browser tab tabs
        keyboard touchscreen screenshot username password login logout download upload install
        uninstall reboot update updates playlist spoiler blog cloud server router firmware linux
        android github online offline lol ok okay thanks btw asap""",
}


def key(word):
    word = word.lower().replace("œ", "oe").replace("æ", "ae")
    return "".join(c for c in unicodedata.normalize("NFD", word)
                   if c.isalpha() and not unicodedata.combining(c))


def read_books(folder, lang):
    """Counts of first words, pairs, capitals, small letters, and sentence starts."""
    first, pairs = defaultdict(int), defaultdict(int)
    capital, small, start = defaultdict(int), defaultdict(int), defaultdict(int)
    for path in glob.glob(f"{folder}/big/{BOOKS[lang]}-*.tsv"):
        with open(path, encoding="utf-8", errors="replace") as lines:
            for line in lines:
                text, count = line.rstrip("\n").rsplit("\t", 1)
                a, _, b = text.replace("’", "'").partition(" ")
                count, la, lb = int(count), a.lower(), b.lower()
                if not WORD.fullmatch(la):
                    continue
                first[la] += count
                if a != la and a[1:] == la[1:]:
                    start[la] += count
                if lb in SUFFIXES:
                    pairs[la, lb] += count
                if not WORD.fullmatch(lb):
                    continue
                if b == lb:
                    small[lb] += count
                elif b[1:] == lb[1:]:
                    capital[lb] += count
                pairs[la, lb] += count
    return first, pairs, capital, small, start


def read_subtitles(folder, lang):
    counts = {}
    with open(f"{folder}/os_{lang}.txt", encoding="utf-8") as lines:
        for line in lines:
            word, count = line.rsplit(" ", 1)
            if int(count) < 5:
                break
            counts[word] = int(count)
    return counts


def candidates(folder, lang):
    words = {w for w in read_subtitles(folder, lang) if WORD.fullmatch(w)}
    words |= {w for w, n in read_books(folder, lang)[0].items() if n >= 2000}
    with open(f"{folder}/candidates_{lang}.txt", "w", encoding="utf-8") as out:
        out.write("\n".join(sorted(words)))


def check(folder, lang):
    import enchant
    spelling = enchant.Dict({"fr": "fr_FR", "en": "en_US"}[lang])
    with open(f"{folder}/candidates_{lang}.txt", encoding="utf-8") as lines, \
            open(f"{folder}/known_{lang}.txt", "w", encoding="utf-8") as out:
        for word in lines.read().split("\n"):
            if not word or len(word) > 24:
                continue
            for form in (word, word[:1].upper() + word[1:], word.upper()):
                if (form != word.upper() or form == word or len(word) <= 5) and spelling.check(form):
                    out.write(form + "\n")
                    break


def english_contractions(spoken, first, pairs):
    """Both sources cut "don't" and "it's" in two: put them back together."""
    whole = {}
    left = spoken.get("'t", 0)
    for stem in NEGATIONS:
        whole[stem + "'t"] = spoken.get(stem, 0)
        left -= spoken.get(stem, 0)
    whole["can't"] = max(left, 0)
    for suffix in SUFFIXES:
        shares = {s: pairs[s, suffix] for s in SUBJECTS if pairs[s, suffix]}
        total = sum(shares.values())
        for subject, count in shares.items():
            whole[subject + suffix] = spoken.get(suffix, 0) * count / total
    return whole


def language(folder, lang):
    with open(f"{folder}/known_{lang}.txt", encoding="utf-8") as lines:
        known = {w.lower(): w for w in lines.read().split("\n") if w}
    first, pairs, capital, small, start = read_books(folder, lang)
    spoken = read_subtitles(folder, lang)
    all_spoken, all_books = sum(spoken.values()), sum(first.values())
    if lang == "en":
        whole = english_contractions(spoken, first, pairs)
        for stem in NEGATIONS:
            spoken.pop(stem, None)
        spoken["won"] = whole["won't"] * 0.15
        whole["won't"] *= 0.85
        for word, count in whole.items():
            if count:
                spoken[word] = count
                first[word] = count * all_books / all_spoken
                known.setdefault(word, word)

    words = {}
    for word in spoken.keys() | first.keys():
        if not WORD.fullmatch(word) or len(word) == 1 and word not in ("à", "a", "y", "ô", "i"):
            continue
        p = SPOKEN * spoken.get(word, 0) / all_spoken + (1 - SPOKEN) * first.get(word, 0) / all_books
        # Unknown to the dictionary: kept only when both sources use it a lot, like some names.
        if word in known or len(word) > 2 and spoken.get(word, 0) / all_spoken > 4e-6 and first.get(word, 0) / all_books > 1e-6:
            words[word] = p
    if lang == "fr":
        for word, count in first.items():
            before, _, after = word.rpartition("'")
            if before + "'" in ELISIONS + ("quelqu'", "aujourd'") and after in known and count >= 3000:
                words[word] = count / all_books
        words["aujourd'hui"] = max(words.get("aujourd'hui", 0), 3e-4)
        for elision in ELISIONS:
            words.pop(elision, None)
    else:
        words = {w: p for w, p in words.items() if not w.endswith("'") and w not in OLD_SPELLINGS}
    for word in MODERN[lang].split():
        if "-" not in word or word == "week-end":
            words[word] = max(words.get(word, 0), 1.5e-5)
    words = dict(sorted(words.items(), key=lambda item: -item[1])[:SIZE[lang]])

    def written(word):
        if lang == "en" and (word == "i" or word.startswith("i'")):
            return "I" + word[1:]
        if known.get(word, word) != word:
            return known[word]
        if capital[word] > 4 * small[word] and capital[word] > 2000 or \
                word not in known and capital[word] > 2 * small[word] + 300:
            return word[:1].upper() + word[1:]
        return word

    after = defaultdict(list)
    for (a, b), count in pairs.items():
        if b in words and first[a]:
            after[a].append((count / first[a], b))
    nexts = {a: sorted(v, reverse=True)[:14] for a, v in after.items() if first[a] > 2000}
    if lang == "fr":
        for elision in ELISIONS:
            found = [(n, w[len(elision):]) for w, n in first.items()
                     if w.startswith(elision) and w[len(elision):] in words]
            total = sum(n for n, _ in found)
            if total:
                nexts[elision] = sorted(((n / total, w) for n, w in found), reverse=True)[:14]
    starts = {w: n for w, n in start.items() if w in words and (written(w) == w or w == "i")}
    total = sum(starts.values())
    nexts[""] = sorted(((n / total, w) for w, n in starts.items()), reverse=True)[:14]
    return {w: (written(w), math.log10(p)) for w, p in words.items()}, nexts


def each_language(work, folder):
    with Pool(len(SIZE)) as pool:
        return pool.starmap(work, [(folder, lang) for lang in SIZE])


def build(folder, out):
    langs = dict(zip(SIZE, each_language(language, folder)))
    fr, en = langs["fr"][0], langs["en"][0]
    if os.path.exists(out):
        os.remove(out)
    db = sqlite3.connect(out)
    db.executescript("""
        create table words(id integer primary key, key text, word text, fr int, en int);
        create table prefixes(key text primary key, ids blob) without rowid;
        create table nexts(word text, lang text, ids blob, primary key(word, lang)) without rowid;
        create table about(key text primary key, value text);""")
    ids, rows, prefixes = {}, [], defaultdict(list)
    for i, word in enumerate(sorted(fr.keys() | en.keys()), 1):
        a, b = fr.get(word), en.get(word)
        shown = (a if a and (not b or a[1] >= b[1]) else b)[0]
        ids[word] = i
        rows.append((i, key(word), shown, round(a[1] * 1000) if a else NONE,
                     round(b[1] * 1000) if b else NONE))
    db.executemany("insert into words values(?,?,?,?,?)", rows)
    for row in rows:
        for size in range(1, min(3, len(row[1])) + 1):
            prefixes[row[1][:size]].append(row)
    for start, found in prefixes.items():
        best = []
        for column in (3, 4):
            best += [r[0] for r in sorted(found, key=lambda r: -r[column])[:14] if r[column] > NONE]
        best = list(dict.fromkeys(best))
        db.execute("insert into prefixes values(?,?)", (start, struct.pack(f"<{len(best)}I", *best)))
    for lang, (_, nexts) in langs.items():
        db.executemany("insert into nexts values(?,?,?)", (
            (word, lang, b"".join(struct.pack("<Ih", ids[w], max(NONE, round(math.log10(p) * 1000)))
                                  for p, w in found)) for word, found in nexts.items()))
    db.execute("create index by_key on words(key)")
    db.execute("insert into about values('license', 'CC BY-SA 4.0, see DATA-LICENSE.md')")
    db.execute("insert into about values('sources', 'FrequencyWords by Hermit Dave (OpenSubtitles "
               "2018), Google Books Ngram 2012')")
    db.commit()
    db.execute("vacuum")
    db.close()
    print(len(rows), "words,", os.path.getsize(out) // 1000, "kB")


if __name__ == "__main__":
    step, data = sys.argv[1:3]
    if step == "build":
        build(data, sys.argv[3])
    else:
        each_language({"candidates": candidates, "check": check}[step], data)
