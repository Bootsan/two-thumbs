#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Suggests French and English words for the keyboard.

Reads JSON lines, answers in JSON. Nothing leaves the machine.
  {"n": 1, "before": "text before the cursor"}  -> {"n": 1, "words": ["texture", ...]}
  {"learn": "word"}                             remembers a typed word
  {"neighbours": {"a": "qsz", ...}}             which keys touch each other on this layout
"replace": true asks for words that could take the place of the last one, even if it is right.
"shift": true asks for a capital on the next word (Shift key active).
Options: --languages fr,en   or   --forget to erase the learned words.
"""
import json
import math
import os
import re
import sqlite3
import struct
import sys
import unicodedata

HERE = os.path.dirname(os.path.abspath(__file__))
LEARNED = os.path.join(os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share"),
                       "two-thumbs", "learned.db")
LANGUAGES = ("fr", "en")
NONE = -9.9  # word unknown in that language
TOKEN = re.compile(r"[^\W\d_]+(?:['’-][^\W\d_]+)*['’]?$")
WORD = re.compile(r"[^\W\d_]+(?:['’-][^\W\d_]+)*['’]?")
ELISION = re.compile(r"^((?:[ldjnmtsc]|qu|jusqu|lorsqu|puisqu|quoiqu)')(.*)$", re.I)
NO_APOSTROPHE = re.compile(r"^(qu|[ldjnmtsc])([aeiouyhàâéèêëîïôûœ].*)$", re.I)
QWERTY = {
    "q": "wa", "w": "qes", "e": "wrd", "r": "etf", "t": "ryg", "y": "tuh", "u": "yij", "i": "uok",
    "o": "ipl", "p": "o", "a": "qsz", "s": "awdzx", "d": "serfcx", "f": "drtgvc", "g": "ftyhbv",
    "h": "gyujnb", "j": "huikmn", "k": "jiolm", "l": "kop", "z": "asx", "x": "zsdc", "c": "xdfv",
    "v": "cfgb", "b": "vghn", "n": "bhjm", "m": "njk",
}
ALPHABET = "abcdefghijklmnopqrstuvwxyz"
# Cost of each kind of typo, in powers of 10.
NEIGHBOUR, SWAPPED, DOUBLED, EXTRA, MISSING, FIRST = 1.5, 1.6, 1.1, 2.1, 1.9, 0.8
NEXT_SHARE = 0.65  # weight of the previous word against the plain frequency


def key(word):
    word = word.lower().replace("œ", "oe").replace("æ", "ae")
    return "".join(c for c in unicodedata.normalize("NFD", word)
                   if c.isalpha() and not unicodedata.combining(c))


def accents(word):
    return sum(unicodedata.combining(c) != 0 for c in unicodedata.normalize("NFD", word))


class Engine:
    def __init__(self, database=os.path.join(HERE, "words.db"), learned=LEARNED, languages=LANGUAGES):
        self.db = sqlite3.connect(f"file:{database}?mode=ro&immutable=1", uri=True)
        self.languages = languages
        self.neighbours = QWERTY
        self.known_cache = {}
        self.nexts_cache = {}
        self.learned = {}
        self.learned_db = None
        if learned:
            self._open_learned(learned)

    def _open_learned(self, path):
        try:
            os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
            self.learned_db = sqlite3.connect(path, isolation_level=None)
            os.chmod(path, 0o600)
            self.learned_db.execute("create table if not exists learned(word text primary key, count int)")
            self.learned = dict(self.learned_db.execute("select word, count from learned"))
        except (OSError, sqlite3.Error):
            self.learned_db = None

    # ---------- Database ----------

    def _words(self, clause, *values):
        return [(i, k, w, fr / 1000, en / 1000) for i, k, w, fr, en in self.db.execute(
            f"select id, key, word, fr, en from words where {clause}", values)]

    def _starting(self, start, limit=40):
        """Words starting with this key, the most common first."""
        if len(start) <= 3:
            row = self.db.execute("select ids from prefixes where key=?", (start,)).fetchone()
            if not row:
                return []
            ids = struct.unpack(f"<{len(row[0]) // 4}I", row[0])
            return self._words(f"id in ({','.join(map(str, ids))})")
        return self._words("key>=? and key<? order by max(fr,en) desc limit ?",
                           start, start + "\U0010ffff", limit)

    def _known(self, word):
        """Frequencies (fr, en) of a word, whatever its capitals; None if no active language has it."""
        word = word.lower()
        if word not in self.known_cache:
            if len(self.known_cache) > 5000:
                self.known_cache.clear()
            found = [(fr if "fr" in self.languages else NONE, en if "en" in self.languages else NONE)
                     for _, _, w, fr, en in self._words("key=?", key(word)) if w.lower() == word]
            self.known_cache[word] = found[0] if found and max(found[0]) > NONE else None
        return self.known_cache[word]

    def _nexts(self, word):
        """{language: {id: probability after this word}}"""
        if word not in self.nexts_cache:
            if len(self.nexts_cache) > 500:
                self.nexts_cache.clear()
            self.nexts_cache[word] = {
                lang: {i: 10 ** (p / 1000) for i, p in struct.iter_unpack("<Ih", ids)}
                for lang, ids in self.db.execute("select lang, ids from nexts where word=?", (word,))
                if lang in self.languages}
        return self.nexts_cache[word]

    # ---------- Choice ----------

    def _language(self, words):
        """How likely each language is, from the words already written."""
        if len(self.languages) == 1:
            return {lang: float(lang in self.languages) for lang in LANGUAGES}
        total = 0.4  # slight preference for French: whoever has both on usually writes it
        for i, word in enumerate(reversed(words[-8:])):
            f = self._known(word)
            if f:
                total += max(-2, min(2, f[0] - f[1])) * 0.9 ** i
        p = 1 / (1 + 10 ** -total)
        return {"fr": min(0.985, max(0.015, p)), "en": min(0.985, max(0.015, 1 - p))}

    def _variants(self, typed):
        """Plausible typos: {corrected key: cost}"""
        found = {}

        def note(word, cost, place):
            cost += FIRST if place == 0 else 0
            if word != typed and cost < found.get(word, 99):
                found[word] = cost

        for i, c in enumerate(typed):
            for other in self.neighbours.get(c, ""):
                note(typed[:i] + other + typed[i + 1:], NEIGHBOUR, i)
            note(typed[:i] + typed[i + 1:], DOUBLED if i and typed[i - 1] == c else EXTRA, i)
            if i + 1 < len(typed) and typed[i + 1] != c:
                note(typed[:i] + typed[i + 1] + c + typed[i + 2:], SWAPPED, i)
        for i in range(len(typed) + 1):
            for other in ALPHABET:
                double = other in typed[max(0, i - 1):i + 1]
                note(typed[:i] + other + typed[i:], DOUBLED if double else MISSING, i)
        return found

    def _score(self, language, nexts, i, fr, en):
        """Logarithm of the probability of a word, all languages together."""
        total = 0
        for lang, f in (("fr", fr), ("en", en)):
            p = 10 ** f if f > NONE else 0
            if nexts.get(lang):
                p = (1 - NEXT_SHARE) * p + NEXT_SHARE * nexts[lang].get(i, 0)
            total += language[lang] * p
        return math.log10(total) if total else -99

    def _following(self, language, nexts):
        scores = {}
        for lang in self.languages:
            for i, p in nexts.get(lang, {}).items():
                scores[i] = scores.get(i, 0) + language[lang] * p
        best = sorted(scores, key=scores.get, reverse=True)[:6]
        names = {i: w for i, _, w, _, _ in self._words(f"id in ({','.join(map(str, best))})")}
        return [names[i] for i in best]

    def _complete(self, token, language, nexts, replace=False):
        typed = key(token)
        if not typed:
            return []
        scores = {}

        def add(rows, cost):
            for i, k, word, fr, en in rows:
                score = self._score(language, nexts, i, fr, en) - cost
                # An accent typed on purpose must be in the word.
                if accents(token) and not word.lower().startswith(token.lower()):
                    score -= 1.5
                if k == typed:
                    score += 0.6
                if score > scores.get(word, -99):
                    scores[word] = score

        add(self._starting(typed), 0)
        add(self._words("key=?", typed), 0)
        # Likely next words, even rare ones.
        close = [i for s in nexts.values() for i in s]
        if close:
            add([x for x in self._words(f"id in ({','.join(map(str, close))})")
                 if x[1].startswith(typed)], 0)
        for word, count in self.learned.items():
            if count >= 2 and key(word).startswith(typed):
                scores[word] = max(scores.get(word, -99), math.log10(count / 3000))
        if len(typed) >= 3:
            exact = self._known(token)
            extra = 0.8 if exact else 0  # a correct word needs a good reason to be corrected
            variants = self._variants(typed)
            for start in range(0, len(variants), 400):
                batch = list(variants)[start:start + 400]
                for row in self._words(f"key in ({','.join('?' * len(batch))})", *batch):
                    add([row], variants[row[1]] + extra)
            if len(typed) >= 5 and not exact and max(scores.values(), default=-99) < -6.3:
                for variant, cost in variants.items():
                    add(self._starting(variant, 3), cost + 0.3)
        lowest = -9.5
        if replace:
            lowest = -14
            # Other endings: "mangé" for "manger", "demande" for "demain".
            for cut in range(1, min(3, len(typed) - 2) + 1):
                add(self._starting(typed[:-cut], 12), 1.5 + cut)
        return sorted((w for w in scores if scores[w] > lowest), key=scores.get, reverse=True)

    def suggest(self, before, count=3, shift=False, replace=False):
        before = before[-400:].replace("’", "'")
        found = TOKEN.search(before)
        token = found.group() if found else ""
        rest = before[:len(before) - len(token)]
        if not token and rest[-1:] and not rest[-1:].isspace() and rest[-1:] not in "\"«“(-/":
            return []
        sentence = re.split(r"[.!?…\n;:]", rest)[-1]
        language = self._language(WORD.findall(rest))
        starting = not sentence.strip(" \"«“(-")
        previous = WORD.findall(sentence)
        # After a comma or a digit, the previous word says nothing about the next one.
        linked = previous and re.search(r"[\w']\s*$", sentence) and not re.search(r"\d\s*$", sentence)
        nexts = self._nexts("") if starting else self._nexts(previous[-1].lower()) if linked else {}

        if not token:
            words = self._following(language, nexts) if nexts else []
            if shift or starting and re.search(r"[.!?]\s+$", rest):
                words = [w[:1].upper() + w[1:] for w in words]
        else:
            words = self._complete(token, language, nexts, replace)
            if "fr" in self.languages:
                words = self._french_elision(token, language, words)

        seen, chosen = {token.lower()}, []
        for word in words:
            if word.lower() in seen and word != token[:1] + word[1:]:
                continue
            word = self._capitals(token, word)
            if word == token or word.lower() in seen and word.lower() != token.lower():
                continue
            seen.add(word.lower())
            chosen.append(word)
            if len(chosen) == count:
                break
        return chosen

    def _french_elision(self, token, language, words):
        elision = ELISION.match(token)
        if not elision:
            return self._missing_apostrophe(token, language) + words
        head, end = elision.groups()
        tail = self._complete(end, language, self._nexts(head.lower())) if end else \
            self._following(language, self._nexts(head.lower()))
        joined = [head + w for w in tail if key(w)[:1] in tuple("aeiouyh")]
        if not end:
            return joined
        if self._known(token) is None or not words:
            return joined[:2] + words + joined[2:]
        return words + joined

    def _missing_apostrophe(self, token, language):
        """« daccord » -> « d'accord », « lordinateur » -> « l'ordinateur »."""
        split = NO_APOSTROPHE.match(token)
        known = self._known(token)
        if not split or known and known[0] > -6.5 or language["fr"] < 0.3:
            return []
        head, end = split.groups()
        typed = key(end)
        nexts = self._nexts(head.lower() + "'")
        possible = self._complete(end, language, nexts) + [w for _, _, w, fr, _ in self._words("key=?", typed)
                                                           if fr > -6]
        right = [w for w in possible if key(w) == typed and (self._known(w) or (NONE,))[0] > -6]
        return [f"{head}'{w}" for w in dict.fromkeys(right)][:1]

    @staticmethod
    def _capitals(token, word):
        if token.isupper() and sum(c.isalpha() for c in token) > 1:
            return word.upper()
        if token[:1].isupper():
            return word[:1].upper() + word[1:]
        return word

    # ---------- Learned words ----------

    def learn(self, word):
        word = word.replace("’", "'").strip("'-")
        if not self.learned_db or not 2 <= len(word) <= 30 or not WORD.fullmatch(word) or self._known(word):
            return
        if word[0].isupper() and word[1:].islower() and word.lower() in self.learned:
            word = word.lower()
        self.learned[word] = self.learned.get(word, 0) + 1
        try:
            self.learned_db.execute(
                "insert into learned values(?,1) on conflict(word) do update set count=count+1", (word,))
        except sqlite3.Error:
            pass


def serve(languages):
    engine = Engine(languages=languages)
    for line in iter(sys.stdin.readline, ""):
        try:
            request = json.loads(line)
            if "learn" in request:
                engine.learn(request["learn"])
                continue
            if "neighbours" in request:
                engine.neighbours = {k: v for k, v in request["neighbours"].items() if k in ALPHABET}
                continue
            words = engine.suggest(request["before"], shift=request.get("shift", False),
                                   replace=request.get("replace", False))
        except (ValueError, KeyError, sqlite3.Error) as error:
            print(f"words.py: {error}", file=sys.stderr)
            continue
        print(json.dumps({"n": request.get("n"), "words": words}, ensure_ascii=False), flush=True)


def main(args):
    if args[:1] == ["--forget"]:
        if os.path.exists(LEARNED):
            os.remove(LEARNED)
        return
    wanted = args[1].split(",") if args[:1] == ["--languages"] else LANGUAGES
    serve(tuple(lang for lang in LANGUAGES if lang in wanted) or LANGUAGES)


if __name__ == "__main__":
    main(sys.argv[1:])
