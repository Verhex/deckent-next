// The windows of a check draw only on the headless X server xvfb-run provides: never on a Wayland compositor (WSLg shows those on the
// Windows desktop even under xvfb-run, because GTK prefers Wayland) and never on a visible X display (:0, :0.0, :1, …).
import { readFileSync } from 'node:fs';

/** Whether `display` is served by Xvfb: an X server records its process id in `/tmp/.X<n>-lock`, and that process must be `Xvfb`. */
export function isHeadlessDisplay(display = process.env.DISPLAY) {
  const number = /^:(\d+)$/u.exec(display ?? '')?.[1];
  if (number === undefined) return false;
  try {
    const pid = readFileSync(`/tmp/.X${number}-lock`, 'utf8').trim();
    return /^\d+$/u.test(pid) && readFileSync(`/proc/${pid}/comm`, 'utf8').trim() === 'Xvfb';
  } catch { return false; }
}

/** Stops the check unless it runs under xvfb-run; returns the window environment: X11 only, no Wayland display to fall back to. */
export function headlessEnvironment(env) {
  if (!isHeadlessDisplay(env.DISPLAY)) {
    console.error('run this under xvfb-run -a: the windows must not appear on a visible display');
    process.exit(2);
  }
  const headless = { ...env, GDK_BACKEND: 'x11' };
  delete headless.WAYLAND_DISPLAY;
  return headless;
}
