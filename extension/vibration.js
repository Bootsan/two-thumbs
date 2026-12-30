// SPDX-License-Identifier: GPL-2.0-or-later
// GNOME Shell cannot talk to the vibration motor: vibration.py does, and waits for our orders.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export class Vibrator {
    constructor(folder, settings) {
        this._program = GLib.build_filenamev([folder, 'vibration.py']);
        this._settings = settings;
        this._process = null;
        this._stdin = null;
        this._failed = false;
        settings.connectObject('changed::vibration', () => {
            this._failed = false;
            this._stop();
        }, this);
        for (const name of ['vibration-strength', 'vibration-duration'])
            settings.connectObject(`changed::${name}`, () => this._readSettings(), this);
        this._readSettings();
    }

    _readSettings() {
        const strength = this._settings.get_int('vibration-strength');
        const duration = this._settings.get_int('vibration-duration');
        this._order = new TextEncoder().encode(`${strength} ${duration}\n`);
    }

    // Started when the keyboard opens, so that the first key vibrates without delay.
    prepare() {
        if (this._process || this._failed || !this._settings.get_boolean('vibration'))
            return;
        try {
            const process = Gio.Subprocess.new(['python3', '-I', this._program],
                Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
            this._process = process;
            this._stdin = process.get_stdin_pipe();
            process.wait_async(null, () => {
                if (this._process !== process)
                    return;
                this._stop();
                // Without a motor or permission, there is no point in trying again at each opening.
                const message = process.get_stdout_pipe().read_bytes(500, null).toArray();
                this._report(new TextDecoder().decode(message).trim());
            });
        } catch (error) {
            this._report(error.message);
        }
    }

    vibrate() {
        this.prepare();
        try {
            this._stdin?.write(this._order, null);
        } catch {
            this._stop();
        }
    }

    _report(message) {
        this._failed = true;
        console.log(`Two Thumbs: no vibration (${message})`);
    }

    // The process stops when its input closes.
    _stop() {
        this._process = null;
        this._stdin?.close_async(GLib.PRIORITY_DEFAULT, null, null);
        this._stdin = null;
    }

    destroy() {
        this._settings.disconnectObject(this);
        this._stop();
    }
}
