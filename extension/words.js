// SPDX-License-Identifier: GPL-2.0-or-later
// Words suggested above the keys. words.py looks them up in a separate process: typing never waits
// for it, and if it fails the keyboard carries on without it.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const COUNT = 3;
const TOKEN = /\p{L}+(?:['’-]\p{L}+)*['’]?$/u;
// The application takes a moment to report its text after a key.
const SYNC_DELAY = 180;
// Firefox sometimes reports the text from before the last key: recognize our recent states.
const MEMORY = 1500;
const COMPARED_LENGTH = 200;
// These signs stick to the word: remove the space added with the suggestion.
const GLUED = [',', '.', ')'];

export class Words {
    constructor(folder, settings) {
        this._program = GLib.build_filenamev([folder, 'words.py']);
        this._settings = settings;
        this._number = 0;
        this._failures = 0;
        this._text = null; // text before the cursor, null when unknown
        this._recent = [];
        this._lastTyped = 0;
        this._lastText = 0;
        this._spaceAdded = false;
        this._buttons = [];

        Main.inputMethod.connectObject('surrounding-text-set', () => {
            this._lastText = GLib.get_monotonic_time();
            this._syncLater();
        }, this);
        global.display.connectObject('notify::focus-window', () => this.forgetText(), this);
        for (const name of ['words-forgotten', 'word-languages'])
            settings.connectObject(`changed::${name}`, () => this._stop(), this);
    }

    destroy() {
        Main.inputMethod.disconnectObject(this);
        global.display.disconnectObject(this);
        this._settings.disconnectObject(this);
        clearTimeout(this._syncTimer);
        this._stop();
        this._keyboard = null;
        this._buttons = [];
    }

    // ---------- Bar ----------

    attach(keyboard, choose) {
        this._keyboard = keyboard;
        const bar = keyboard._suggestions;
        bar.layout_manager.homogeneous = true;
        this._buttons = [];
        for (let i = 0; i < COUNT; i++) {
            const label = new St.Label({x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            const button = new St.Button({child: label, x_expand: true, style_class: 'two-thumbs-word'});
            button.connect('clicked', () => {
                if (button.word)
                    choose(button.word);
            });
            bar.add_child(button);
            this._buttons.push(button);
        }
        // The best word in the middle.
        this._order = [this._buttons[1], this._buttons[0], this._buttons[2]];
        this._show([]);

        // GNOME's own bar is for its own suggestions, which would send every letter through IBus.
        keyboard.addSuggestion = keyboard.resetSuggestions = keyboard.setSuggestionsVisible = () => {};
        keyboard._keyboardController.setOskCompletion = async () => {};
        keyboard._keyboardController.connect('purpose-changed', () => this.forgetText());
        keyboard.connect('destroy', () => {
            if (this._keyboard === keyboard) {
                this._keyboard = null;
                this._buttons = [];
            }
        });
    }

    get _onLetters() {
        const {_currentPage: page, _layers: pages} = this._keyboard;
        return !!page && (page === pages?.['default'] || page === pages?.['shift']);
    }

    pageChanged(keyboard) {
        if (keyboard !== this._keyboard || this._onLetters === this._wereLetters)
            return;
        this._wereLetters = this._onLetters;
        this._ask();
    }

    get buttons() {
        return this._buttons;
    }

    // No passwords, terminals, addresses or numbers.
    get allowed() {
        const {contentPurpose: purpose, content_hints: hints} = Main.inputMethod;
        const {NORMAL, ALPHA, NAME} = Clutter.InputContentPurpose;
        const {HIDDEN_TEXT, SENSITIVE_DATA} = Clutter.InputContentHintFlags;
        return !!this._languages && [NORMAL, ALPHA, NAME].includes(purpose) && !(hints & (HIDDEN_TEXT | SENSITIVE_DATA));
    }

    _show(words) {
        this._order?.forEach((button, i) => {
            button.word = words[i] ?? null;
            button.child.text = words[i] ?? '';
            button.reactive = !!words[i];
        });
    }

    // ---------- Text around the cursor ----------

    get token() {
        return this._text?.match(TOKEN)?.[0] ?? '';
    }

    forgetText() {
        this._text = null;
        this._recent = [];
        this._spaceAdded = false;
        this._show([]);
        this._syncLater();
    }

    // A finger on the window may have moved the cursor or emptied the field.
    tap() {
        this._recent = [];
        const [text] = Main.inputMethod.getSurroundingText();
        if (text === null || text === undefined)
            this.forgetText();
        this._spaceAdded = false;
    }

    // Called for every piece of text, before it is sent. Returns how many letters to erase first.
    type(text) {
        const word = this.token;
        const glue = this._spaceAdded && GLUED.includes(text);
        this._setTyped((this._text ?? '').slice(0, glue ? -1 : undefined) + text);
        if (word && !this._wordSuggested && !/^[\p{L}'’-]/u.test(text) && this._mayLearn())
            this._send({learn: word});
        this._wordSuggested = false;
        return glue ? 1 : 0;
    }

    erase(count = 1) {
        for (let i = 0; i < count; i++)
            this._setTyped([...this._text ?? ''].slice(0, -1).join(''));
    }

    // Keys whose effect on the text is unknown: Enter, arrows, continuous erase.
    move() {
        this._setTyped(null);
    }

    // What to erase and type for this word, or null if it no longer matches the text.
    replace(word) {
        const token = this.token;
        if (this._asked !== this._text && !word.toLowerCase().startsWith(token.toLowerCase()))
            return null;
        const [old, added] = [[...token], [...word]];
        let common = 0;
        while (common < old.length && old[common] === added[common])
            common++;
        const resume = word.endsWith("'") ? '' : ' ';
        return {erase: old.length - common, type: added.slice(common).join('') + resume};
    }

    wordChosen() {
        this._spaceAdded = this._text?.endsWith(' ') ?? false;
        this._wordSuggested = !this._spaceAdded;
    }

    _setTyped(text) {
        const now = GLib.get_monotonic_time();
        if (text === null)
            this._recent = [];
        else if (this._text !== null)
            this._recent.push({date: now, end: this._text.slice(-COMPARED_LENGTH)});
        this._text = text;
        this._spaceAdded = false;
        this._lastTyped = now;
        this._ask();
        this._syncLater();
    }

    // Follow the typing without waiting for the application, then agree with what it reports.
    _syncLater() {
        clearTimeout(this._syncTimer);
        this._syncTimer = setTimeout(() => this._sync(), SYNC_DELAY);
    }

    _sync() {
        this._syncTimer = 0;
        if (this._lastText < this._lastTyped)
            return;
        const [text, cursor, anchor] = Main.inputMethod.getSurroundingText();
        if (text === null || text === undefined)
            return;
        // Firefox returns a non-breaking space at the end of the text.
        const letters = [...text.replaceAll('\u00a0', ' ')];
        const before = letters.slice(0, cursor).join('');
        // In the middle of a word or on a selection, nothing to suggest.
        const free = cursor === anchor && !/^\p{L}/u.test(letters[cursor] ?? '');
        const known = free ? before : null;
        const limit = GLib.get_monotonic_time() - MEMORY * 1000;
        this._recent = this._recent.filter(({date}) => date > limit);
        if (known === this._text || this._recent.some(({end}) => end === known?.slice(-COMPARED_LENGTH)))
            return;
        this._text = known;
        this._spaceAdded = false;
        this._ask();
    }

    // ---------- Process ----------

    _mayLearn() {
        return this.allowed && this._settings.get_boolean('learn-words') &&
            !/Navigation privée|Private Browsing|InPrivate|Incognito/i.test(global.display.focus_window?.title ?? '');
    }

    _ask() {
        if (this._text === null || !this.allowed || !this._keyboard?.mapped || !this._onLetters) {
            this._number++; // an answer on its way no longer counts
            this._show([]);
            return;
        }
        this._asked = this._text;
        this._sendLayout();
        const {_currentPage: page, _layers: pages} = this._keyboard;
        this._send({n: ++this._number, before: this._text.slice(-400), shift: !!page && page === pages?.['shift']});
    }

    // Automatic, from the language and regional formats of the system, and from the keyboard layouts:
    // many French speakers keep their system in English. Other languages have no words yet, so no bar.
    get _languages() {
        const choice = this._settings.get_string('word-languages');
        if (choice !== 'auto')
            return choice;
        const system = GLib.get_language_names()[0];
        const region = new Gio.Settings({schema_id: 'org.gnome.system.locale'}).get_string('region');
        const formats = ['LC_TIME', 'LC_NUMERIC', 'LC_MONETARY'].map(name => GLib.getenv(name) ?? '');
        const sources = new Gio.Settings({schema_id: 'org.gnome.desktop.input-sources'})
            .get_value('sources').deepUnpack().map(([, id]) => id);
        if ([system, region, ...formats, ...sources].some(name => /^fr([_+]|$)/.test(name)))
            return 'fr,en';
        return /^(en|C|POSIX)/.test(system) ? 'en' : '';
    }

    // Typos depend on which keys touch each other: QWERTY, AZERTY, QWERTZ...
    _sendLayout() {
        const page = this._keyboard._currentPage;
        if (page === this._layoutPage)
            return;
        this._layoutPage = page;
        const letters = page.get_children()
            .filter(key => /^\p{L}$/u.test(key.keyButton?.label ?? ''))
            .map(key => {
                const [x, y] = key.get_transformed_position();
                const [width, height] = key.get_transformed_size();
                return {letter: key.keyButton.label.toLowerCase(), x: x + width / 2, y: y + height / 2, width, height};
            });
        const neighbours = {};
        for (const a of letters) {
            neighbours[a.letter] = letters.filter(b => a !== b &&
                Math.abs(a.x - b.x) < a.width * 1.2 && Math.abs(a.y - b.y) < a.height * 1.2)
                .map(b => b.letter).join('');
        }
        this._send({neighbours});
    }

    prepare() {
        if (this._process || this._failures > 2)
            return;
        try {
            const process = Gio.Subprocess.new(['python3', '-I', this._program, '--languages', this._languages],
                Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
            this._process = process;
            this._layoutPage = null;
            this._stdin = process.get_stdin_pipe();
            this._read(process, new Gio.DataInputStream({base_stream: process.get_stdout_pipe()}));
        } catch (error) {
            this._failures++;
            console.log(`Two Thumbs: no suggested words (${error.message})`);
        }
    }

    _read(process, stdout) {
        stdout.read_line_async(GLib.PRIORITY_DEFAULT, null, (_stream, result) => {
            let line = null;
            try {
                [line] = stdout.read_line_finish_utf8(result);
            } catch {
                // Handled like the end of the process.
            }
            if (this._process !== process)
                return;
            if (line === null) {
                this._failures++;
                console.log('Two Thumbs: the word process stopped');
                this._stop();
                return;
            }
            const answer = JSON.parse(line);
            if (answer.n === this._number && this._text !== null)
                this._show(answer.words);
            this._read(process, stdout);
        });
    }

    _send(message) {
        this.prepare();
        try {
            this._stdin?.write(new TextEncoder().encode(`${JSON.stringify(message)}\n`), null);
        } catch {
            this._stop();
        }
    }

    // The process stops when its input closes.
    _stop() {
        this._process = null;
        this._stdin?.close_async(GLib.PRIORITY_DEFAULT, null, null);
        this._stdin = null;
        this._show([]);
    }
}
