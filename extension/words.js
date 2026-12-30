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
const REST_OF_WORD = /^\p{L}*(?:['’-]\p{L}+)*/u;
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
        this._following = ''; // text after the cursor
        this._pending = ''; // typed while the text was unknown
        this._tapped = false; // the cursor was put there with a finger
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

    // The end of the word, when the cursor is inside it.
    get _wordEnd() {
        const [end] = this._following.match(REST_OF_WORD);
        return this.token || /^\p{L}/u.test(end) ? end : '';
    }

    get _state() {
        return `${this._text}|${this._following.slice(0, COMPARED_LENGTH)}`;
    }

    forgetText() {
        this._text = null;
        this._following = this._pending = '';
        this._recent = [];
        this._spaceAdded = false;
        this._show([]);
        this._syncLater();
    }

    // A finger on the window may have moved the cursor or emptied the field.
    tap() {
        this._recent = [];
        this._tapped = true;
        const [text] = Main.inputMethod.getSurroundingText();
        if (text === null || text === undefined)
            this.forgetText();
        this._spaceAdded = false;
    }

    // Called for every piece of text, before it is sent. Returns how many letters to erase first.
    type(text) {
        // Unknown is not empty: the word may already have letters. Wait for the application to say.
        if (this._text === null && typeof Main.inputMethod.getSurroundingText()[0] === 'string') {
            this._pending += text;
            this._lastTyped = GLib.get_monotonic_time();
            return 0;
        }
        const word = this._wordEnd ? '' : this.token;
        const glue = this._spaceAdded && GLUED.includes(text);
        this._setTyped((this._text ?? '').slice(0, glue ? -1 : undefined) + text);
        if (word && !this._wordSuggested && !/^[\p{L}'’-]/u.test(text) && this._mayLearn())
            this._send({learn: word});
        this._wordSuggested = false;
        return glue ? 1 : 0;
    }

    erase(count = 1) {
        if (this._text === null) {
            this._pending = [...this._pending].slice(0, -count).join('');
            this._lastTyped = GLib.get_monotonic_time();
            return;
        }
        for (let i = 0; i < count; i++)
            this._setTyped([...this._text ?? ''].slice(0, -1).join(''));
    }

    // Keys whose effect on the text is unknown: Enter, arrows, continuous erase.
    move() {
        this._setTyped(null);
    }

    // The letters after the cursor are about to be erased.
    eraseAfter(count) {
        this._recent.push({date: GLib.get_monotonic_time(), whole: this._text + this._following});
        this._following = [...this._following].slice(count).join('');
    }

    // What to erase on each side of the cursor and type for this word, or null if it no longer
    // matches the text.
    replace(word) {
        const token = this.token;
        if (this._asked !== this._state && (this._wordEnd || !word.toLowerCase().startsWith(token.toLowerCase())))
            return null;
        const [old, added] = [[...token], [...word]];
        let common = 0;
        while (common < old.length && old[common] === added[common])
            common++;
        const end = this._wordEnd;
        const spaced = /^[\s,.;:!?)]/.test(this._following.slice(end.length)) && this._following.slice(end.length) !== '\n';
        const resume = word.endsWith("'") || spaced ? '' : ' ';
        return {
            eraseAfter: [...end].length, erase: old.length - common,
            type: added.slice(common).join('') + resume,
        };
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
            this._recent.push({date: now, whole: this._text + this._following});
        this._text = text;
        if (text === null)
            this._following = this._pending = '';
        this._spaceAdded = this._tapped = false;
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
        const clean = text.replaceAll('\u00a0', ' ');
        const letters = [...clean];
        // On a selection, nothing to suggest.
        if (cursor !== anchor) {
            this._setText(null, '');
            return;
        }
        if (this._text !== null) {
            if (!this._isLate(clean, cursor))
                this._setText(letters.slice(0, cursor).join(''), letters.slice(cursor).join(''));
            return;
        }

        let at = cursor, last = '';
        const typed = this._pending;
        if (typed && !letters.slice(0, cursor).join('').endsWith(typed)) {
            // The last letter is missing from the text, but the cursor has often moved already.
            [last] = [...typed].slice(-1);
            const end = clean.endsWith('\n') ? letters.length - 1 : letters.length;
            at = cursor >= end ? end : cursor - 1;
            this._recent.push({date: GLib.get_monotonic_time(), whole: clean});
        }
        this._setText(letters.slice(0, at).join('') + last, letters.slice(at).join(''));
    }

    // Firefox announces the new cursor with the text from before the last key, sometimes followed by the
    // line break that rich text editors keep at the end. Such a text says nothing new.
    _isLate(text, cursor) {
        if (text === '\n' && this._text)
            return true;
        const now = GLib.get_monotonic_time();
        this._recent = this._recent.filter(({date}, i, all) => date > now - MEMORY * 1000 || i === all.length - 1);
        // An empty line may be announced as a lone line break, gone once a letter is there.
        const trim = whole => whole.replace(/^\n+/, '');
        cursor -= text.length - trim(text).length;
        text = trim(text);
        const place = [...trim(this._text)].length;
        const same = whole => trim(whole) === text || `${trim(whole)}\n` === text;
        if (same(this._text + this._following))
            return cursor === place;
        return this._recent.some(({date, whole}) => same(whole) &&
            (cursor === place || date > now - MEMORY * 1000 && cursor >= [...trim(whole)].length));
    }

    _setText(text, following) {
        this._text = text;
        this._following = following;
        this._pending = '';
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
        this._asked = this._state;
        this._sendLayout();
        const {_currentPage: page, _layers: pages} = this._keyboard;
        // On a word already written, suggest what could take its place.
        const end = this._wordEnd;
        this._send({
            n: ++this._number, before: this._text.slice(-400) + end,
            shift: !!page && page === pages?.['shift'],
            replace: !!end || this._tapped && !!this.token,
        });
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
