#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Measures the suggestions on everyday sentences: taps saved, accents and typos fixed."""
import os
import random
import sys
import time
import unicodedata

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "extension"))
import words  # noqa: E402

FR = """Salut, tu es dispo ce soir pour manger ensemble ?
Je suis en route, j'arrive dans dix minutes.
Merci beaucoup pour ton aide, c'est vraiment gentil.
On se retrouve demain matin devant la gare.
Tu as pensé à acheter du pain et du lait ?
Je ne sais pas encore si je peux venir.
Il faut que je passe à la pharmacie avant midi.
Ça marche très bien, le clavier est beaucoup plus rapide.
Désolé pour le retard, il y avait des bouchons.
Est-ce que tu peux m'envoyer le fichier par mail ?
Bon anniversaire, passe une excellente journée !
La réunion est repoussée à la semaine prochaine.
J'ai fini mon travail, je rentre à la maison.
Qu'est-ce que tu veux faire ce week-end ?
Nous avons réservé une chambre pour deux nuits.
Je voudrais prendre rendez-vous avec le médecin.
Le problème vient de la dernière mise à jour.
N'oublie pas de fermer la fenêtre avant de partir.
C'était une très bonne idée, bravo à tous.
Il faudrait améliorer la qualité de l'image.""".split("\n")
EN = """Hey, are you free tonight for dinner?
I am on my way, see you in ten minutes.
Thank you so much for your help, I really appreciate it.
Let me know when you get home.
I don't know if I can make it tomorrow.
Can you send me the file by email?
The meeting has been moved to next week.
I think there is a problem with the last update.
We should go to the beach this weekend.
Happy birthday, have a wonderful day!
It works really well, the keyboard is much faster.
Sorry for the delay, the traffic was terrible.
What do you want to do this afternoon?
Please close the window before you leave.
I would like to book a room for two nights.""".split("\n")


def plain(text):
    return "".join(c for c in unicodedata.normalize("NFD", text.replace("œ", "oe")) if not unicodedata.combining(c))


def measure(name, sentences, engine):
    rand = random.Random(4)
    letters = taps = nexts = nexts_ok = accents = accents_ok = typos = typos_ok = 0
    for sentence in sentences:
        for match in words.WORD.finditer(sentence):
            word, before = match.group(), sentence[:match.start()]
            letters += len(word) + 1
            nexts += bool(before)
            if word in engine.suggest(before):
                taps += 1
                nexts_ok += bool(before)
                continue
            taps += next((k + 1 for k in range(1, len(word) + 1)
                          if word in engine.suggest(before + plain(word)[:k])), len(word) + 1)
            if plain(word) != word:
                accents += 1
                accents_ok += word in engine.suggest(before + plain(word))
            typed = plain(word).lower()
            if len(word) >= 5 and typed.isalpha():
                j = rand.randrange(1, len(typed) - 1)
                typo = rand.choice([
                    typed[:j] + typed[j + 1:],
                    typed[:j] + typed[j + 1] + typed[j] + typed[j + 2:],
                    typed[:j] + rand.choice(words.QWERTY[typed[j]]) + typed[j + 1:]])
                if typo != typed:
                    typos += 1
                    found = engine.suggest(before + typo)
                    typos_ok += word.lower() in [w.lower() for w in found]
                    if "-v" in sys.argv and word.lower() not in [w.lower() for w in found]:
                        print("  typo", typo, "->", word, found)
    print(f"{name}: {taps} taps for {letters} letters ({100 - 100 * taps / letters:.0f} % saved), "
          f"next word {nexts_ok}/{nexts}, accents {accents_ok}/{accents}, typos {typos_ok}/{typos}")


def main():
    start = time.perf_counter()
    both = words.Engine(learned=None)
    measure("French, both languages on", FR, both)
    measure("English, both languages on", EN, both)
    measure("French only", FR, words.Engine(learned=None, languages=("fr",)))
    measure("English only", EN, words.Engine(learned=None, languages=("en",)))
    print(f"{time.perf_counter() - start:.1f} s")


if __name__ == "__main__":
    main()
