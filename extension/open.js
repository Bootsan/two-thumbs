// SPDX-License-Identifier: GPL-2.0-or-later
// Opens the keyboard when a text field is tapped, in the applications chosen in the settings: those
// that do not ask for it themselves, or only at the second tap. Nothing changes elsewhere.
//
// Inspired by TechNick Native OSK Fix v11 (Nick Simoneau, MIT licence, see LICENSE-TechNick). The
// original opens the keyboard at each tap while a field is active, wherever the finger is. Here the
// tap must also be near the text cursor.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Firefox reports its cursor late: do not rely on it. It opens the keyboard alone, except at the first
// tap on a field when none was active: help only with that tap.
const LATE_CURSOR = ['firefox'];

const CLASS_PREFIX = 'class:';
const MAX_SEEN = 10;

const MAX_TRAVEL = 16;       // beyond, the finger is scrolling (px)
const MAX_DURATION = 700;    // beyond, it is a long press (ms)
const HALF_LINE = 24;        // above and below the middle of the cursor (px)
const LEFT_MARGIN = 40;      // left of a cursor that has not moved (px)
const FIELD_MARGIN = 160;    // below the cursor, in a field with several lines (px)
const UNKNOWN_MARGIN = 100;  // the same, when the number of lines is unknown (px)
const BAR_HEIGHT = 50;       // top bar of a terminal: buttons, tabs (px)
const DELAYS = [160, 320];   // time for the application to react (ms)
const FIREFOX_DELAY = 200;   // later, a page has loaded (ms)

export class TapToOpen {
    constructor(settings) {
        this._fingers = new Set();
        this._tap = null;
        this._timer = 0;
        this._cursors = new WeakMap(); // window -> {x, y, h, number}
        this._number = 0;
        this._settings = settings;
        this._tracker = Shell.WindowTracker.get_default();

        Main.inputMethod.connectObject('cursor-location-changed',
            (_im, rect) => this._noteCursor(rect), this);
        global.stage.connectObject('captured-event', (_stage, event) => {
            this._onEvent(event);
            return Clutter.EVENT_PROPAGATE;
        }, this);
        global.display.connectObject('notify::focus-window', () => this._rememberWindow(), this);

        // The active field does not give its cursor again when the extension starts.
        const known = Main.keyboard.keyboardActor?._focusTracker?._rect;
        if (known && this._fieldActive())
            this._noteCursor(known);
    }

    destroy() {
        global.display.disconnectObject(this);
        global.stage.disconnectObject(this);
        Main.inputMethod.disconnectObject(this);
        this._cancel();
    }

    _cancel() {
        this._tap = null;
        if (this._timer) {
            GLib.source_remove(this._timer);
            this._timer = 0;
        }
    }

    _noteCursor(rect) {
        const window = global.display.focus_window;
        const actor = window?.get_compositor_private();
        if (!actor || !Number.isFinite(rect.origin.x) || !Number.isFinite(rect.origin.y))
            return;
        // Position in the window: GNOME raises it while the keyboard is open.
        const x = rect.origin.x - actor.x;
        const y = rect.origin.y - actor.y;
        const h = Math.max(rect.size.height, 1);
        const before = this._cursors.get(window);
        if (before && before.x === x && before.y === y && before.h === h)
            return;
        this._cursors.set(window, {x, y, h, number: ++this._number});
    }

    _is(window, names) {
        const wmClass = window.get_wm_class()?.toLowerCase() ?? '';
        return names.some(name => wmClass.includes(name));
    }

    _helped(window) {
        const apps = this._settings.get_strv('helped-apps');
        const app = this._tracker.get_window_app(window);
        if (app && apps.includes(app.get_id()))
            return true;
        const wmClass = window.get_wm_class()?.toLowerCase();
        return !!wmClass && apps.some(id => id.startsWith(CLASS_PREFIX)
            ? id.slice(CLASS_PREFIX.length) === wmClass
            : id.replace(/\.desktop$/, '').toLowerCase() === wmClass);
    }

    // An AppImage often has no launcher: without this, the settings could not offer it.
    _rememberWindow() {
        const window = global.display.focus_window;
        const wmClass = window?.get_wm_class()?.toLowerCase();
        if (!wmClass || !this._tracker.get_window_app(window)?.is_window_backed())
            return;
        const seen = this._settings.get_strv('windows-without-launcher');
        if (!seen.includes(wmClass))
            this._settings.set_strv('windows-without-launcher', [wmClass, ...seen].slice(0, MAX_SEEN));
    }

