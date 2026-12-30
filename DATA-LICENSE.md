# Word database

`extension/words.db` is licensed under
[Creative Commons Attribution-ShareAlike 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
It is separate from the code, which is under GPL-2.0-or-later.

It was built by `tools/build_words.py` from:

- **[FrequencyWords](https://github.com/hermitdave/FrequencyWords)** by Hermit Dave, 2018 French and
  English lists, content under CC BY-SA 4.0. Those lists come from the
  [OpenSubtitles 2018](https://opus.nlpl.eu/OpenSubtitles2018.php) corpus of the OPUS project, itself made from
  [OpenSubtitles.org](https://www.opensubtitles.org/).
- **[Google Books Ngram Viewer](https://books.google.com/ngrams)** datasets, version 20120701, French and
  English Fiction word pairs since 1980, which Google allows to be used for any purpose.

Changes made: both sources were filtered, combined and weighted; contractions such as "don't" were put back
together; capitals were restored; a short list of recent everyday words was added by hand.

The French and US English Hunspell dictionaries were used only to decide which words to keep and where
capitals go. No dictionary file is included.
