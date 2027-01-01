# Two Thumbs

**A touch keyboard for GNOME tablets that keeps up with your thumbs.**

*[Version française](README.fr.md)*

![Dark and light styles in portrait](docs/portrait.png)

Two Thumbs is a GNOME Shell extension. It does not replace the on-screen keyboard: it reworks the one
built into GNOME, so it still opens on its own, on the lock screen too.

> **Written with an AI.** The code was written by Claude (Anthropic), directed and tested by someone who
> uses it every day on a tablet (Lenovo Legion Tab, Arch Linux ARM). If you would rather not run
> AI-written code, now you know. It is shared as is: bug reports are welcome, but there is no promise of
> support.

## What it does

- **No lost letters.** GNOME treats each key as a separate button: a tap between two keys, a finger that
  slips or a second thumb landing too early can lose a letter. Here the keyboard follows every finger
  and picks the nearest key.
- **Full width**, in portrait and in landscape, with an adjustable height.
- **Split in two in landscape**, if you turn it on in the settings: one half under each thumb
  ([see below](#split-keyboard)).
- **Digits and signs without changing page**: slide down on a letter ([see below](#slide-down-for-digits-and-signs)).
- **Copy and paste keys**: select all, cut, copy and paste without a long press in the app
  ([see below](#copy-and-paste)).
- **Word suggestions** in French and English, together or one at a time. Tap a word to use it: nothing is
  corrected behind your back. Missing accents and common typos are handled (`etre` → `être`,
  `recieve` → `receive`). Tap a word already written to see what could replace it.
- **Help for apps where the keyboard stays closed**: choose them in the settings
  ([see below](#apps-where-the-keyboard-stays-closed)).
- **Letter popups** above your finger, never while typing a password.
- **Vibration** on each key, with adjustable strength, if the tablet has a motor Linux can use.
- **Windows that move when they should**: fixes several cases where Firefox stayed hidden behind the
  keyboard, or went up for no reason.

### Split keyboard

![Split keyboard](docs/split.png)

The layout follows Apple's split keyboard: about five letters per row on each side, with Delete and Enter under
the right thumb. Only the G and the V are on both sides, so either thumb can take them (on QWERTY and AZERTY).
Turn it on in the settings, where you can also change the width of the halves. It only applies in landscape.

### Slide down for digits and signs

![Sliding down on the T types a 5](docs/slide-down.png)

Each letter shows a small digit or sign. Put your finger on the letter and slide down to type it: digits on the
first row, signs such as `@`, `#`, `!` and `?` on the other two. Slide back up before releasing to get the letter
after all. It works in portrait and in landscape, on GNOME 51, and can be turned off in the settings.

### Copy and paste

Tap the button at the left of the suggestions: **All**, **Cut**, **Copy** and **Paste** take their place.
To select part of the text, hold the space bar and slide. Tap the button again to get the words back.

![Copy and paste keys](docs/copy-paste.png)

### Apps where the keyboard stays closed

GNOME only opens its keyboard when an app asks for it. Some apps never do: you tap their text field, the
cursor blinks, and nothing comes up. Password managers and terminals built with Qt or Electron often behave
this way.

Add such an app to **Apps that need help** in the settings. From then on, when you tap one of its text
fields with a finger or a pen, Two Thumbs opens the keyboard itself. It first checks with GNOME that a text
field is active, and that you tapped near the text cursor, so a button does not bring the keyboard up.
Nothing changes in the apps that are not in the list.

It cannot help an app that does not tell GNOME about its text fields, such as an app running through
XWayland. An Electron app may need to be started with
`--ozone-platform=wayland --enable-wayland-ime --wayland-text-input-version=3`.

The idea comes from [TechNick Native OSK Fix](https://github.com/nicksimoneau/technick-native-osk-fix), which
opens the keyboard in every app and also fixes Chromium and ChatGPT window problems. Use one or the other,
not both.

### Long presses

Hold a key for a little under half a second:

| Hold | What happens |
|---|---|
| **Space bar** | Slide without lifting your finger to move the text cursor: left and right by letter, up and down by line. |
| **A letter** | Its accents open (`e` → `é`, `è`, `ê`…). Slide to the one you want and release. Release without sliding and the menu stays open, so you can tap one. |
| **Backspace** | Erases continuously, letter by letter and then word by word. |
| **Shift** | Caps lock. |

In landscape, GNOME 51 alone, then with Two Thumbs:

![Landscape, before and after](docs/landscape-before-after.png)

## Requirements

- GNOME Shell **51**, or **50** with some features missing: finger tracking, sliding down for
  digits, sliding to accents and moving the cursor need 51.
- `python3`, for the suggestions and the vibration. No Python package to install.

## Install

```sh
curl -fL https://github.com/Bootsan/two-thumbs/releases/latest/download/two-thumbs.tar.gz | tar xz
bash two-thumbs/install.sh
```

Or download `two-thumbs.tar.gz` from the [latest release](https://github.com/Bootsan/two-thumbs/releases/latest),
which also lists what changed.

Then log out and back in. If a vibration motor is found, the installer asks for your password once, to add
a udev rule that lets the logged-in user reach it.

To update, run the same two commands again: your
settings and learned words are kept. To remove everything, learned words included:

```sh
bash two-thumbs/install.sh uninstall
```

Turn off other extensions that change the on-screen keyboard. [TouchUp](https://extensions.gnome.org/extension/8102/touchup/)
works alongside: if its letter popups are on, they are used instead of these.

## Settings

![Settings](docs/settings.png)

Open them from the **Extensions** app or from **Extension Manager**. Neither is required: if you have none, this
command opens the same window.

```sh
gnome-extensions prefs two-thumbs@tablet
```

Both apps are on Flathub: [Extensions](https://flathub.org/apps/org.gnome.Extensions),
[Extension Manager](https://flathub.org/apps/com.mattjakeman.ExtensionManager).

## Privacy

Nothing leaves the device, and the extension makes no network connection. Words that are not in the
dictionary are remembered after being typed twice, in `~/.local/share/two-thumbs`. This never happens in
password fields, terminals or private windows (recognized by their title, in English and French). You can
turn it off or erase the words in the settings.

## Known limits

- Suggestions exist only in French and English. On a system in another language the bar stays hidden
  unless you choose a language in the settings. French is turned on by itself if the system language, the
  regional formats or a keyboard layout is French; otherwise choose it in the settings.
- The next-word suggestions come from books, so they can sound a little literary.
- It changes private parts of GNOME Shell, so a new GNOME version can break it.
- Tried on one real tablet, and in virtual GNOME 50 and 51 sessions with simulated touch.

## How it works

| File | Role |
| --- | --- |
| `extension/extension.js` | size, look, finger tracking, window position |
| `extension/split.js` | cuts the keyboard in two in landscape |
| `extension/text.js` | knows the text being typed, even when the app reports it late |
| `extension/edit.js` | select all, cut, copy and paste keys |
| `extension/open.js` | opens the keyboard in the apps chosen in the settings |
| `extension/words.js`, `words.py` | suggestion bar, and the engine in its own process so typing never waits |
| `extension/vibration.js`, `vibration.py` | vibration through the kernel's force feedback interface |
| `tools/build_words.py` | rebuilds the word database |
| `tests/measure_words.py` | measures the suggestions: taps saved, accents and typos fixed |

## License

The code is under [GPL-2.0-or-later](LICENSE), like GNOME Shell. The word database `extension/words.db` is
under CC BY-SA 4.0: see [DATA-LICENSE.md](DATA-LICENSE.md) for its sources.

`extension/open.js` is inspired by [TechNick Native OSK Fix](https://github.com/nicksimoneau/technick-native-osk-fix),
under the [MIT license](extension/LICENSE-TechNick).

This project is not affiliated with GNOME.
