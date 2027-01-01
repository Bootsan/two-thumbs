// SPDX-License-Identifier: GPL-2.0-or-later
// Two Thumbs: resizes, restyles and speeds up the touch keyboard built into GNOME Shell.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import St from 'gi://St';

import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import * as Keyboard from 'resource:///org/gnome/shell/ui/keyboard.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as InputSourceManager from 'resource:///org/gnome/shell/ui/status/keyboard.js';
import {Extension, InjectionManager, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {EditKeys} from './edit.js';
import {TapToOpen} from './open.js';
import {isSign, splitPages} from './split.js';
import {Words} from './words.js';
import {Vibrator} from './vibration.js';

// GNOME 50 keys work differently: let GNOME follow the fingers there.
const FOLLOW_FINGERS = parseInt(Config.PACKAGE_VERSION) >= 51;

// A key is at most 2.2 times wider than tall. Letter layouts then fill the screen, and number
// pads stay a reasonable size.
const MAX_STRETCH = 2.2;

const SUGGESTIONS_HEIGHT = 44;
const HEIGHT_WITHOUT_SUGGESTIONS = 6;

const POPUP_TIME_AFTER_RELEASE = 70;
const SHADOW = 8; // room kept around the popup for its shadow
const KEY_RADIUS = 8;
const POPUP_RADIUS = 12;

const EXTENSION_ACTIVE = 1;

// A tap tells where the text field is when the keyboard opens shortly after.
const RECENT_TAP = 2000;
const ROTATION_DELAY = 500;
const HALF_FIELD_HEIGHT = 24;
// Firefox: how long after a tap the cursor position it reports cannot be trusted.
const FIREFOX_DELAY = 1500;
// A finger at the very bottom of the screen makes a GNOME gesture, it does not touch a field.
const BOTTOM_EDGE = 20;
// How far the finger moves before it starts choosing an accent.
const SLIDE_THRESHOLD = 10;
// Cursor moved from the space bar: finger travel for one character, and for one line.
const CURSOR_STEP_X = 9;
const CURSOR_STEP_Y = 28;

// Sliding down on a key types its sign: how far the finger goes, in parts of the height of the key, and
// how far back it must come to get the letter again.
const FLICK = 0.35;
const FLICK_BACK = 0.2;

const LONG_PRESS_DELAY = 400;
// Below this, the letter first aimed at counts even if the finger slips. Beyond it, the finger can
// slide to another letter, with a margin so that it does not change by accident.
const SHORT_PRESS_TIME = 120;
const KEY_MARGIN = 6;
const ERASE_REPEAT = 60;
const ERASE_LETTERS = 25;
const ERASE_WORD_REPEAT = 200;
// Time left for a key such as Enter or Backspace to reach the application before the text that follows.
// Firefox reads both at once when it is busy, and then handles the text first: "probleèmes".
const DELAY_AFTER_KEY = 100;
// Cells of GNOME's grid for a key of width 1.
const KEY_SIZE = 2;
// Padding of the bar above the keys, as in stylesheet.css.
const BAR_PADDING = 4;

// Moves the buttons of a box to both ends, the first ones on the left. Without halves, they share
// the full width again.
function arrangeHalves(box, leftCount, halves) {
    const buttons = box.get_children().filter(child => child !== box._ttGap);
    if (!halves) {
        box._ttGap?.destroy();
        box._ttGap = null;
        box.layout_manager.homogeneous = true;
        for (const button of buttons) {
            button.x_expand = true;
            button.set_width(-1);
        }
        return;
    }
    if (!box._ttGap) {
        box._ttGap = new St.Widget({x_expand: true});
        box.insert_child_at_index(box._ttGap, leftCount);
    }
    box.layout_manager.homogeneous = false;
    buttons.forEach((button, i) => {
        const left = i < leftCount;
        const count = left ? leftCount : buttons.length - leftCount;
        const margins = button.margin_left + button.margin_right;
        button.x_expand = false;
        button.set_width(Math.max(20, Math.floor((left ? halves.left : halves.right) / count - margins)));
    });
}

// The letter popup: a large box above the key, joined to it by a neck.
const KeyPopup = GObject.registerClass(
class TwoThumbsKeyPopup extends St.Widget {
    _init(button, fontSize) {
        super._init({style_class: 'two-thumbs-popup', reactive: false});

        const monitor = Main.layoutManager.keyboardMonitor;
        const [x, y] = button.get_transformed_position();
        const [width, height] = button.get_transformed_size();

        const overhang = Math.min(16, width * 0.3);
        const boxWidth = width + 2 * overhang;
        const boxHeight = Math.max(52, height * 1.05);
        const neck = 14;
        // At the edge of the screen the box shifts inwards.
        const boxX = Math.clamp(x - overhang,
            monitor.x + 2, monitor.x + monitor.width - boxWidth - 2);
        const left = Math.min(boxX, x);
        const right = Math.max(boxX + boxWidth, x + width);

        this._shape = {
            boxX: boxX - left + SHADOW,
            boxWidth,
            boxHeight,
            neck,
            keyX: x - left + SHADOW,
            width,
            bottom: boxHeight + neck + height + SHADOW,
        };

        this.set_position(
            Math.round(left - SHADOW),
            Math.round(y - neck - boxHeight - SHADOW));
        this.set_size(
            Math.ceil(right - left + 2 * SHADOW),
            Math.ceil(this._shape.bottom + SHADOW));

        const drawing = new St.DrawingArea({width: this.width, height: this.height});
        drawing.connect('repaint', () => this._draw(drawing));
        this.add_child(drawing);

        const letter = new St.Label({
            text: button.label,
            style: `font-size: ${Math.round(fontSize * 1.6)}px;`,
        });
        this.add_child(letter);
        this._letter = letter;
    }

    set text(text) {
        this._letter.text = text;
    }

    vfunc_allocate(box) {
        super.vfunc_allocate(box);
        const {boxX, boxWidth, boxHeight} = this._shape;
        const [, , width, height] = this._letter.get_preferred_size();
        const area = new Clutter.ActorBox();
        area.set_origin(
            Math.round(boxX + (boxWidth - width) / 2),
            Math.round(SHADOW + (boxHeight + 6 - height) / 2));
        area.set_size(width, height);
        this._letter.allocate(area);
    }

    _trace(cr) {
        const {boxX, boxWidth, boxHeight, neck, keyX, width, bottom} = this._shape;
        const g = boxX, d = boxX + boxWidth;
        const tg = keyX, td = keyX + width;
        const top = SHADOW, shoulder = SHADOW + boxHeight - POPUP_RADIUS;
        const neckEnd = SHADOW + boxHeight + neck;
        const middle = (shoulder + neckEnd) / 2;
        const R = POPUP_RADIUS, r = KEY_RADIUS;

        cr.newPath();
        cr.arc(g + R, top + R, R, Math.PI, 1.5 * Math.PI);
        cr.arc(d - R, top + R, R, 1.5 * Math.PI, 2 * Math.PI);
        cr.lineTo(d, shoulder);
        cr.curveTo(d, middle, td, middle, td, neckEnd);
        cr.lineTo(td, bottom - r);
        cr.arc(td - r, bottom - r, r, 0, 0.5 * Math.PI);
        cr.arc(tg + r, bottom - r, r, 0.5 * Math.PI, Math.PI);
        cr.lineTo(tg, neckEnd);
        cr.curveTo(tg, middle, g, middle, g, shoulder);
        cr.closePath();
    }

    _draw(drawing) {
        const cr = drawing.get_context();
        // Soft shadow: a few transparent strokes on top of each other.
        for (let i = 5; i >= 1; i--) {
            this._trace(cr);
            cr.setSourceRGBA(0, 0, 0, 0.045);
            cr.setLineWidth(i * 2.4);
            cr.stroke();
        }
        this._trace(cr);
        cr.setSourceColor(this.get_theme_node().get_color('-popup-background'));
        cr.fill();
        cr.$dispose();
    }
});

export default class TwoThumbsExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._popups = new Map();
        this._timers = new Set();
        this._vibrator = new Vibrator(this.path, this._settings);
        this._updateWords();

        this._injections = new InjectionManager();
        this._patchKeyboard(Keyboard.Keyboard.prototype);

        this._settings.connectObject(
            'changed::theme', () => this._updateTheme(),
            'changed::words', () => {
                this._updateWords();
                this._rebuildKeyboard();
            },
            'changed::edit-keys', () => this._rebuildKeyboard(),
            'changed::split', () => this._updateSplit(Main.keyboard._keyboard),
            'changed::flick', () => this._rebuildKeys(Main.keyboard._keyboard),
            'changed::split-width', () => this._updateSplit(Main.keyboard._keyboard),
            'changed::height-portrait', () => Main.keyboard._keyboard?._relayout(),
            'changed::height-landscape', () => Main.keyboard._keyboard?._relayout(),
            this);
        St.Settings.get().connectObject('notify::color-scheme', () => this._updateTheme(), this);

        this._tapToOpen = new TapToOpen(this._settings);
        this._tap = null;
        global.stage.connectObject('captured-event', (_scene, event) => {
            if (event.type() === Clutter.EventType.TOUCH_BEGIN)
                this._recordTap(event);
            return Clutter.EVENT_PROPAGATE;
        }, this);

        this._updateTheme();
        this._rebuildKeyboard();
    }

    disable() {
        this._settings.disconnectObject(this);
        St.Settings.get().disconnectObject(this);
        global.stage.disconnectObject(this);
        this._tapToOpen.destroy();
        this._tapToOpen = null;
        this._tap = null;

        this._injections.clear();
        this._injections = null;

        for (const id of this._timers)
            clearTimeout(id);
        this._timers = null;
        for (const popup of this._popups.values())
            popup.destroy();
        this._popups = null;
        this._vibrator.destroy();
        this._vibrator = null;
        this._words?.destroy();
        this._words = null;

        for (const name of ['two-thumbs', 'two-thumbs-light', 'two-thumbs-dark'])
            Main.layoutManager.uiGroup.remove_style_class_name(name);

        this._rebuildKeyboard();
        this._settings = null;
    }

    _recordTap(event) {
        const [x, y] = event.get_coords();
        const screen = Main.layoutManager.keyboardMonitor;
        // Not the keyboard, the top bar or the dock: only a window.
        if (!screen || y >= screen.y + screen.height - BOTTOM_EDGE ||
            !global.window_group.contains(global.stage.get_event_actor(event)))
            return;
        this._words?.tap();
        // Position in the window at rest: it may still be raised, or on its way down.
        this._tap = {
            x, y: y - this._windowOffset(global.display.focus_window),
            date: GLib.get_monotonic_time(),
        };
    }

    // A maximized window is raised on screen without its frame changing.
    _windowOffset(window) {
        const actor = window?.get_compositor_private();
        return actor ? actor.y - window.get_buffer_rect().y : 0;
    }

    // The keyboard keeps links to its old methods: create it again, as GNOME does when the touch
    // keyboard is turned off and on.
    _rebuildKeyboard() {
        const manager = Main.keyboard;
        if (!manager._keyboard)
            return;
        manager._keyboard.close(true);
        manager._keyboard.setCursorLocation(null);
        manager._keyboard.destroy();
        manager._keyboard = null;
        manager._syncEnabled();
    }

    _updateWords() {
        this._words?.destroy();
        this._words = this._settings.get_boolean('words') ? new Words(this.path, this._settings) : null;
    }

    _updateTheme() {
        const choice = this._settings.get_string('theme');
        const dark = choice === 'auto'
            ? St.Settings.get().color_scheme === St.SystemColorScheme.PREFER_DARK
            : choice === 'dark';
        // On uiGroup, because the accent menus are outside the keyboard.
        const group = Main.layoutManager.uiGroup;
        group.add_style_class_name('two-thumbs');
        group.remove_style_class_name(dark ? 'two-thumbs-light' : 'two-thumbs-dark');
        group.add_style_class_name(dark ? 'two-thumbs-dark' : 'two-thumbs-light');
        this._forgetPopups();
    }

    _patchKeyboard(proto) {
        const extension = this;

        this._injections.overrideMethod(proto, '_setupKeyboard', original => function () {
            original.call(this);
            extension._prepareSuggestions(this);
            extension._followMargin(this);
            extension._followCursor(this);
            extension._queueText(this);
            extension._followFingers(this);
        });

        this._injections.overrideMethod(proto, '_animateShow', original => function () {
            extension._locateInput(this);
            original.call(this);
        });

        // Field tapped while the window moves back down: GNOME would take the position of the moment for
        // its normal one, and the window would stay shifted.
        this._injections.overrideMethod(proto, '_animateWindow', original => function (window, raise) {
            this._ttRaisedBy = raise ? Main.layoutManager.keyboardBox.height : null;
            if (!raise) {
                const returning = {window, y: this._focusWindowStartY};
                this._ttReturning = returning;
                extension._later(2 * Keyboard.KEYBOARD_ANIMATION_TIME || 300, () => {
                    if (this._ttReturning === returning)
                        this._ttReturning = null;
                });
            }
            original.call(this, window, raise);
        });
        this._injections.overrideMethod(proto, '_setFocusWindow', original => function (window) {
            const before = this._focusWindow;
            const returning = this._ttReturning;
            original.call(this, window);
            if (window && window !== before && returning?.window === window)
                this._focusWindowStartY = returning.y;
        });

        this._injections.overrideMethod(proto, '_updateLayout', original => function (...args) {
            const [, purpose] = args;
            this._ttWantedSplit = extension._splitShare(purpose);
            const heldRows = this._ttHeldRows = this._ttWantedSplit ? new Map() : null;
            original.apply(this, args);
            this._ttHeldRows = null;
            extension._splitKeys(this, heldRows);
            extension._prepareKeys(this);
        });

        // E-mail and web address fields: GNOME forgets to indent the "a" row by half a key and leaves a
        // gap on the right. Put it back as on the normal layout.
        this._injections.overrideMethod(proto, '_addRowKeys', original => function (keys, page, ...args) {
            const [emojis] = args;
            // The same place on the page of digits and signs gives the sign of the letter.
            const row = this._ttHeldRows
                ? this._ttHeldRows.get(page)?.length ?? 0
                : page._ttRows = (page._ttRows ?? -1) + 1;
            keys.filter(isSign).forEach((key, i) => (key.place ??= `${row} ${i}`));
            // Split keyboard: where to cut depends on all the rows.
            if (this._ttHeldRows) {
                const rows = this._ttHeldRows.get(page) ?? [];
                rows.push(keys.filter(t => t.action !== 'emoji' || emojis));
                this._ttHeldRows.set(page, rows);
                return;
            }
            const shown = keys.filter(t => t.action !== 'emoji' || emojis);
            const already = page.get_n_children();
            const {purpose} = this._keyboardController;
            if (!this._ttWantedSplit &&
                (purpose === Clutter.InputContentPurpose.EMAIL || purpose === Clutter.InputContentPurpose.URL)) {
                const width = keys.reduce((total, t) => total + (t.width ?? 1) + (t.leftOffset ?? 0), 0);
                const [columns] = page.getRatio();
                if (columns - width === 0.5)
                    keys[0].leftOffset = (keys[0].leftOffset ?? 0) + 0.5;
            }
            original.call(this, keys, page, ...args);
            // GNOME does not say what a key does: note it for _putFinger.
            page.get_children().slice(already).forEach((key, i) => {
                key._ttAction = shown[i]?.action ?? null;
                key._ttPlace = shown[i]?.place;
            });
        });

        this._injections.overrideMethod(proto, '_setActiveLevel', original => function (...args) {
            original.apply(this, args);
            if (!this._currentPage)
                return;
            const [columns, rows] = this._currentPage.getRatio();
            this._aspectContainer.setRatio(columns * MAX_STRETCH, rows);
            this._emojiSelection._bottomRow.setRatio(columns * MAX_STRETCH, 1);
            extension._words?.pageChanged(this);
        });

        this._injections.overrideMethod(proto, '_relayout', () => function () {
            extension._resize(this);
        });
    }

    // Part of the screen for the right half, or 0 when the keyboard is in one piece: in portrait, and
    // for the number pads.
    _splitShare(purpose) {
        const monitor = Main.layoutManager.keyboardMonitor;
        const {DIGITS, NUMBER, PHONE} = Clutter.InputContentPurpose;
        if (!monitor || monitor.height >= monitor.width || !this._settings.get_boolean('split') ||
            [DIGITS, NUMBER, PHONE].includes(purpose))
            return 0;
        return this._settings.get_int('split-width') / 100;
    }

    _splitKeys(keyboard, heldRows) {
        keyboard._ttSplit = null;
        if (heldRows?.size) {
            const {pages, left, right, gap} = splitPages([...heldRows.values()], keyboard._ttWantedSplit);
            keyboard._ttSplit = {left, right};
            [...heldRows.keys()].forEach((page, i) => {
                page._nRows = page._currentCol = page._maxCols = 0;
                for (const row of pages[i]) {
                    page.appendRow();
                    keyboard._addRowKeys(row, page, true);
                }
                // The grid gives no width to columns without a key.
                page._gridLayout.attach(new St.Widget({reactive: false}),
                    gap.start * KEY_SIZE, KEY_SIZE, gap.width * KEY_SIZE, KEY_SIZE);
            });
        }
        this._arrangeBar(keyboard);
    }

    // After a rotation or a change of setting.
    _updateSplit(keyboard) {
        if (!keyboard?._layers || keyboard !== Main.keyboard._keyboard ||
            keyboard._ttWantedSplit === this._splitShare(keyboard._keyboardController.purpose))
            return;
        this._rebuildKeys(keyboard);
    }

    _rebuildKeys(keyboard) {
        if (!keyboard?._layers)
            return;
        this._forgetFingers(keyboard);
        keyboard._updateKeys();
    }

    // Split keyboard: the words and the edit keys go above the two halves, within reach of the thumbs.
    _arrangeBar(keyboard) {
        const monitor = Main.layoutManager.keyboardMonitor;
        const split = keyboard._ttSplit;
        let halves = null;
        if (split && monitor) {
            const start = keyboard._ttEdit?.toggleWidth ?? 0;
            halves = {
                left: Math.round(monitor.width * split.left) - start - BAR_PADDING,
                right: Math.round(monitor.width * split.right) - BAR_PADDING,
            };
        }
        if (this._words?.box && this._words.isOn(keyboard))
            arrangeHalves(this._words.box, 1, halves);
        if (keyboard._ttEdit)
            arrangeHalves(keyboard._ttEdit.box, 2, halves);
    }

    _resize(keyboard) {
        const monitor = Main.layoutManager.keyboardMonitor;
        if (!monitor)
            return;

        const portrait = monitor.height >= monitor.width;
        const share = this._settings.get_int(portrait ? 'height-portrait' : 'height-landscape');
        const keysHeight = Math.round(monitor.height * share / 100);
        const bar = keyboard._ttSuggestions ? SUGGESTIONS_HEIGHT : HEIGHT_WITHOUT_SUGGESTIONS;
        // TouchUp adds a margin at the bottom for its navigation bar.
        const margin = keyboard.get_theme_node().get_padding(St.Side.BOTTOM);
        keyboard._ttMargin = margin;

        const fontSize = Math.round(Math.clamp(keysHeight / 4 * 0.38, 16, 27));
        if (fontSize !== keyboard._ttFontSize) {
            keyboard._ttFontSize = fontSize;
            keyboard._aspectContainer.set_style(`font-size: ${fontSize}px;`);
        }

        const height = Math.min(keysHeight + bar + margin, Math.round(monitor.height * 0.55));
        keyboard.width = monitor.width;
        keyboard.height = height;
        // Not from here: GNOME may be in the middle of changing the keys.
        this._later(0, () => this._updateSplit(keyboard));
    }

    // GNOME raises the window from the cursor position, but forgets to:
    // - when the keyboard opens again on the same field, because the position did not change;
    // - in Firefox, because Mutter only passes the position on when the window frame is redrawn,
    //   not just the page.
    // So keep the last known position or, failing that, the place that was tapped.
    _followCursor(keyboard) {
        const tracker = keyboard._focusTracker;
        tracker._setCurrentRect = rect => {
            const [x, y] = [rect.origin.x, rect.origin.y];
            const [width, height] = [Math.max(rect.size.width, 1), rect.size.height];
            // Firefox first reports an empty cursor.
            if (height <= 1)
                return;

            const window = tracker._currentWindow;
            const frame = window?.get_frame_rect();
            if (frame) {
                // Without this offset, a cursor that went above the screen would be ignored.
                const top = frame.y + this._windowOffset(window);
                if (x + width <= frame.x || x >= frame.x + frame.width ||
                    y + height <= top || y >= top + frame.height)
                    return;
            }

            // Right after a tap, it is still the position of the previous field that arrives.
            if (this._isFirefox(window) && this._tap &&
                (GLib.get_monotonic_time() - this._tap.date) / 1000 < FIREFOX_DELAY)
                return;

            keyboard._ttCursor = {
                window, date: GLib.get_monotonic_time(),
                x, y: y - this._windowOffset(window), width, height,
            };
            // During a rotation, the window and the screen do not agree yet.
            if (keyboard._ttRotation)
                return;
            const old = tracker._rect;
            if (old && old.origin.x === x && old.origin.y === y &&
                old.size.width === width && old.size.height === height)
                return;

            tracker._rect = new Graphene.Rect();
            tracker._rect.init(x, y, width, height);
            tracker.emit('position-changed');
        };

        // A window that is raised, or on its way up, follows the new height: the type of field, and so
        // the word bar, is often known only once the keyboard has begun to open.
        const box = Main.layoutManager.keyboardBox;
        box.connectObject('notify::height', () => this._later(0, () => {
            if (Main.keyboard._keyboard === keyboard && !keyboard._ttRotation && keyboard._focusWindow &&
                keyboard._ttRaisedBy && keyboard._ttRaisedBy !== box.height)
                keyboard._animateWindow(keyboard._focusWindow, true);
        }), keyboard);

        // Rotation with the keyboard open: GNOME puts the window back, so raise it again.
        Main.layoutManager.connectObject('monitors-changed', () => {
            this._tap = null;
            keyboard._ttCursor = null;
            if (!keyboard._keyboardVisible)
                return;
            const rotation = keyboard._ttRotation = {};
            this._later(ROTATION_DELAY, () => {
                if (Main.keyboard._keyboard !== keyboard || keyboard._ttRotation !== rotation)
                    return;
                keyboard._ttRotation = null;
                if (!keyboard._keyboardVisible)
                    return;
                const window = keyboard._focusWindow;
                const actor = window?.get_compositor_private();
                if (actor) {
                    actor.remove_transition('y');
                    // A maximized window is only shifted on screen, a floating one has really been moved:
                    // its normal position is still the one from before.
                    if (window.is_fullscreen() || (window.is_maximized?.() ?? window.get_maximized()))
                        keyboard._focusWindowStartY = actor.y = window.get_buffer_rect().y;
                    keyboard._animateWindow(window, true);
                } else {
                    this._locateInput(keyboard);
                }
            });
        }, keyboard);
    }

    _isFirefox(window) {
        return window?.get_wm_class()?.toLowerCase().includes('firefox') ?? false;
    }

    // In a new tab, the field in the middle of the page is a decoy: Firefox types in the address bar
    // at the top, and raising the window would hide the text. Only those pages have no title before
    // the name of Firefox.
    _isNewTab(window) {
        return this._isFirefox(window) &&
            /^(Navigation privée de )?Mozilla Firefox( Private Browsing)?$/.test(window.get_title() ?? '');
    }

    // Decides, when the keyboard opens, whether the window has to go up.
    _locateInput(keyboard) {
        const window = global.display.focus_window;
        if (!window)
            return;
        const input = this._findInput(keyboard, window);
        if (!input)
            return;

        // GNOME may have decided while the keyboard was closed, for a field left since: start over. Its
        // rest position is still right, even if a gesture has already begun to raise the window.
        const rest = keyboard._focusWindow === window ? keyboard._focusWindowStartY : null;
        if (rest !== null)
            keyboard._setFocusWindow(null);
        if (input.height)
            keyboard.setCursorLocation(window, input.x, input.y, input.width, input.height);
        if (rest === null)
            return;
        if (keyboard._focusWindow === window) {
            keyboard._focusWindowStartY = rest;
        } else if (window.get_compositor_private()?.y !== rest) {
            keyboard._focusWindowStartY = rest;
            keyboard._animateWindow(window, false);
            keyboard._focusWindowStartY = null;
        }
    }

    // Returns where the text goes, window at rest; without a height, it is at the top of the window.
    _findInput(keyboard, window) {
        if (this._isNewTab(window))
            return {};

        const tap = this._tap;
        const screen = Main.layoutManager.keyboardMonitor;
        // Firefox does not always give the position of the field just tapped: the tap stays valid until
        // the next reliable position.
        const tapValid = tap && tap.y < screen.y + screen.height &&
            ((GLib.get_monotonic_time() - tap.date) / 1000 < RECENT_TAP ||
            this._isFirefox(window));
        const cursor = keyboard._ttCursor;

        if (cursor?.window === window && (!tapValid || cursor.date >= tap.date))
            return cursor;
        if (tapValid) {
            return {
                x: tap.x, y: tap.y - HALF_FIELD_HEIGHT,
                width: 1, height: 2 * HALF_FIELD_HEIGHT,
            };
        }
        return null;
    }

    // TouchUp's margin only appears once the keyboard is shown.
    _followMargin(keyboard) {
        keyboard.connect('style-changed', () => {
            if (!this._timers || keyboard._ttMargin === undefined ||
                keyboard.get_theme_node().get_padding(St.Side.BOTTOM) === keyboard._ttMargin)
                return;
            this._later(0, () => {
                if (Main.keyboard._keyboard === keyboard)
                    keyboard._relayout();
            });
        });
    }

    // The suggestion bar takes no room until the first suggestion, then keeps it so that the keys do
    // not jump while typing.
    _prepareSuggestions(keyboard) {
        const bar = keyboard._suggestions;
        bar.x_align = Clutter.ActorAlign.FILL;
        bar.add_style_class_name('two-thumbs-empty');
        if (this._words)
            this._words.attach(keyboard, word => this._typeWord(keyboard, word));
        if (this._settings.get_boolean('edit-keys'))
            this._prepareEditKeys(keyboard);
        if (this._words || keyboard._ttEdit) {
            this._prepareBar(keyboard);
            this._arrangeBar(keyboard);
            return;
        }
        bar.connect('child-added', (_bar, child) => {
            child.x_expand = true;
            if (keyboard._ttSuggestions)
                return;
            keyboard._ttSuggestions = true;
            bar.remove_style_class_name('two-thumbs-empty');
            keyboard._relayout();
        });
    }

    _prepareEditKeys(keyboard) {
        const bar = keyboard._suggestions;
        keyboard._ttEdit = new EditKeys(keyboard, {
            labels: {edit: _('Cut, copy and paste'), all: _('All'), cut: _('Cut'), copy: _('Copy'), paste: _('Paste')},
            words: () => this._words,
            run: action => keyboard._ttSend(action),
            onUsed: () => {
                this._vibrator.vibrate();
                this._words?.move();
            },
            onChanged: () => keyboard._ttUpdateBar?.(),
        });
        // Without our words, GNOME's own suggestions come and go in the same bar.
        bar.setVisible = () => {};
        bar.clear = () => bar.get_children()
            .filter(child => !keyboard._ttEdit.own.includes(child))
            .forEach(child => child.destroy());
    }

    // The bar is there from the start, except in fields that have no use for it. It stays on the pages
    // of digits and signs, so that the window does not move.
    _prepareBar(keyboard) {
        const updateBar = keyboard._ttUpdateBar = () => {
            const visible = (this._words?.allowed ?? false) ||
                (!!keyboard._ttEdit && !Main.sessionMode.isLocked);
            if (visible === keyboard._ttSuggestions)
                return;
            keyboard._ttSuggestions = visible;
            if (visible)
                keyboard._suggestions.remove_style_class_name('two-thumbs-empty');
            else
                keyboard._suggestions.add_style_class_name('two-thumbs-empty');
            keyboard._relayout();
        };
        const update = () => keyboard._ttEdit ? keyboard._ttEdit.update() : updateBar();
        for (const signal of ['purpose-changed', 'content-hints-changed'])
            keyboard._keyboardController.connect(signal, () => update());
        this._later(0, () => {
            if (Main.keyboard._keyboard === keyboard)
                update();
        });
    }

    _typeWord(keyboard, word) {
        const {eraseAfter, erase, type} = this._words?.replace(word) ?? {};
        if (type === undefined)
            return;
        if (eraseAfter) {
            const controller = keyboard._keyboardController;
            this._words.eraseAfter(eraseAfter);
            keyboard._ttSend(() => {
                for (let i = 0; i < eraseAfter; i++) {
                    controller.keyvalPress(Clutter.KEY_Delete);
                    controller.keyvalRelease(Clutter.KEY_Delete);
                }
            });
        }
        if (erase)
            this._erase(keyboard, erase);
        keyboard._keyboardController.commit(type, new Set()).then(() => {
            keyboard._updateLevelFromHints?.(true);
        }).catch(console.error);
        this._words.wordChosen();
    }

    _prepareKeys(keyboard) {
        for (const key of keyboard._layers?.['shift']?.shiftKeys ?? [])
            key.keyButton.add_style_class_name('two-thumbs-shift');

        for (const page of Object.values(keyboard._layers ?? {})) {
            for (const key of page.get_children())
                this._followKey(keyboard, key);
        }
        this._addSigns(keyboard);
    }

    // Small digit or sign above each letter, typed by sliding down.
    _addSigns(keyboard) {
        const {default: small, shift: capitals, opt} = keyboard._layers ?? {};
        if (!FOLLOW_FINGERS || !opt || !this._settings.get_boolean('flick'))
            return;
        const signs = new Map(opt.get_children().filter(key => key._ttPlace)
            .map(key => [key._ttPlace, key.keyButton.label]));
        for (const key of [small, capitals].flatMap(page => page?.get_children() ?? [])) {
            const button = key.keyButton;
            let sign = key._ttPlace && signs.get(key._ttPlace);
            if (sign === button?.label)
                sign = null;
            // A letter without a sign still lines up with the others.
            if (!sign && !/^\p{L}$/u.test(button?.label ?? ''))
                continue;
            const face = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
            const middle = {x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.CENTER};
            const letter = new St.Label({...middle, text: button.label, y_align: Clutter.ActorAlign.CENTER, translation_y: 6});
            const hint = new St.Label({...middle, text: sign ?? '', y_align: Clutter.ActorAlign.START, style_class: 'two-thumbs-sign'});
            face.add_child(letter);
            face.add_child(hint);
            button.set_child(face);
            if (sign)
                key._ttSign = {text: sign, letter, hint};
        }
    }

    _setFlick(finger, flick) {
        if (!!finger.flick === flick)
            return;
        const {key} = finger;
        const {text, letter, hint} = key._ttSign;
        finger.flick = flick ? text : null;
        letter.opacity = flick ? 60 : 255;
        if (flick) {
            clearTimeout(finger.timer);
            hint.add_style_class_name('two-thumbs-sign-chosen');
        } else {
            hint.remove_style_class_name('two-thumbs-sign-chosen');
        }
        const popup = this._popups?.get(key.keyButton);
        if (popup)
            popup.text = flick ? text : key.keyButton.label;
    }

    // The popup follows the pressed state of the key.
    _followKey(keyboard, key) {
        const button = key.keyButton;
        if (!FOLLOW_FINGERS && key._keyval)
            key.connect('keyval', () => this._noteKey(key));
        if (!button?.label || key._hasAction || key._keyval || button.label.trim() === '')
            return;

        let pressed = false;
        const follow = () => {
            const now = button.mapped && button.has_style_pseudo_class('active');
            if (now === pressed)
                return;
            pressed = now;
            if (pressed && !FOLLOW_FINGERS)
                this._vibrator.vibrate();
            if (pressed)
                this._showPopup(keyboard, button);
            else
                this._hidePopup(button);
        };
        button.connect('notify::pseudo-class', follow);
        button.connect('notify::mapped', follow);
        button.connect('destroy', () => {
            this._popups?.get(button)?.destroy();
            this._popups?.delete(button);
        });
    }

    // ---------- Sending text ----------

    // Two letters sent in a row while GNOME is running late: the application only keeps the last one.
    // So wait for the first to be gone, and group the ones that follow.
    _queueText(keyboard) {
        const controller = keyboard._keyboardController;
        const send = controller.commit;
        const queue = [];
        let waiting = 0;
        let closed = false;
        let lastKey = 0;

        const resume = () => {
            waiting = 0;
            advance();
            return GLib.SOURCE_REMOVE;
        };
        const advance = () => {
            if (closed || waiting || !queue.length)
                return;
            const now = GLib.get_monotonic_time() / 1000;
            const delay = Math.ceil(lastKey + DELAY_AFTER_KEY - now);
            if (!queue[0].action && delay > 0) {
                waiting = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, resume);
                return;
            }
            const item = queue.shift();
            if (item.action) {
                // The next key does not have to wait: keys stay in order.
                lastKey = now;
                waiting = GLib.idle_add(GLib.PRIORITY_DEFAULT + 10, resume);
                item.action();
                return;
            }
            let {text} = item;
            const allDone = [item.done];
            while (queue[0]?.text) {
                const next = queue.shift();
                text += next.text;
                allDone.push(next.done);
            }
            // Mutter finishes sending at priority 1: come back right after.
            waiting = GLib.idle_add(GLib.PRIORITY_DEFAULT + 10, resume);
            Main.inputMethod.commit(text);
            allDone.forEach(done => done());
        };

        keyboard._ttSend = action => {
            queue.push({action});
            advance();
        };
        controller.commit = (text, modifiers) => new Promise((done, fail) => {
            const direct = Main.inputMethod.currentFocus && !modifiers?.size &&
                !controller._oskCompletionEnabled &&
                controller._currentSource?.type !== InputSourceManager.INPUT_SOURCE_TYPE_IBUS;
            if (this._words?.type(text))
                keyboard._ttSend(() => this._pressBackspace(controller));
            if (direct)
                queue.push({text, done});
            else
                queue.push({action: () => send.call(controller, text, modifiers).then(done, fail)});
            advance();
        });
        // Also used by GNOME itself when the fingers are not followed here.
        controller.toggleDelete = enabled => {
            this._stopErasing(keyboard);
            if (enabled) {
                this._erase(keyboard);
                keyboard._ttErasing = setTimeout(() => this._startErasing(keyboard), LONG_PRESS_DELAY);
            }
        };
        keyboard.connect('destroy', () => {
            closed = true;
            this._stopErasing(keyboard);
            if (waiting)
                GLib.source_remove(waiting);
        });
    }

    // ---------- Fingers ----------

    // GNOME treats each key as a separate button: a tap between two keys is lost, so is one that
    // slips, and only one gesture succeeds at a time. Like phone keyboards, follow every finger here
    // and pick the nearest key.
    _followFingers(keyboard) {
        keyboard._ttFingers = new Map();
        keyboard.connect('notify::mapped', () => {
            if (keyboard.mapped) {
                this._vibrator?.prepare();
                this._words?.prepare();
                this._words?.forgetText();
                keyboard._ttEdit?.update();
            } else {
                if (keyboard._ttEdit?.open)
                    keyboard._ttEdit.setOpen(false);
                this._forgetFingers(keyboard);
            }
        });
        if (!FOLLOW_FINGERS)
            return;
        keyboard.connect('captured-event', (_keyboard, event) => {
            const handled = this._vibrator && this._handleEvent(keyboard, event);
            return handled ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        });
        keyboard.connect('destroy', () => this._forgetFingers(keyboard));
    }

    _forgetFingers(keyboard) {
        for (const id of [...keyboard._ttFingers.keys()])
            this._liftFinger(keyboard, id, false);
    }

    _handleEvent(keyboard, event) {
        const fingers = keyboard._ttFingers;
        const sequence = event.get_event_sequence();
        const id = sequence ? sequence.get_slot() : 'pointer';
        switch (event.type()) {
        case Clutter.EventType.BUTTON_PRESS:
            if (event.get_button() !== Clutter.BUTTON_PRIMARY)
                return false;
            // falls through
        case Clutter.EventType.TOUCH_BEGIN:
            // End never received, for example if a GNOME gesture took the finger.
            this._liftFinger(keyboard, id, false);
            return this._putFinger(keyboard, id, ...event.get_coords());
        case Clutter.EventType.MOTION:
        case Clutter.EventType.TOUCH_UPDATE:
            if (!fingers.has(id))
                return false;
            this._moveFinger(keyboard, fingers.get(id), ...event.get_coords());
            return true;
        case Clutter.EventType.BUTTON_RELEASE:
        case Clutter.EventType.TOUCH_END:
            return this._liftFinger(keyboard, id, true);
        case Clutter.EventType.TOUCH_CANCEL:
            return this._liftFinger(keyboard, id, false);
        default:
            return false;
        }
    }

    // The key under the finger, or the nearest one if it falls in a gap.
    _nearestKey(page, x, y, split) {
        let nearest = null, distance = Infinity;
        for (const key of page.get_children()) {
            if (!key.keyButton)
                continue;
            const [tx, ty] = key.get_transformed_position();
            const [width, height] = key.get_transformed_size();
            const dx = Math.max(tx - x, 0, x - tx - width);
            const dy = Math.max(ty - y, 0, y - ty - height);
            // The row counts first: left of the "a" we want an "a", not a "q".
            const gap = dx + dy * 4;
            // Between the two halves of the split keyboard, a finger touches nothing.
            const reach = (split ? Math.min(width, height) : width) * 0.75;
            if (gap < distance && dx <= reach)
                [nearest, distance] = [key, gap];
        }
        return nearest;
    }

    _putFinger(keyboard, id, x, y) {
        const page = keyboard._currentPage;
        if (!page?.mapped)
            return false;
        // Above are the suggestions; below, TouchUp's bar.
        const [, top] = page.get_transformed_position();
        const [, height] = page.get_transformed_size();
        const word = y < top && this._nearestWord(x);
        if (!word && (y < top || y > top + height))
            return false;
        const key = word ? null : this._nearestKey(page, x, y, keyboard._ttSplit);
        if (!word && !key)
            return false;

        this._openMenu?._hideSubkeys();
        this._openMenu = null;
        // Typing with two thumbs: the letter still held is typed as soon as the next finger lands.
        for (const other of keyboard._ttFingers.values()) {
            if (other.mode === 'key' && !other.done && this._canOverlap(other.key)) {
                other.key.keyButton.remove_style_pseudo_class('active');
                clearTimeout(other.timer);
                this._type(keyboard, other);
            }
        }

        if (word) {
            word.held = word.word;
            keyboard._ttFingers.set(id, {mode: 'word', button: word});
            word.add_style_pseudo_class('active');
            this._vibrator.vibrate();
            return true;
        }

        const finger = {key, page, x, y, start: [x, y], date: GLib.get_monotonic_time(), mode: 'key', done: false};
        keyboard._ttFingers.set(id, finger);
        this._vibrator.vibrate();
        key.keyButton.add_style_pseudo_class('active');
        this._waitForLongPress(keyboard, finger);

        // These keys act as soon as they are touched.
        if (key._ttAction === 'delete') {
            finger.done = true;
            this._erase(keyboard);
        } else if (key._ttAction === 'levelSwitch') {
            finger.done = true;
            key.keyButton.emit('clicked', 1);
        }
        return true;
    }

    _nearestWord(x) {
        return this._words?.buttons.find(button => {
            const [bx] = button.get_transformed_position();
            const [width] = button.get_transformed_size();
            return button.mapped && button.word && x >= bx - KEY_MARGIN && x <= bx + width + KEY_MARGIN;
        });
    }

    _canOverlap(key) {
        return !key._ttAction || key._ttAction === 'modifier';
    }

    _waitForLongPress(keyboard, finger) {
        clearTimeout(finger.timer);
        finger.timer = setTimeout(() => this._longPress(keyboard, finger), LONG_PRESS_DELAY);
    }

    _moveFinger(keyboard, finger, x, y) {
        [finger.x, finger.y] = [x, y];
        if (finger.mode === 'word')
            return;
        if (finger.mode === 'accents') {
            this._chooseAccent(finger);
        } else if (finger.mode === 'cursor') {
            this._moveCursor(keyboard, finger);
        } else if (!finger.done && this._flicks(finger)) {
            this._setFlick(finger, true);
        } else if (!finger.done && !finger.key._ttAction && !finger.key._keyval &&
            finger.page === keyboard._currentPage &&
            (GLib.get_monotonic_time() - finger.date) / 1000 > SHORT_PRESS_TIME) {
            const [tx, ty] = finger.key.get_transformed_position();
            const [width, height] = finger.key.get_transformed_size();
            if (x > tx - KEY_MARGIN && x < tx + width + KEY_MARGIN &&
                y > ty - KEY_MARGIN && y < ty + height + KEY_MARGIN)
                return;
            const key = this._nearestKey(finger.page, x, y, keyboard._ttSplit);
            if (!key || key === finger.key || key._ttAction || key._keyval)
                return;
            finger.key.keyButton.remove_style_pseudo_class('active');
            key.keyButton.add_style_pseudo_class('active');
            finger.key = key;
            finger.start = [x, y];
            this._waitForLongPress(keyboard, finger);
        }
    }

    // The finger slides down from a key that has a sign.
    _flicks(finger) {
        const {key, x, y, start} = finger;
        if (!key._ttSign)
            return false;
        const down = y - start[1];
        const needed = key.height * (finger.flick ? FLICK_BACK : FLICK);
        const flicks = down > needed && Math.abs(x - start[0]) < down;
        if (!flicks && finger.flick)
            this._setFlick(finger, false);
        return flicks;
    }

    // Returns true if the finger was being followed. Without accept, nothing is typed.
    _liftFinger(keyboard, id, accept) {
        const finger = keyboard._ttFingers.get(id);
        if (!finger)
            return false;
        keyboard._ttFingers.delete(id);
        clearTimeout(finger.timer);
        finger.stop?.();
        const button = finger.button ?? finger.key.keyButton;
        button.remove_style_pseudo_class('active');

        if (finger.mode === 'word') {
            if (accept)
                button.emit('clicked', 1);
        } else if (finger.mode === 'accents') {
            // If the finger did not move, the menu stays open and the accent can be tapped.
            finger.choice?.remove_style_class_name('two-thumbs-choice');
            if (accept)
                finger.choice?.emit('clicked', 1);
        } else if (finger.mode === 'key' && accept) {
            this._type(keyboard, finger);
        }
        if (finger.flick)
            this._setFlick(finger, false);
        return true;
    }

    _type(keyboard, finger) {
        if (finger.done)
            return;
        finger.done = true;
        let {key} = finger;
        const page = keyboard._currentPage;
        const {default: small, shift: capitals} = keyboard._layers;
        // After a capital, the page changes under the finger already resting on the next letter.
        if (page !== finger.page && !key._ttAction && !key._keyval &&
            [small, capitals].includes(page) && [small, capitals].includes(finger.page))
            key = page.get_child_at_index(finger.page.get_children().indexOf(key)) ?? key;

        if (finger.flick) {
            key.emit('commit', finger.flick);
        } else if (key._keyval) {
            this._noteKey(key);
            keyboard._ttSend(() => key.keyButton.emit('clicked', 1));
        } else {
            key.keyButton.emit('clicked', 1);
        }
    }

    // Enter and the arrows change the text in a way only the application knows.
    _noteKey(key) {
        if ([Clutter.KEY_Return, Clutter.KEY_KP_Enter].includes(Number(key._keyval)))
            this._words?.enter();
        else
            this._words?.move();
    }

    _erase(keyboard, count = 1) {
        const controller = keyboard._keyboardController;
        this._words?.erase(count);
        keyboard._ttSend(() => {
            for (let i = 0; i < count; i++)
                this._pressBackspace(controller);
            keyboard._updateLevelFromHints?.(true);
        });
    }

    _pressBackspace(controller) {
        controller.keyvalPress(Clutter.KEY_BackSpace);
        controller.keyvalRelease(Clutter.KEY_BackSpace);
    }

    _longPress(keyboard, finger) {
        const {key} = finger;
        const button = key.keyButton;
        if (key._ttAction === 'delete') {
            this._startErasing(keyboard);
            finger.stop = () => this._stopErasing(keyboard);
        } else if (key._ttAction === 'levelSwitch') {
            // Caps lock.
            key.emit('long-press');
            keyboard._longPressed = false;
        } else if (key._extendedKeys?.length > 0) {
            this._vibrator.vibrate();
            this._hidePopup(button, true);
            key._ensureExtendedKeysPopup();
            key._showSubkeys();
            finger.mode = 'accents';
            finger.start = [finger.x, finger.y];
            this._openMenu = key;
            key.connectObject('destroy', () => {
                if (this._openMenu === key)
                    this._openMenu = null;
            }, this);
        } else if (button.label === ' ') {
            // Long press on the space bar, then the finger moves the text cursor.
            this._vibrator.vibrate();
            finger.mode = 'cursor';
            finger.start = [finger.x, finger.y];
            keyboard.add_style_class_name('two-thumbs-cursor');
            finger.stop = () => {
                keyboard.remove_style_class_name('two-thumbs-cursor');
                this._words?.move();
            };
        }
    }

    // Letter by letter, then word by word. GNOME does it from the text the application reports, which
    // may be late, and some applications do not report any.
    _startErasing(keyboard) {
        this._stopErasing(keyboard);
        let times = 0;
        const again = () => {
            times++;
            const byWord = times > ERASE_LETTERS;
            this._erase(keyboard, byWord ? this._words?.lastWordLength : 1);
            keyboard._ttErasing = setTimeout(again, byWord ? ERASE_WORD_REPEAT : ERASE_REPEAT);
        };
        keyboard._ttErasing = setTimeout(again, ERASE_REPEAT);
    }

    _stopErasing(keyboard) {
        clearTimeout(keyboard._ttErasing);
        keyboard._ttErasing = 0;
    }

    _moveCursor(keyboard, finger) {
        const {x, y, start} = finger;
        const controller = keyboard._keyboardController;
        const send = (count, backward, forward) => {
            const direction = count < 0 ? backward : forward;
            const selecting = keyboard._ttEdit?.selecting;
            if (selecting)
                controller.keyvalPress(Clutter.KEY_Shift_L);
            for (let i = 0; i < Math.abs(count); i++) {
                controller.keyvalPress(direction);
                controller.keyvalRelease(direction);
            }
            if (selecting)
                controller.keyvalRelease(Clutter.KEY_Shift_L);
        };
        const stepX = Math.trunc((x - start[0]) / CURSOR_STEP_X);
        const stepY = Math.trunc((y - start[1]) / CURSOR_STEP_Y);
        // One direction at a time: a finger that strays a little does not change line.
        if (stepY !== 0) {
            send(stepY, Clutter.KEY_Up, Clutter.KEY_Down);
            finger.start = [x, start[1] + stepY * CURSOR_STEP_Y];
        } else if (stepX !== 0) {
            send(stepX, Clutter.KEY_Left, Clutter.KEY_Right);
            start[0] += stepX * CURSOR_STEP_X;
        }
    }

    // Without lifting the finger after the long press, slide to the accent.
    _chooseAccent(finger) {
        const {key, x, y} = finger;
        if (!key._menu?.isOpen)
            return;
        const [x0, y0] = finger.start;
        if (!finger.choice && Math.hypot(x - x0, y - y0) < SLIDE_THRESHOLD)
            return;

        // Only the horizontal position counts, unless the finger goes down.
        const [, top] = key.keyButton.get_transformed_position();
        const cancelled = y > top + key.keyButton.height * 1.5;
        let choice = null, distance = Infinity;
        for (const accent of cancelled ? [] : key._menu.box.get_children()) {
            const [ax] = accent.get_transformed_position();
            const gap = Math.abs(x - (ax + accent.width / 2));
            if (gap < distance)
                [choice, distance] = [accent, gap];
        }
        if (choice === finger.choice)
            return;
        finger.choice?.remove_style_class_name('two-thumbs-choice');
        choice?.add_style_class_name('two-thumbs-choice');
        finger.choice = choice;
    }

    // ---------- Popups ----------

    _popupsWanted() {
        if (!this._popups || !this._settings.get_boolean('popups'))
            return false;
        // No large letter while a password is being typed.
        const purpose = Main.inputMethod.contentPurpose;
        if (purpose === Clutter.InputContentPurpose.PASSWORD ||
            purpose === Clutter.InputContentPurpose.PIN)
            return false;
        return !this._touchUpShowsPopups();
    }

    _touchUpShowsPopups() {
        const touchUp = Main.extensionManager.lookup('touchup@mityax');
        if (touchUp?.state !== EXTENSION_ACTIVE)
            return false;
        try {
            this._touchUpSettings ??= touchUp.stateObj.getSettings();
            return this._touchUpSettings.get_boolean('osk-key-popups-enabled');
        } catch {
            return true;
        }
    }

    // Drawing a popup takes time: each key keeps its own, hidden.
    _showPopup(keyboard, button) {
        if (!this._popupsWanted())
            return;
        const fontSize = keyboard._ttFontSize ?? 22;
        const placement = [fontSize, ...button.get_transformed_position(), ...button.get_transformed_size()].join();
        let popup = this._popups.get(button);
        if (popup && popup.placement !== placement) {
            popup.destroy();
            popup = null;
        }
        if (!popup) {
            popup = new KeyPopup(button, fontSize);
            popup.placement = placement;
            Main.layoutManager.uiGroup.add_child(popup);
            this._popups.set(button, popup);
        }
        popup.wanted = true;
        popup.text = button.label;
        Main.layoutManager.uiGroup.set_child_above_sibling(popup, null);
        popup.show();
    }

    _hidePopup(button, immediately = false) {
        const popup = this._popups?.get(button);
        if (!popup)
            return;
        popup.wanted = false;
        if (immediately) {
            popup.hide();
            return;
        }
        this._later(POPUP_TIME_AFTER_RELEASE, () => {
            if (this._popups.get(button) === popup && !popup.wanted)
                popup.hide();
        });
    }

    _forgetPopups() {
        for (const popup of this._popups.values())
            popup.destroy();
        this._popups.clear();
    }

    _later(delay, action) {
        const id = setTimeout(() => {
            this._timers.delete(id);
            action();
        }, delay);
        this._timers.add(id);
    }
}
