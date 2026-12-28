import { DECISION_CARRIED_MS } from '#surfaces/core/terminal-window/index.js';

/** Python for the PTY drivers (uses their `read_for`): the same yes key again is a person's separate press, never a held key's repeat, which no card takes. */
export const PERSON_PACE = `
pressed = {'key': '', 'at': 0}
def person_pace(key):
    left = pressed['at'] + ${(DECISION_CARRIED_MS + 80) / 1000} - time.time()
    if key in ('y', 'Y', '\\r') and key == pressed['key'] and left > 0: read_for(left)
    pressed.update(key=key, at=time.time())
`;