    _fieldActive() {
        return Main.inputMethod.currentFocus?.is_focused() ?? false;
    }

    _onEvent(event) {
        const T = Clutter.EventType;
        const type = event.type();
        let begins = false, ends = false, finger = 'stylus';

        switch (type) {
        case T.TOUCH_BEGIN:
        case T.TOUCH_UPDATE:
        case T.TOUCH_END:
            begins = type === T.TOUCH_BEGIN;
            ends = type === T.TOUCH_END;
            finger = event.get_event_sequence()?.get_slot();
            break;
        case T.TOUCH_CANCEL:
            this._fingers.clear();
            this._cancel();
            return;
        case T.BUTTON_PRESS:
        case T.BUTTON_RELEASE: {
            const D = Clutter.InputDeviceType;
            const device = event.get_source_device()?.get_device_type();
            if (![D.PEN_DEVICE, D.TABLET_DEVICE].includes(device))
                return;
            begins = type === T.BUTTON_PRESS;
            ends = !begins;
            break;
        }
        default:
            return;
        }

        const [x, y] = event.get_coords();
        if (begins) {
            this._cancel();
            this._fingers.add(finger);
            // A single finger, keyboard closed, and not on the top bar, the dock or a menu.
            if (this._fingers.size === 1 && !Main.keyboard.visible &&
                Main.actionMode === Shell.ActionMode.NORMAL &&
                global.window_group.contains(global.stage.get_event_actor(event))) {
                this._tap = {
                    x, y, finger,
                    time: event.get_time(),
                    window: global.display.focus_window,
                    title: global.display.focus_window?.get_title(),
                    fieldActive: this._fieldActive(),
                    number: this._number,
                };
            }
            return;
        }

        if (ends)
            this._fingers.delete(finger);
        const tap = this._tap;
        if (!tap || tap.finger !== finger)
            return;
        if (Math.hypot(x - tap.x, y - tap.y) > MAX_TRAVEL ||
            event.get_time() - tap.time > MAX_DURATION) {
            this._cancel();
            return;
        }
        if (ends) {
            this._tap = null;
            const window = global.display.focus_window;
            if (window && this._helped(window))
                this._checkLater(tap, window, 0);
        }
    }

    _checkLater(tap, window, attempt) {
        const late = this._is(window, LATE_CURSOR);
        const delay = late ? FIREFOX_DELAY : DELAYS[attempt];
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._timer = 0;
            if (global.display.focus_window !== window || Main.keyboard.visible ||
                Main.actionMode !== Shell.ActionMode.NORMAL)
                return GLib.SOURCE_REMOVE;
            if (this._fieldTapped(tap, window))
                Main.keyboard.open(Main.layoutManager.focusIndex);
            else if (!late && attempt + 1 < DELAYS.length)
                this._checkLater(tap, window, attempt + 1);
            return GLib.SOURCE_REMOVE;
        });
    }

    _fieldTapped(tap, window) {
        if (!this._fieldActive())
            return false;
        const sameWindow = tap.window === window;
        const fresh = !tap.fieldActive || !sameWindow;
        // A terminal is a text field all over.
        if (Main.inputMethod.content_purpose === Clutter.InputContentPurpose.TERMINAL)
            return window.is_fullscreen() ||
                tap.y > window.get_frame_rect().y + BAR_HEIGHT;

        // A link opened another page, which put the cursor in its search field by itself: nobody
        // tapped that field.
        if (fresh && sameWindow && window.get_title() !== tap.title)
            return false;
        if (this._is(window, LATE_CURSOR))
            return sameWindow && fresh;

        const cursor = this._cursors.get(window);
        // The application never says where its cursor is: only a field that the tap has just
        // activated counts.
        if (!cursor)
            return fresh;

        const actor = window.get_compositor_private();
        const gap = tap.y - (cursor.y + actor.y + cursor.h / 2);
        const moved = fresh || cursor.number > tap.number;

        if (Math.abs(gap) <= Math.max(HALF_LINE, cursor.h / 2 + 6))
            return moved || tap.x >= cursor.x + actor.x - LEFT_MARGIN;

        // Below the cursor: the empty lines of a field that has several. Many applications (Electron,
        // Chromium, GNOME) do not say if it does: then accept a tap less far away.
        const margin = Main.inputMethod.content_hints & Clutter.InputContentHintFlags.MULTILINE
            ? FIELD_MARGIN : UNKNOWN_MARGIN;
        return moved && gap > 0 && gap <= margin;
    }
}
